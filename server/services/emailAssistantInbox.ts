/**
 * Email assistant → inbox cleanup (Ana, 2026-12-03: "need assistant to clean my inbox").
 *
 * - Every email the assistant reads gets a Gmail label "AI/<Category>".
 * - Promotions, newsletters and automatic notifications are ARCHIVED (removed from
 *   the Inbox, kept in All Mail under their label). Nothing is ever deleted.
 * - A one-click backlog cleanup archives Gmail's Promotions / Social / Forums
 *   tabs and labels them "AI/Archived".
 * Starred and Important mail is never archived. Needs gmail.modify.
 */
import { googleCalendarProvider } from "../integrations/google/calendar";

export const GMAIL_MODIFY_SCOPE = "https://www.googleapis.com/auth/gmail.modify";

export const CATEGORY_LABELS: Record<string, string> = {
  new_bid: "AI/Bids",
  bid_followup: "AI/Bids",
  customer_request: "AI/Customers",
  service_request: "AI/Service",
  scheduling: "AI/Customers",
  invoice_payment: "AI/Accounting",
  insurance_compliance: "AI/Accounting",
  vendor: "AI/Vendors",
  internal: "AI/Team",
  marketing_spam: "AI/Promotions",
  automated: "AI/Notifications",
  other: "AI/Other",
};
/** Categories that leave the Inbox. */
export const ARCHIVE_CATEGORIES = new Set(["marketing_spam", "automated"]);
export const shouldArchive = (category: string, labelIds: string[] = []) =>
  ARCHIVE_CATEGORIES.has(category) && !labelIds.includes("STARRED") && !labelIds.includes("IMPORTANT");

async function gmail(path: string, init: RequestInit = {}) {
  const { accessToken } = await googleCalendarProvider.getValidAccessToken();
  const res = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
    signal: AbortSignal.timeout(30000),
  });
  if (!res.ok) throw new Error(`Gmail ${path.split("?")[0]} failed (${res.status})`);
  return res.status === 204 ? {} : res.json().catch(() => ({}));
}

export async function hasInboxAccess() {
  const conn = await googleCalendarProvider.getConnection();
  return Boolean(conn?.scope?.split(" ").includes(GMAIL_MODIFY_SCOPE));
}

let labelCache: Map<string, string> | null = null;
async function labelId(name: string) {
  if (!labelCache) {
    const r = await gmail("labels");
    labelCache = new Map((r.labels ?? []).map((l: { name: string; id: string }) => [l.name, l.id]));
  }
  if (!labelCache.has(name)) {
    // Parent "AI" first so Gmail nests the labels.
    if (name.includes("/") && !labelCache.has(name.split("/")[0])) {
      const parent = await gmail("labels", { method: "POST", body: JSON.stringify({ name: name.split("/")[0], labelListVisibility: "labelShow", messageListVisibility: "show" }) });
      labelCache.set(parent.name, parent.id);
    }
    const created = await gmail("labels", { method: "POST", body: JSON.stringify({ name, labelListVisibility: "labelShow", messageListVisibility: "show" }) });
    labelCache.set(created.name, created.id);
  }
  return labelCache.get(name)!;
}

/** Label one message by category; archive it if it is junk. Returns true if archived. */
export async function tidyMessage(messageId: string, category: string) {
  const msg = await gmail(`messages/${encodeURIComponent(messageId)}?format=minimal`);
  const labels: string[] = msg.labelIds ?? [];
  const archive = shouldArchive(category, labels) && labels.includes("INBOX");
  await gmail(`messages/${encodeURIComponent(messageId)}/modify`, {
    method: "POST",
    body: JSON.stringify({
      addLabelIds: [await labelId(CATEGORY_LABELS[category] ?? "AI/Other")],
      removeLabelIds: archive ? ["INBOX"] : [],
    }),
  });
  return archive;
}

/** Backlog: archive Promotions / Social / Forums in the Inbox (never starred or important). */
export async function cleanInboxBacklog(maxMessages = 5000) {
  const query = "in:inbox (category:promotions OR category:social OR category:forums) -is:starred -is:important";
  const archivedLabel = await labelId("AI/Archived");
  let archived = 0;
  let pageToken = "";
  while (archived < maxMessages) {
    const r = await gmail(`messages?q=${encodeURIComponent(query)}&maxResults=500${pageToken ? `&pageToken=${pageToken}` : ""}`);
    const ids: string[] = (r.messages ?? []).map((m: { id: string }) => m.id);
    if (!ids.length) break;
    await gmail("messages/batchModify", {
      method: "POST",
      body: JSON.stringify({ ids, addLabelIds: [archivedLabel], removeLabelIds: ["INBOX"] }),
    });
    archived += ids.length;
    // Archived messages leave the query, so start from the top again.
    pageToken = "";
  }
  return { archived };
}
