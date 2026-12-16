/**
 * Call screening for both Mechanical lines (Ana, Dec 16 2026: "I'm getting calls for
 * mechanical ... garbage calls. Can you filter those?" — approved 11:28 AM).
 *
 *   block  → toll-free callers (800/833/844/855/866/877/888), numbers on the block list,
 *            and calls the carrier marks as attestation C / spam. The call ends.
 *   ring   → callers already in the CRM (leads, customers, contacts, appointments,
 *            texts) and the VIP allowlist ring Ana's cell straight away, as before.
 *   screen → everyone else hears greetingFor(digit), a random digit 2-9; pressing it rings through, anything else ends the call.
 *
 * Blocked and screened-out calls get no missed-call text, no AI callback and no email.
 * Kill switch: CALL_SCREENING=off (every call rings Ana as before). Each decision is logged.
 * Block list: Ana texts "BLOCK <number>" (or "UNBLOCK <number>") to the Mechanical line.
 */
import { sql } from "drizzle-orm";
import { getDb } from "../db";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
export type ScreenDecision = "block" | "ring" | "screen";

// Spam still got through by pressing 1 (2026-12-16), so each call asks for a
// different digit (2-9). Robocalls that always press 1 are cut off; people press what they hear.
export const screenDigit = (rand: () => number = Math.random): string => String(2 + Math.floor(rand() * 8));
export const greetingFor = (d: string) => `Thanks for calling Mechanical Enterprise. Press ${d} to be connected.`;
export const repeatFor = (d: string) => `Press ${d} to be connected.`;

const TOLL_FREE = new Set(["800", "833", "844", "855", "866", "877", "888"]);
const last10 = (raw: string) => String(raw || "").replace(/\D/g, "").slice(-10);

export function screeningEnabled(): boolean {
  return String(process.env.CALL_SCREENING ?? "on").toLowerCase() !== "off";
}

export function isTollFree(phone: string): boolean {
  const d = last10(phone);
  return d.length === 10 && TOLL_FREE.has(d.slice(0, 3));
}

const listFromEnv = (name: string) =>
  new Set(String(process.env[name] ?? "").split(",").map(last10).filter((d) => d.length === 10));

/** Ana's phones: her texts "BLOCK <number>" manage the list. */
export function isScreeningAdmin(phone: string): boolean {
  const admins = listFromEnv("CALL_SCREEN_ADMIN_NUMBERS");
  if (!admins.size) ["8624239396", "2014496850"].forEach((n) => admins.add(n));
  return admins.has(last10(phone));
}

function isVip(phone: string): boolean {
  return listFromEnv("CALL_SCREEN_VIP_NUMBERS").has(last10(phone));
}

/** Carrier verdicts: STIR/SHAKEN attestation C, a failed check, or a spam label. */
export function carrierSaysJunk(attestation: string, spamFlag?: string): boolean {
  const a = String(attestation || "").trim().toUpperCase();
  if (a === "C" || /-C$|FAILED|NO-TN-VALIDATION/.test(a)) return true;
  return /spam|fraud|scam|robo/i.test(String(spamFlag || ""));
}

let tableReady: Promise<unknown> | undefined;
async function ensureTable(db: Db) {
  tableReady ??= db.execute(sql`
    CREATE TABLE IF NOT EXISTS callBlockList (
      phone10 varchar(10) NOT NULL PRIMARY KEY,
      reason varchar(60) NULL,
      createdAt timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `).catch((e) => { tableReady = undefined; throw e; });
  await tableReady;
}

const rowsOf = (r: unknown): any[] => (Array.isArray(r) ? (Array.isArray(r[0]) ? r[0] : r) : []);

async function onBlockList(db: Db, phone10: string): Promise<boolean> {
  await ensureTable(db);
  return rowsOf(await db.execute(sql`SELECT phone10 FROM callBlockList WHERE phone10 = ${phone10} LIMIT 1`)).length > 0;
}

/** Already in the CRM: a real lead (not just a missed-call record), customer, contact, booking or text thread. */
async function knownToCrm(db: Db, phone10: string): Promise<boolean> {
  const m = (col: string) => sql.raw(`RIGHT(REGEXP_REPLACE(${col}, '[^0-9]', ''), 10)`);
  const r = await db.execute(sql`
    SELECT 1 FROM leadCaptures WHERE ${m("phone")} = ${phone10} AND (utmMedium IS NULL OR utmMedium <> 'missed_call')
    UNION ALL SELECT 1 FROM customers WHERE ${m("phone")} = ${phone10}
    UNION ALL SELECT 1 FROM smsContacts WHERE ${m("phone")} = ${phone10}
    UNION ALL SELECT 1 FROM appointments WHERE ${m("phone")} = ${phone10}
    UNION ALL SELECT 1 FROM crmExternalContacts WHERE ${m("phone")} = ${phone10}
    UNION ALL SELECT 1 FROM smsInboxMessages WHERE ${m("phone")} = ${phone10} AND direction = 'inbound'
    LIMIT 1`);
  return rowsOf(r).length > 0;
}

