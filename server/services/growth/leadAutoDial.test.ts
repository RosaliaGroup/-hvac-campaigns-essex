import { describe, expect, it, vi } from "vitest";
import { MECHANICAL_OUTBOUND_ASSISTANT_ID } from "../../../shared/leadAutoDial";
import { createVapiCall, runLeadAutoDial, type AutoDialLead, type LeadAutoDialDeps } from "./leadAutoDial";

const OPEN = new Date("2026-01-14T15:00:00Z"); // Wednesday 10:00 ET
const PHONE_ID = "184bbe34-dc62-4539-b11b-a0ce970d6e58";

function lead(over: Partial<AutoDialLead> = {}): AutoDialLead {
  return {
    id: 42,
    phone: "(973) 518-1815",
    email: "ashwin.shah@gmail.com",
    firstName: "Ashwin",
    lastName: "Shah",
    name: "Ashwin Shah",
    message: "Replacing a heat pump",
    notes: null,
    captureType: "meta_lead_ad",
    pageUrl: "https://facebook.com/123",
    consent: "opt_in",
    alreadyDialed: false,
    recentPhoneDial: false,
    optedOut: false,
    nationalDnc: null,
    dialStatus: null,
    dialSkipReason: null,
    vapiCallId: null,
    smsFollowUpAt: null,
    ...over,
  };
}

function harness(row: AutoDialLead, opts?: { now?: Date; claim?: boolean; fail?: boolean; creds?: boolean }) {
  const calls: Array<{ apiKey: string; body: unknown }> = [];
  const saves: Array<Record<string, unknown>> = [];
  let claimed = false;
  const deps: LeadAutoDialDeps = {
    now: () => opts?.now ?? OPEN,
    loadLead: async () => row,
    claim: async () => {
      if (opts?.claim === false || claimed) return false;
      claimed = true;
      return true;
    },
    save: async (_id, patch) => { saves.push(patch); },
    createCall: async (apiKey, body) => {
      calls.push({ apiKey, body });
      if (opts?.fail) throw new Error("Vapi API error: down");
      return { id: "call_test_1" };
    },
    logCall: async () => undefined,
    recordTouch: async () => undefined,
    credentials: () => (opts?.creds === false ? null : { apiKey: "test-key", phoneNumberId: PHONE_ID }),
  };
  return { deps, calls, saves };
}

