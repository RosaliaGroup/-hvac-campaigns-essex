import { afterEach, describe, expect, it } from "vitest";
import {
  MECHANICAL_OUTBOUND_ASSISTANT_ID,
  buildUnconnectedFollowUpSms,
  buildVapiCreateCallBody,
  classifyCallEnd,
  evaluateLeadAutoDial,
  followUpPlan,
  isAutoDialEnabled,
  leadSkipReason,
  nextCallFailureState,
  shouldUseLeadAutoDial,
  type LeadDialFacts,
} from "./leadAutoDial";

const ENV_KEY = "VAPI_AUTO_DIAL_ENABLED";
const saved = process.env[ENV_KEY];
afterEach(() => {
  if (saved === undefined) delete process.env[ENV_KEY];
  else process.env[ENV_KEY] = saved;
});

function lead(over: Partial<LeadDialFacts> = {}): LeadDialFacts {
  return {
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
    ...over,
  };
}

const OPEN = new Date("2026-01-14T15:00:00Z"); // Wednesday 10:00 ET
const CREDS = { apiKey: "test-key", phoneNumberId: "phone-number-id" };

describe("isAutoDialEnabled", () => {
  it("is off unless the env value is exactly true", () => {
    delete process.env[ENV_KEY];
    expect(isAutoDialEnabled()).toBe(false);
    process.env[ENV_KEY] = "false";
    expect(isAutoDialEnabled()).toBe(false);
    process.env[ENV_KEY] = " TRUE ";
    expect(isAutoDialEnabled()).toBe(true);
  });
});

describe("shouldUseLeadAutoDial", () => {
  it("selects only the web-lead cadence call, and only when the flag is on", () => {
    expect(shouldUseLeadAutoDial({
      enabled: true, campaignType: "lead_cadence", leadTable: "leadCaptures", leadId: 4,
    })).toBe(true);
    expect(shouldUseLeadAutoDial({
      enabled: false, campaignType: "lead_cadence", leadTable: "leadCaptures", leadId: 4,
    })).toBe(false);
    expect(shouldUseLeadAutoDial({
      enabled: true, campaignType: "missed_call", leadTable: "leadCaptures", leadId: 4,
    })).toBe(false);
    expect(shouldUseLeadAutoDial({
      enabled: true, campaignType: "quiet_followup", leadTable: "leadCaptures", leadId: 4,
    })).toBe(false);
    expect(shouldUseLeadAutoDial({
      enabled: true, campaignType: "lead_cadence", leadTable: "leads", leadId: 4,
    })).toBe(false);
  });
});

describe("lead skip rules", () => {
  it("skips an invalid phone, a 555 number, a company number, and opted-out or do-not-call leads", () => {
    expect(leadSkipReason(lead({ phone: "123" }))).toBe("invalid_phone");
    expect(leadSkipReason(lead({ phone: "(862) 555-0142" }))).toBe("test_or_spam");
    expect(leadSkipReason(lead({ phone: "+18627819108" }))).toBe("company_number");
    expect(leadSkipReason(lead({ optedOut: true }))).toBe("opted_out");
    expect(leadSkipReason(lead({ notes: "Customer said do not call" }))).toBe("do_not_call");
  });

  it("skips test and spam entries and unknown consent", () => {
    expect(leadSkipReason(lead({ email: "bot@example.com" }))).toBe("test_or_spam");
    expect(leadSkipReason(lead({ firstName: "Test", name: "Test User" }))).toBe("test_or_spam");
    expect(leadSkipReason(lead({ message: "<test lead: dummy data for full_name>" }))).toBe("test_or_spam");
    expect(leadSkipReason(lead({ consent: "unknown" }))).toBe("consent_unknown");
    expect(leadSkipReason(lead({ nationalDnc: true }))).toBe("national_dnc");
  });

  it("does not skip a real opt-in lead", () => {
    expect(leadSkipReason(lead())).toBeNull();
    expect(leadSkipReason(lead({ consent: "customer" }))).toBeNull();
  });

  it("treats a prior call to the same phone within 24h, or a call id already stored, as a skip", () => {
    expect(leadSkipReason(lead({ recentPhoneDial: true }))).toBe("duplicate_24h");
    expect(leadSkipReason(lead({ alreadyDialed: true }))).toBe("already_dialed");
  });
});