export interface ScreenInput { from: string; line: string; attestation?: string; spamFlag?: string }

/** Decide what happens to an inbound call. Never throws: on any error the call rings Ana. */
export async function screenCall(input: ScreenInput): Promise<{ decision: ScreenDecision; why: string }> {
  const out = (decision: ScreenDecision, why: string) => {
    console.log(`[CallScreen] ${input.line} ${input.from || "unknown"} → ${decision} (${why})${input.attestation ? ` attestation=${input.attestation}` : ""}`);
    return { decision, why };
  };
  try {
    if (!screeningEnabled()) return out("ring", "screening off");
    const d = last10(input.from);
    if (d.length !== 10) return out("screen", "no caller ID");
    if (isTollFree(input.from)) return out("block", "toll-free caller");
    if (carrierSaysJunk(input.attestation ?? "", input.spamFlag)) return out("block", "carrier flagged");
    if (isVip(input.from) || isScreeningAdmin(input.from)) return out("ring", "allowlist");
    const db = await getDb();
    if (!db) return out("screen", "no database");
    if (await onBlockList(db, d)) return out("block", "block list");
    if (await knownToCrm(db, d)) return out("ring", "known contact");
    return out("screen", "unknown caller");
  } catch (e) {
    console.error("[CallScreen] decision failed, ringing Ana", e);
    return { decision: "ring", why: "error" };
  }
}

/** "BLOCK 201-555-1234" / "UNBLOCK (201) 555-1234" from Ana's phone. Returns null when it isn't a command. */
export function parseBlockCommand(text: string): { action: "block" | "unblock"; phone10: string } | null {
  const m = String(text || "").trim().match(/^(un)?block\s+([+\d(][\d\s().+-]{9,20})$/i);
  if (!m) return null;
  const phone10 = last10(m[2]);
  if (phone10.length !== 10) return null;
  return { action: m[1] ? "unblock" : "block", phone10 };
}

export async function applyBlockCommand(cmd: { action: "block" | "unblock"; phone10: string }): Promise<boolean> {
  const db = await getDb();
  if (!db) return false;
  await ensureTable(db);
  if (cmd.action === "block") {
    await db.execute(sql`INSERT IGNORE INTO callBlockList (phone10, reason) VALUES (${cmd.phone10}, 'texted by Ana')`);
  } else {
    await db.execute(sql`DELETE FROM callBlockList WHERE phone10 = ${cmd.phone10}`);
  }
  console.log(`[CallScreen] ${cmd.action} …${cmd.phone10.slice(-4)} (texted by Ana)`);
  return true;
}

/** Vapi transient assistant: says the greeting, transfers on the asked digit, hangs up otherwise. */
export function vapiScreenAssistant(ownerCell: string, digit: string = screenDigit()) {
  const greeting = greetingFor(digit), repeat = repeatFor(digit);
  return {
    assistant: {
      name: "Mechanical call screen",
      firstMessage: greeting,
      firstMessageMode: "assistant-speaks-first",
      keypadInputPlan: { enabled: true, timeoutSeconds: 1, delimiters: [] },
      messagePlan: { idleMessages: [repeat], idleTimeoutSeconds: 8, idleMessageMaxSpokenCount: 1 },
      silenceTimeoutSeconds: 18,
      model: {
        provider: "openai",
        model: "gpt-4o-mini",
        temperature: 0,
        messages: [{
          role: "system",
          content:
            "You screen calls for Mechanical Enterprise. You already said: \"" + greeting + "\". " +
            "Only a keypad press of the digit " + digit + " counts. Speech never counts, even if they say the number or ask to be connected. " +
            "If you receive the keypad digit " + digit + ", call the transferCall tool right away and say nothing else. " +
            "If they press any other key or say anything, say only \"" + repeat + "\" one time. " +
            "If after that they still have not pressed " + digit + ", call the endCall tool. Never answer questions or chat.",
        }],
        tools: [
          { type: "transferCall", destinations: [{ type: "number", number: ownerCell, message: "" }] },
          { type: "endCall" },
        ],
      },
    },
  };
}

/** Per-call decision so the end-of-call report knows a screened call was not a missed customer. */
const decisions = new Map<string, ScreenDecision>();
export function rememberDecision(callId: string | undefined, d: ScreenDecision) {
  if (!callId) return;
  decisions.set(callId, d);
  if (decisions.size > 1000) decisions.delete(decisions.keys().next().value as string);
}
export function decisionFor(callId: string | undefined): ScreenDecision | undefined {
  return callId ? decisions.get(callId) : undefined;
}