describe("runLeadAutoDial", () => {
  it("places one create-call for a new in-window lead and does not include a firstMessage override", async () => {
    const h = harness(lead());
    const result = await runLeadAutoDial({ leadId: 42, purpose: "lead_cadence_day0", campaignType: "lead_cadence" }, h.deps);
    expect(result).toEqual({ outcome: "sent", callId: "call_test_1" });
    expect(h.calls).toHaveLength(1);
    const body = h.calls[0].body as {
      assistantId: string;
      phoneNumberId: string;
      customer: { number: string; name: string };
      assistantOverrides: { variableValues: { lead_name: string }; firstMessage?: string };
    };
    expect(h.calls[0].apiKey).toBe("test-key");
    expect(body.assistantId).toBe(MECHANICAL_OUTBOUND_ASSISTANT_ID);
    expect(body.phoneNumberId).toBe(PHONE_ID);
    expect(body.customer.number).toBe("+19735181815");
    expect(body.assistantOverrides.variableValues.lead_name).toBe("Ashwin");
    expect(body.assistantOverrides.firstMessage).toBeUndefined();
    expect(h.saves.some((s) => s.vapiCallId === "call_test_1" && s.dialStatus === "placed")).toBe(true);
  });

  it("does not dial again when the claim is lost or the phone was called in the last 24 hours", async () => {
    const lost = harness(lead(), { claim: false });
    const lostResult = await runLeadAutoDial({ leadId: 42, purpose: "lead_cadence_day0", campaignType: "lead_cadence" }, lost.deps);
    expect(lostResult).toMatchObject({ outcome: "blocked", reason: "already_dialed", terminal: true });
    expect(lost.calls).toHaveLength(0);

    const dupe = harness(lead({ recentPhoneDial: true }));
    const dupeResult = await runLeadAutoDial({ leadId: 42, purpose: "lead_cadence_day0", campaignType: "lead_cadence" }, dupe.deps);
    expect(dupeResult).toMatchObject({ outcome: "blocked", reason: "duplicate_24h", terminal: true });
    expect(dupe.calls).toHaveLength(0);

    const again = harness(lead({ alreadyDialed: true, vapiCallId: "call_test_1" }));
    const againResult = await runLeadAutoDial({ leadId: 42, purpose: "lead_cadence_day3", campaignType: "lead_cadence" }, again.deps);
    expect(againResult).toMatchObject({ outcome: "blocked", reason: "already_dialed" });
    expect(again.calls).toHaveLength(0);
  });

  it("queues outside the calling window instead of dialing", async () => {
    const h = harness(lead(), { now: new Date("2026-01-17T20:00:00Z") }); // Saturday 3:00 ET
    const result = await runLeadAutoDial({ leadId: 42, purpose: "lead_cadence_day0", campaignType: "lead_cadence" }, h.deps);
    expect(result.outcome).toBe("held");
    expect(h.calls).toHaveLength(0);
    expect(h.saves[0]).toMatchObject({ dialStatus: "queued" });
  });

  it("skips invalid, opted-out, do-not-call, and test leads without calling", async () => {
    const cases: Array<[Partial<AutoDialLead>, string]> = [
      [{ phone: "12" }, "invalid_phone"],
      [{ optedOut: true }, "opted_out"],
      [{ notes: "do-not-call" }, "do_not_call"],
      [{ email: "a@example.com" }, "test_or_spam"],
      [{ phone: "862-555-0100" }, "test_or_spam"],
      [{ phone: "+18624191763" }, "company_number"],
      [{ consent: "unknown" }, "consent_unknown"],
    ];
    for (const [over, reason] of cases) {
      const h = harness(lead(over));
      const result = await runLeadAutoDial({ leadId: 42, purpose: "lead_cadence_day0", campaignType: "lead_cadence" }, h.deps);
      expect(result, reason).toMatchObject({ outcome: "blocked", reason, terminal: true });
      expect(h.calls, reason).toHaveLength(0);
    }
  });

  it("does not call Vapi when the phone number id is missing", async () => {
    const h = harness(lead(), { creds: false });
    const result = await runLeadAutoDial({ leadId: 42, purpose: "lead_cadence_day0", campaignType: "lead_cadence" }, h.deps);
    expect(result.outcome).toBe("not_configured");
    expect(h.calls).toHaveLength(0);
  });
});

describe("createVapiCall", () => {
  it("POSTs the create-call API and does not call any other URL", async () => {
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      expect(url).toBe("https://api.vapi.ai/call");
      expect(init?.method).toBe("POST");
      expect(String((init?.headers as Record<string, string>).Authorization)).toBe("Bearer test-key");
      const body = JSON.parse(String(init?.body));
      expect(body.assistantId).toBe(MECHANICAL_OUTBOUND_ASSISTANT_ID);
      expect(body.customer.number).toBe("+19735181815");
      expect(body.assistantOverrides.variableValues.lead_name).toBe("Ashwin");
      expect(body.assistantOverrides.firstMessage).toBeUndefined();
      return new Response(JSON.stringify({ id: "call_from_vapi" }), { status: 200 });
    });
    const created = await createVapiCall("test-key", {
      assistantId: MECHANICAL_OUTBOUND_ASSISTANT_ID,
      phoneNumberId: PHONE_ID,
      customer: { number: "+19735181815", name: "Ashwin" },
      assistantOverrides: { variableValues: { lead_name: "Ashwin" } },
      metadata: { purpose: "lead_cadence_day0", leadId: "42" },
    }, fetchImpl as unknown as typeof fetch);
    expect(created).toEqual({ id: "call_from_vapi" });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});
