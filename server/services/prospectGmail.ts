import crypto from "node:crypto";
/**
 * Gmail access for the single automated HVAC email sender (Railway prospect workflow).
 *
 * Quota rules (root-cause fix, 2026-10-28):
 *  - EVERY request (reads and sends) goes through the shared paced lane and the
 *    shared in-process cooldown used by the CRM Gmail scanners, so one quota
 *    response pauses all Gmail traffic from this service until Google's wait ends.
 *  - Any 401/403/429 throws GmailStopError. The caller must stop ALL outbound
 *    activity for the run; recovery happens only on the next normal hourly cycle.
 *  - Queries are narrow and bounded. The previous bounce check listed up to 100
 *    historical mailer-daemon/postmaster notices and fetched each one in FULL for
 *    every candidate, every minute — that pattern is removed.
 */
import { googleCalendarProvider } from "../integrations/google/calendar";
import { CRM_MAILBOX, gmailCrmStatus, addresses } from "./gmailCrm";
import { pacedGmailRead } from "./gmailReadTransport";
import { GmailQuotaCooldownError, gmailIsRateLimited, markGmailQuotaExceeded } from "./gmailQuotaCooldown";
import { REPORT_SUBJECT_PREFIX } from "../../shared/prospectCadence";

export type GmailStopKind = "rate_limited" | "permission_denied" | "auth_expired" | "wrong_mailbox";
export class GmailStopError extends Error {
  constructor(public readonly kind: GmailStopKind, public readonly status: number, detail = "") {
    super(`Gmail ${kind}${status ? ` (HTTP ${status})` : ""}${detail ? `: ${detail}` : ""}`);
    this.name = "GmailStopError";
  }
}
/** A check whose result could not be established; the candidate is held, the run continues. */
export class GmailIncompleteError extends Error {
  constructor(message: string) { super(message); this.name = "GmailIncompleteError"; }
}

const SAFE_EMAIL = /^[^\s"'{}()<>\\]+@[^\s"'{}()<>\\]+\.[^\s"'{}()<>\\]+$/;
function safeEmail(email: string): string {
  const e = email.trim().toLowerCase();
  if (!SAFE_EMAIL.test(e)) throw new Error("Invalid recipient address");
  return e;
}
const header = (msg: any, name: string): string =>
  msg?.payload?.headers?.find((h: any) => String(h.name).toLowerCase() === name.toLowerCase())?.value ?? "";
const MAX_SENT_PAGES = 5; // 500 messages — far above any hourly cap; beyond this we fail closed.

const b64lines = (text: string) => Buffer.from(text).toString("base64").match(/.{1,76}/g)?.join("\r\n") ?? "";
/** Body lines after MIME-Version: plain text, or multipart/alternative when an HTML version is given. */
export function mimeBody(text: string, html?: string | null): string[] {
  if (!html) return ["Content-Type: text/plain; charset=UTF-8", "Content-Transfer-Encoding: base64", "", b64lines(text)];
  const boundary = `me_alt_${crypto.randomUUID().replace(/-/g, "")}`;
  return [
    `Content-Type: multipart/alternative; boundary="${boundary}"`, "",
    `--${boundary}`, "Content-Type: text/plain; charset=UTF-8", "Content-Transfer-Encoding: base64", "", b64lines(text),
    `--${boundary}`, "Content-Type: text/html; charset=UTF-8", "Content-Transfer-Encoding: base64", "", b64lines(html),
    `--${boundary}--`,
  ];
}

export type ThreadState = {
  outboundCount: number;
  replied: boolean;
  bounced: boolean;
  lastMessageIdHeader: string | null;
  originalSubject: string;
};
export type ProspectMailbox = ReturnType<typeof createProspectMailbox>;

