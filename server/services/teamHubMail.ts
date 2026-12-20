/**
 * POST /api/team-hub/mail/send   header x-hub-secret: TEAM_HUB_SECRET
 * Body: { to, subject, body, cc?, threadId?, inReplyTo?, signature?: boolean, dryRun?: boolean }
 *
 * Lets Claude send Mechanical Enterprise email FROM sales@mechanicalenterprise.com
 * (Ana, 2026-12-20: "a code where I can send emails from sales at Mechanical
 * Enterprise"). Rule: Mechanical mail never goes out from a Rosalia address.
 * Uses the CRM's connected Gmail (same OAuth as the CRM compose/reply), checks the
 * outreach suppression list, and logs the send in CRM communications.
 * dryRun: true builds the message and checks everything, but sends nothing.
 */
import type { Express, Request, Response } from "express";
import { timingSafeEqual } from "node:crypto";
import { getDb } from "../db";
import { googleCalendarProvider } from "../integrations/google/calendar";
import { CRM_MAILBOX, gmailCrmStatus } from "./gmailCrm";
import { cleanSignatureHtml, htmlToText } from "./gmailCompose";
import { logCommunication } from "./crmCommunications";
import { assertOutreachNotSuppressed } from "./outreachSuppression";

const EMAIL = /^[^\s<>@,;]+@[^\s<>@,;]+\.[^\s<>@,;]+$/;
const OWNER_CELLS = /\(?(862)\)?[\s.-]*423[\s.-]*9396|\(?(201)\)?[\s.-]*449[\s.-]*6850|\(?(646)\)?[\s.-]*226[\s.-]*9189/;

function secretOk(req: Request): boolean {
  const want = process.env.TEAM_HUB_SECRET?.trim();
  const got = String(req.headers["x-hub-secret"] ?? "");
  if (!want || want.length < 24 || got.length !== want.length) return false;
  return timingSafeEqual(Buffer.from(got), Buffer.from(want));
}

const b64 = (v: string) => Buffer.from(v).toString("base64").match(/.{1,76}/g)?.join("\r\n") ?? "";
const esc = (v: string) => v.replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

export function buildMime(m: { from: string; to: string[]; cc: string[]; subject: string; body: string; sigHtml?: string; inReplyTo?: string }) {
  const heads = [`From: ${m.from}`, `To: ${m.to.join(", ")}`];
  if (m.cc.length) heads.push(`Cc: ${m.cc.join(", ")}`);
  heads.push(`Subject: =?UTF-8?B?${Buffer.from(m.subject).toString("base64")}?=`);
  if (m.inReplyTo) heads.push(`In-Reply-To: ${m.inReplyTo}`, `References: ${m.inReplyTo}`);
  heads.push("MIME-Version: 1.0");
  if (heads.some(h => /[\r\n]/.test(h))) throw new Error("Invalid email headers");
  if (!m.sigHtml) {
    return Buffer.from([...heads, "Content-Type: text/plain; charset=UTF-8", "Content-Transfer-Encoding: base64", "", b64(m.body)].join("\r\n")).toString("base64url");
  }
  const boundary = "me_" + Math.random().toString(36).slice(2);
  const text = `${m.body}\n\n${htmlToText(m.sigHtml)}`;
  const html = `<div>${esc(m.body).split(/\n{2,}/).map(p => `<p style="margin:0 0 12px">${p.replace(/\n/g, "<br>")}</p>`).join("")}</div><br><div class="gmail_signature">${m.sigHtml}</div>`;
  return Buffer.from([
    ...heads, `Content-Type: multipart/alternative; boundary="${boundary}"`, "",
    `--${boundary}`, "Content-Type: text/plain; charset=UTF-8", "Content-Transfer-Encoding: base64", "", b64(text),
    `--${boundary}`, "Content-Type: text/html; charset=UTF-8", "Content-Transfer-Encoding: base64", "", b64(html),
    `--${boundary}--`, "",
  ].join("\r\n")).toString("base64url");
}

function list(v: unknown): string[] {
  const arr = Array.isArray(v) ? v : String(v ?? "").split(",");
  return arr.map(x => String(x).trim().toLowerCase()).filter(Boolean);
}