describe("evaluateLeadAutoDial", () => {
  it("builds one create-call body for an in-window lead", () => {
    const decision = evaluateLeadAutoDial({
      now: OPEN, lead: lead(), leadId: 42, purpose: "lead_cadence_day0", ...CREDS,
    });
    expect(decision.action).toBe("dial");
    if (decision.action !== "dial") return;
    expect(decision.to).toBe("+19735181815");
    expect(decision.body.assistantId).toBe(MECHANICAL_OUTBOUND_ASSISTANT_ID);
    expect(decision.body.phoneNumberId).toBe("phone-number-id");
    expect(decision.body.customer).toEqual({ number: "+19735181815", name: "Ashwin" });
    expect(decision.body.assistantOverrides.variableValues.lead_name).toBe("Ashwin");
    expect(decision.body.assistantOverrides.variableValues.lead_source).toBe("meta_lead_ad");
    expect("firstMessage" in decision.body.assistantOverrides).toBe(false);
    expect(JSON.stringify(decision.body)).not.toContain("firstMessage");
  });

  it("holds outside the window and does not dial", () => {
    const decision = evaluateLeadAutoDial({
      now: new Date("2026-01-17T20:00:00Z"), // Saturday 3:00 ET
      lead: lead(), leadId: 42, purpose: "lead_cadence_day0", ...CREDS,
    });
    expect(decision.action).toBe("hold");
    if (decision.action !== "hold") return;
    expect(decision.until.getTime()).toBeGreaterThan(new Date("2026-01-17T20:00:00Z").getTime());
  });

  it("does not dial when credentials are missing", () => {
    const decision = evaluateLeadAutoDial({
      now: OPEN, lead: lead(), leadId: 42, purpose: "lead_cadence_day0",
      apiKey: "key", phoneNumberId: "  ",
    });
    expect(decision.action).toBe("not_configured");
  });
});

describe("create-call body", () => {
  it("uses the Mechanical Outbound assistant even when no override is passed", () => {
    const body = buildVapiCreateCallBody({
      phoneNumberId: "pn", lead: lead(), leadId: 1, purpose: "lead_cadence_day0",
    });
    expect(body.assistantId).toBe("0f768c27-dd34-4543-bc86-5d83f12d5b09");
  });
});

describe("unconnected follow-up", () => {
  it("classifies no-answer, voicemail, silence, and failure, and not a real conversation", () => {
    expect(classifyCallEnd("customer-did-not-answer")).toBe("no_answer");
    expect(classifyCallEnd("voicemail")).toBe("voicemail");
    expect(classifyCallEnd("silence-timed-out")).toBe("no_answer");
    expect(classifyCallEnd("call.start.error")).toBe("failed");
    expect(classifyCallEnd("customer-ended-call")).toBe("answered");
    expect(classifyCallEnd("assistant-ended-call")).toBe("answered");
    expect(classifyCallEnd(null)).toBe("unknown");
  });

  it("sends one text only for an unconnected call inside texting hours", () => {
    expect(followUpPlan({ endedReason: "customer-did-not-answer", alreadySent: false, withinTextHours: true })).toEqual({
      action: "send", outcome: "no_answer",
    });
    expect(followUpPlan({ endedReason: "voicemail", alreadySent: true, withinTextHours: true }).action).toBe("none");
    expect(followUpPlan({ endedReason: "silence-timed-out", alreadySent: false, withinTextHours: false }).action).toBe("wait");
    expect(followUpPlan({ endedReason: "customer-ended-call", alreadySent: false, withinTextHours: true }).action).toBe("none");
  });

  it("keeps the text to installs, replacements, and the free assessment", () => {
    const msg = buildUnconnectedFollowUpSms("Ashwin", "https://mechanicalenterprise.com/qualify");
    expect(msg).toContain("Hi Ashwin");
    expect(msg).toContain("installation or replacement");
    expect(msg).toContain("free in-home assessment");
    expect(msg).toContain("https://mechanicalenterprise.com/qualify");
    expect(msg).toContain("Reply STOP to opt out.");
    const lower = msg.toLowerCase();
    for (const banned of ["financing", "24/7", "repair", "price", "$"]) {
      expect(lower).not.toContain(banned);
    }
  });
});

describe("call failure retry", () => {
  it("retries a failed dial once, then parks it, and never describes an email", () => {
    const now = new Date("2026-01-14T15:00:00Z");
    const first = nextCallFailureState(null, "Vapi API error: 500", now);
    expect(first.status).toBe("held");
    if (first.status !== "held") return;
    expect(first.dueAt.getTime() - now.getTime()).toBe(5 * 60 * 1000);
    expect(first.lastError.startsWith("retry 1:")).toBe(true);
    const second = nextCallFailureState(first.lastError, "Vapi API error: 500", now);
    expect(second.status).toBe("failed");
    expect(JSON.stringify(second)).not.toMatch(/email|New task/i);
  });
});