export function createProspectMailbox(accessToken: string, fetchImpl: typeof fetch = fetch) {
  const request = async (path: string, init: RequestInit = {}): Promise<any> => {
    let r: Response;
    try {
      r = await pacedGmailRead(`https://gmail.googleapis.com/gmail/v1/users/me/${path}`, {
        ...init,
        headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
        signal: AbortSignal.timeout(15000),
      }, fetchImpl);
    } catch (e) {
      if (e instanceof GmailQuotaCooldownError) throw new GmailStopError("rate_limited", 429, "shared cooldown active");
      throw e;
    }
    if (r.status === 401) throw new GmailStopError("auth_expired", 401, "reconnect sales@ in CRM Integrations");
    if (r.status === 403 || r.status === 429) {
      const payload = await r.json().catch(() => null);
      const reason = JSON.stringify(payload?.error ?? {});
      if (gmailIsRateLimited(r.status, reason)) {
        markGmailQuotaExceeded();
        throw new GmailStopError("rate_limited", r.status);
      }
      throw new GmailStopError("permission_denied", r.status, "missing Gmail scope or access revoked");
    }
    if (!r.ok) throw new Error(`CRM Gmail request failed (${r.status}).`);
    return r.json();
  };
  const list = (q: string, maxResults: number, pageToken?: string) =>
    request(`messages?maxResults=${maxResults}&q=${encodeURIComponent(q)}${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ""}`);

  return {
    /** Confirms the connected account is sales@mechanicalenterprise.com. */
    async verifyIdentity(): Promise<string> {
      const profile = await request("profile");
      const address = String(profile.emailAddress ?? "").toLowerCase();
      if (address !== CRM_MAILBOX) throw new GmailStopError("wrong_mailbox", 0, `connected as ${address || "unknown"}`);
      return address;
    },
    /** Every non-report message in Sent since epochSec (manual + automated), complete pagination. */
    async outreachSentSince(epochSec: number): Promise<number> {
      const q = `in:sent after:${Math.floor(epochSec)} -subject:"${REPORT_SUBJECT_PREFIX}"`;
      let count = 0, token: string | undefined;
      for (let page = 0; page < MAX_SENT_PAGES; page++) {
        const r = await list(q, 100, token);
        count += r.messages?.length ?? 0;
        token = r.nextPageToken;
        if (!token) return count;
      }
      throw new GmailIncompleteError("Sent count pagination exceeded bound; failing closed.");
    },
    async hasSent(email: string): Promise<boolean> {
      const r = await list(`in:sent to:${safeEmail(email)}`, 1);
      return Boolean(r.messages?.length);
    },
    /** Any message ever received from this exact address hands the prospect to a human. */
    async hasInboundFrom(email: string): Promise<boolean> {
      const r = await list(`in:anywhere from:${safeEmail(email)}`, 1);
      return Boolean(r.messages?.length);
    },
    /** Delivery-failure notices that mention this exact address since a date. Bounded to 5. */
    async hasBounce(email: string, sinceEpochSec?: number): Promise<boolean> {
      const e = safeEmail(email);
      const since = sinceEpochSec ? ` after:${Math.floor(sinceEpochSec)}` : "";
      const r = await list(`in:anywhere {from:mailer-daemon from:postmaster} "${e}"${since}`, 5);
      for (const m of r.messages ?? []) {
        const msg = await request(`messages/${encodeURIComponent(m.id)}?format=full`);
        const walk = (p: any): string =>
          (p?.body?.data ? Buffer.from(p.body.data, "base64url").toString("utf8") : "") + (p?.parts ?? []).map(walk).join("\n");
        if (walk(msg.payload).toLowerCase().includes(e)) return true;
      }
      if (r.nextPageToken) throw new GmailIncompleteError("Bounce check exceeded bound; holding candidate.");
      return false;
    },
    /** One metadata read of the original thread: outbound count, replies, bounces, threading headers. */
    async threadState(threadId: string, email: string): Promise<ThreadState> {
      const e = safeEmail(email);
      const t = await request(`threads/${encodeURIComponent(threadId)}?format=metadata&metadataHeaders=From&metadataHeaders=Message-ID&metadataHeaders=Subject`);
      const messages: any[] = t.messages ?? [];
      if (!messages.length) throw new GmailIncompleteError("Original thread not found.");
      let outboundCount = 0, replied = false, bounced = false;
      for (const m of messages) {
        const from = header(m, "from");
        if ((m.labelIds ?? []).includes("SENT") && addresses(from).includes(CRM_MAILBOX)) outboundCount++;
        if (addresses(from).includes(e)) replied = true;
        if (/mailer-daemon|postmaster/i.test(from)) bounced = true;
      }
      const lastId = header(messages.at(-1), "message-id");
      return {
        outboundCount, replied, bounced,
        lastMessageIdHeader: /^<[^<>\s]+>$/.test(lastId) ? lastId : null,
        originalSubject: header(messages[0], "subject"),
      };
    },
    async send(input: { to: string; subject: string; body: string; threadId?: string | null; inReplyTo?: string | null;
      /** Extra RFC 5322 headers (e.g. List-Unsubscribe). Names/values may not contain line breaks. */
      extraHeaders?: Record<string, string>;
      /** Optional HTML version; the message is then sent as multipart/alternative (text + HTML). */
      html?: string | null }) {
      const to = safeEmail(input.to);
      if (/[\r\n]/.test(input.subject)) throw new Error("Invalid subject");
      const extra = Object.entries(input.extraHeaders ?? {}).map(([k, v]) => {
        if (!/^[A-Za-z][A-Za-z0-9-]*$/.test(k) || /[\r\n]/.test(v)) throw new Error("Invalid header");
        return `${k}: ${v}`;
      });
      if (input.threadId && !input.inReplyTo) throw new Error("Cannot safely thread the follow-up email.");
      const raw = Buffer.from([
        `From: ${CRM_MAILBOX}`,
        `To: ${to}`,
        `Subject: =?UTF-8?B?${Buffer.from(input.subject).toString("base64")}?=`,
        ...(input.inReplyTo ? [`In-Reply-To: ${input.inReplyTo}`, `References: ${input.inReplyTo}`] : []),
        ...extra,
        "MIME-Version: 1.0",
        ...mimeBody(input.body, input.html),
      ].join("\r\n")).toString("base64url");
      const sent = await request("messages/send", {
        method: "POST",
        body: JSON.stringify({ raw, ...(input.threadId ? { threadId: input.threadId } : {}) }),
      });
      return { id: String(sent.id), threadId: String(sent.threadId) };
    },
    /** The sales@ Gmail signature (HTML) as set in Gmail settings, or null when none is set or it cannot be read. */
    async signatureHtml(): Promise<string | null> {
      try {
        const r = await request(`settings/sendAs/${encodeURIComponent(CRM_MAILBOX)}`);
        const sig = typeof r?.signature === "string" ? r.signature.trim() : "";
        return sig.length >= 3 ? sig : null;
      } catch (e) {
        if (e instanceof GmailStopError && e.kind === "rate_limited") throw e;
        return null; // missing permission or not set: fall back to the text signature
      }
    },
    /**
     * Full messages of a thread (bounded to 20): sender, subject, auto-reply flag and the
     * plain-text body. Used to classify replies (opt-out, out-of-office, new address).
     */
    async threadMessages(threadId: string): Promise<Array<{
      id: string; from: string; subject: string; sent: boolean; autoSubmitted: boolean;
      messageIdHeader: string | null; internalDate: number; text: string;
    }>> {
      const t = await request(`threads/${encodeURIComponent(threadId)}?format=full`);
      const messages: any[] = (t.messages ?? []).slice(-20);
      const decode = (d?: string) => (d ? Buffer.from(d, "base64url").toString("utf8") : "");
      const findPart = (p: any, mime: string): string => {
        if (!p) return "";
        if (p.mimeType === mime && p.body?.data) return decode(p.body.data);
        for (const c of p.parts ?? []) { const r = findPart(c, mime); if (r) return r; }
        return "";
      };
      return messages.map(m => {
        let text = findPart(m.payload, "text/plain");
        if (!text) text = findPart(m.payload, "text/html").replace(/<br\s*\/?>/gi, "\n").replace(/<\/p>/gi, "\n").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&");
        const mid = header(m, "message-id");
        const auto = header(m, "auto-submitted").toLowerCase();
        return {
          id: String(m.id), from: header(m, "from"), subject: header(m, "subject"),
          sent: (m.labelIds ?? []).includes("SENT"),
          autoSubmitted: (auto !== "" && auto !== "no") || /auto[-_ ]?reply|vacation/i.test(header(m, "x-autoreply") + header(m, "x-autorespond") + header(m, "precedence")),
          messageIdHeader: /^<[^<>\s]+>$/.test(mid) ? mid : null,
          internalDate: Number(m.internalDate ?? 0),
          text: text.slice(0, 20000),
        };
      });
    },
    /** Newest Sent thread to this address whose subject contains `subjectPhrase`. Null when none. */
    async findSentThread(email: string, subjectPhrase: string): Promise<{ threadId: string; subject: string } | null> {
      const e = safeEmail(email);
      const r = await list(`in:sent to:${e}`, 10);
      const want = subjectPhrase.trim().toLowerCase();
      for (const m of r.messages ?? []) {
        const msg = await request(`messages/${encodeURIComponent(m.id)}?format=metadata&metadataHeaders=Subject`);
        const subject = header(msg, "subject");
        if (subject.toLowerCase().includes(want)) return { threadId: String(msg.threadId ?? m.threadId), subject: subject.replace(/^re:\s*/i, "") };
      }
      return null;
    },
    /** How many messages match a Gmail search (complete pagination up to 500). */
    async countMatching(q: string): Promise<number> {
      let count = 0, token: string | undefined;
      for (let page = 0; page < MAX_SENT_PAGES; page++) {
        const r = await list(q, 100, token);
        count += r.messages?.length ?? 0;
        token = r.nextPageToken;
        if (!token) return count;
      }
      return count;
    },
    /** Exact-subject lookup in Sent (report de-duplication). */
    async findSentBySubject(subject: string): Promise<string | null> {
      const r = await list(`in:sent subject:"${subject.replace(/"/g, "")}"`, 5);
      for (const m of r.messages ?? []) {
        const msg = await request(`messages/${encodeURIComponent(m.id)}?format=metadata&metadataHeaders=Subject`);
        if (header(msg, "subject").trim() === subject) return String(m.id);
      }
      return null;
    },
    /** Provider readback: the message exists and carries the SENT label. */
    async isInSent(messageId: string): Promise<boolean> {
      const msg = await request(`messages/${encodeURIComponent(messageId)}?format=minimal`);
      return (msg.labelIds ?? []).includes("SENT");
    },
  };
}

export async function prospectMailbox(): Promise<ProspectMailbox> {
  const status = await gmailCrmStatus();
  if (!status.connected || !status.hasReadPermission || !status.hasSendPermission)
    throw new GmailStopError("permission_denied", 0, "Reconnect CRM Gmail (sales@) with read and send permissions.");
  const { accessToken } = await googleCalendarProvider.getValidAccessToken();
  return createProspectMailbox(accessToken);
}