export function validate(input: any): { to: string[]; cc: string[]; subject: string; body: string; error?: string } {
  const to = list(input?.to), cc = list(input?.cc);
  const subject = String(input?.subject ?? "").trim();
  const body = String(input?.body ?? "").trim();
  const bad = (error: string) => ({ to, cc, subject, body, error });
  if (!to.length || to.length > 10 || cc.length > 10) return bad("to: 1-10 addresses, cc: up to 10");
  if ([...to, ...cc].some(a => !EMAIL.test(a))) return bad("invalid email address");
  if (!subject || subject.length > 300) return bad("subject required (max 300 chars)");
  if (!body || body.length > 20000) return bad("body required (max 20000 chars)");
  if (OWNER_CELLS.test(body)) return bad("body contains an owner cell number; use (862) 419-1763 or (551) 600-7027");
  return { to, cc, subject, body };
}

export function registerTeamHubMailRoutes(app: Express) {
  app.post("/api/team-hub/mail/send", async (req: Request, res: Response) => {
    if (!secretOk(req)) return res.status(401).json({ error: "unauthorized" });
    const v = validate(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    const dryRun = req.body?.dryRun === true;
    const db = await getDb();
    if (!db) return res.status(503).json({ error: "Database unavailable" });
    try {
      for (const a of [...v.to, ...v.cc]) await assertOutreachNotSuppressed(db, a);
      const status = await gmailCrmStatus();
      if (!status.connected || !status.hasSendPermission)
        return res.status(503).json({ error: "CRM Gmail not connected with send permission (reconnect Google in CRM Integrations)" });
      const { accessToken } = await googleCalendarProvider.getValidAccessToken();
      const gm = async (path: string, init: RequestInit = {}) => {
        const r = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/${path}`, {
          ...init, headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" }, signal: AbortSignal.timeout(15000),
        });
        if (!r.ok) throw new Error(`Gmail ${path} failed (${r.status})`);
        return r.json();
      };
      const profile = await gm("profile");
      if (String(profile.emailAddress).toLowerCase() !== CRM_MAILBOX)
        return res.status(503).json({ error: `CRM Gmail is not ${CRM_MAILBOX}` });
      let sigHtml: string | undefined;
      if (req.body?.signature !== false) {
        const sa = await gm(`settings/sendAs/${encodeURIComponent(CRM_MAILBOX)}`).catch(() => null);
        const sig = typeof sa?.signature === "string" ? sa.signature.trim() : "";
        if (sig) sigHtml = cleanSignatureHtml(sig);
      }
      const inReplyTo = typeof req.body?.inReplyTo === "string" && /^<[^<>\s]+>$/.test(req.body.inReplyTo) ? req.body.inReplyTo : undefined;
      const raw = buildMime({ from: `Mechanical Enterprise <${CRM_MAILBOX}>`, to: v.to, cc: v.cc, subject: v.subject, body: v.body, sigHtml, inReplyTo });
      if (dryRun) return res.json({ ok: true, dryRun: true, from: CRM_MAILBOX, to: v.to, cc: v.cc, subject: v.subject, signature: !!sigHtml });
      const threadId = typeof req.body?.threadId === "string" && /^[0-9a-f]{8,32}$/i.test(req.body.threadId) ? req.body.threadId : undefined;
      const sent = await gm("messages/send", { method: "POST", body: JSON.stringify(threadId ? { raw, threadId } : { raw }) });
      try {
        await logCommunication(db, {
          channel: "email", direction: "outbound", provider: "gmail",
          providerMessageId: sent.id, providerThreadId: sent.threadId,
          fromAddress: CRM_MAILBOX, toAddress: v.to.join(", "), subject: v.subject, body: v.body,
          status: "sent", occurredAt: new Date(),
        });
      } catch (e) { console.warn("[TeamHubMail] log failed", e); }
      console.log("[TeamHubMail] sent", sent.id, "to", v.to.length, "cc", v.cc.length);
      return res.json({ ok: true, id: sent.id, threadId: sent.threadId, from: CRM_MAILBOX });
    } catch (e) {
      return res.status(400).json({ error: e instanceof Error ? e.message : "send failed" });
    }
  });
}
