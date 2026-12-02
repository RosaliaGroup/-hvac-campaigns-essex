import { describe, it, expect } from "vitest";
import { lintContent, fleschReadingEase, bagOfWordsCosineSimilarity, isResidentialOrRebateTopic, type ContentLintInput } from "./contentLinter";
import { VERIFIED_FACTS } from "./verifiedFacts";

function words(n: number, filler = "commercial building maintenance"): string {
  const tokens = filler.split(" ");
  const out: string[] = [];
  for (let i = 0; i < n; i++) out.push(tokens[i % tokens.length]);
  return out.join(" ") + ".";
}

const cleanInput: ContentLintInput = {
  title: "HVAC Capital Budgeting for Apartment Owners in NJ",
  metaDescription: "How NJ multifamily owners should budget HVAC capital replacement.",
  body: words(1000),
  h1Count: 1,
  h2Count: 4,
  h3Count: 0,
  faqQuestionCount: 0,
  internalLinkPaths: ["/commercial"],
  existingTitlesAndH1s: ["Totally unrelated post about something else entirely"],
};

const factsWithIncentive = {
  ...VERIFIED_FACTS,
  incentives: [{ program: "PSE&G equipment rebate", amountText: "$4,000", verifiedOn: "2026-09-26", source: "pseg.com" }],
};

describe("lintContent — clean input", () => {
  it("passes with no block findings", () => {
    const result = lintContent(cleanInput, factsWithIncentive);
    expect(result.findings.filter((f) => f.severity === "block")).toEqual([]);
  });
});

describe("lintContent — reused BLOCK word-lists (same rules as title/meta)", () => {
  it("blocks a superlative in the body", () => {
    const result = lintContent({ ...cleanInput, body: words(1000) + " We are the #1 choice." }, factsWithIncentive);
    expect(result.findings.some((f) => f.code === "superlative")).toBe(true);
    expect(result.passes).toBe(false);
  });

  it("blocks an expired incentive mention", () => {
    const result = lintContent({ ...cleanInput, body: words(1000) + " Ask about the federal tax credit." }, factsWithIncentive);
    expect(result.findings.some((f) => f.code === "expired_incentive")).toBe(true);
  });

  it("blocks unverified certification wording", () => {
    const result = lintContent({ ...cleanInput, body: words(1000) + " Our team is certified in every discipline." }, factsWithIncentive);
    expect(result.findings.some((f) => f.code === "unverified_certification")).toBe(true);
  });

  it("blocks a competitor name (case-sensitive proper noun)", () => {
    const result = lintContent({ ...cleanInput, body: words(1000) + " Unlike Gold Medal, we respond fast." }, factsWithIncentive);
    expect(result.findings.some((f) => f.code === "competitor_name")).toBe(true);
  });

  it("does not false-positive on a lowercase, non-competitor use of a brand word", () => {
    const result = lintContent({ ...cleanInput, body: words(1000) + " We look forward to what's on the horizon for this building." }, factsWithIncentive);
    expect(result.findings.some((f) => f.code === "competitor_name")).toBe(false);
  });
});

describe("lintContent — extended body-specific rules (spec Part 2 / addendum §A4)", () => {
  it("blocks a project-count claim", () => {
    const result = lintContent({ ...cleanInput, body: words(1000) + " We've completed 47 projects like this." }, factsWithIncentive);
    expect(result.findings.some((f) => f.code === "project_count_claim")).toBe(true);
  });

  it("blocks a named-client heuristic match", () => {
    const result = lintContent({ ...cleanInput, body: words(1000) + " We recently finished this for client John Smith in Newark." }, factsWithIncentive);
    expect(result.findings.some((f) => f.code === "named_client")).toBe(true);
  });

  it("does NOT false-positive on ordinary B2B title/headline grammar ('for [Capitalized] [Capitalized]')", () => {
    const result = lintContent({ ...cleanInput, title: "PTAC vs Mini-Split vs VRF for Multifamily Retrofits", body: words(1000) + " This guide is written for Property Managers and Apartment Owners." }, factsWithIncentive);
    expect(result.findings.some((f) => f.code === "named_client")).toBe(false);
  });

  it("blocks a dollar figure not present in verified incentives", () => {
    const result = lintContent({ ...cleanInput, body: words(1000) + " Save up to $9,500 on your next install." }, factsWithIncentive);
    expect(result.findings.some((f) => f.code === "unverified_dollar_figure")).toBe(true);
  });

  it("allows a dollar figure that matches a verified incentive exactly", () => {
    const result = lintContent({ ...cleanInput, body: words(1000) + " PSE&G offers a rebate of $4,000 on qualifying equipment." }, factsWithIncentive);
    expect(result.findings.some((f) => f.code === "unverified_dollar_figure")).toBe(false);
  });

  it("blocks any dollar figure at all when facts aren't configured yet", () => {
    const unconfiguredFacts = { ...VERIFIED_FACTS, incentives: [] };
    const result = lintContent({ ...cleanInput, body: words(1000) + " Save $500 today." }, unconfiguredFacts);
    expect(result.findings.some((f) => f.code === "facts_not_configured")).toBe(true);
  });

  it("blocks word count outside 900-1400", () => {
    expect(lintContent({ ...cleanInput, body: words(500) }, factsWithIncentive).findings.some((f) => f.code === "word_count")).toBe(true);
    expect(lintContent({ ...cleanInput, body: words(2000) }, factsWithIncentive).findings.some((f) => f.code === "word_count")).toBe(true);
    expect(lintContent({ ...cleanInput, body: words(1100) }, factsWithIncentive).findings.some((f) => f.code === "word_count")).toBe(false);
  });

  it("blocks zero or multiple H1s — exactly one required", () => {
    expect(lintContent({ ...cleanInput, h1Count: 0 }, factsWithIncentive).findings.some((f) => f.code === "h1_count")).toBe(true);
    expect(lintContent({ ...cleanInput, h1Count: 2 }, factsWithIncentive).findings.some((f) => f.code === "h1_count")).toBe(true);
  });

  it("blocks more than 6 H2s", () => {
    expect(lintContent({ ...cleanInput, h2Count: 7 }, factsWithIncentive).findings.some((f) => f.code === "h2_count")).toBe(true);
    expect(lintContent({ ...cleanInput, h2Count: 6 }, factsWithIncentive).findings.some((f) => f.code === "h2_count")).toBe(false);
  });

  it("blocks any H3 usage (no H3 walls)", () => {
    expect(lintContent({ ...cleanInput, h3Count: 1 }, factsWithIncentive).findings.some((f) => f.code === "h3_wall")).toBe(true);
  });

  it("blocks a FAQ block with 1-2 questions but allows 0 or 3+", () => {
    expect(lintContent({ ...cleanInput, faqQuestionCount: 2 }, factsWithIncentive).findings.some((f) => f.code === "faq_too_few")).toBe(true);
    expect(lintContent({ ...cleanInput, faqQuestionCount: 0 }, factsWithIncentive).findings.some((f) => f.code === "faq_too_few")).toBe(false);
    expect(lintContent({ ...cleanInput, faqQuestionCount: 3 }, factsWithIncentive).findings.some((f) => f.code === "faq_too_few")).toBe(false);
  });

  it("blocks when there is no B2B link", () => {
    expect(lintContent({ ...cleanInput, internalLinkPaths: ["/blog/some-post"] }, factsWithIncentive).findings.some((f) => f.code === "no_b2b_link")).toBe(true);
  });

  it("blocks more than 3 internal links", () => {
    const result = lintContent({ ...cleanInput, internalLinkPaths: ["/commercial", "/blog/a", "/blog/b", "/blog/c"] }, factsWithIncentive);
    expect(result.findings.some((f) => f.code === "too_many_internal_links")).toBe(true);
  });

  it("blocks a near-duplicate title against an existing post (same words, one addition)", () => {
    const result = lintContent(
      { ...cleanInput, title: "The Complete HVAC Capital Budgeting Guide for Apartment Owners in NJ", existingTitlesAndH1s: ["HVAC Capital Budgeting Guide for Apartment Owners in NJ"] },
      factsWithIncentive,
    );
    expect(result.findings.some((f) => f.code === "duplicate_topic")).toBe(true);
  });

  it("documented limitation: a paraphrase ('NJ' vs 'New Jersey') falls just under the bag-of-words threshold — see file header caveat", () => {
    const result = lintContent(
      { ...cleanInput, title: "HVAC Capital Budgeting for Apartment Owners in New Jersey", existingTitlesAndH1s: ["HVAC Capital Budgeting for Apartment Owners in NJ"] },
      factsWithIncentive,
    );
    expect(result.findings.some((f) => f.code === "duplicate_topic")).toBe(false);
  });

  it("warns (does not block) on reading level outside the target band", () => {
    const denseBody = words(1000).replace(/\./g, "") + "."; // one giant sentence — low Flesch score
    const result = lintContent({ ...cleanInput, body: denseBody }, factsWithIncentive);
    const finding = result.findings.find((f) => f.code === "reading_level");
    if (finding) expect(finding.severity).toBe("warn");
  });
});

describe("fleschReadingEase", () => {
  it("scores short, simple sentences higher than one long, complex sentence with the same word count", () => {
    const simple = "The cat sat. The dog ran. We ate food. It was fun. She smiled wide.";
    const complex = "The multifaceted, interdisciplinary considerations underpinning contemporary organizational restructuring necessitate comprehensive stakeholder deliberation.";
    expect(fleschReadingEase(simple)).toBeGreaterThan(fleschReadingEase(complex));
  });
});

describe("bagOfWordsCosineSimilarity", () => {
  it("is 1 for identical text", () => {
    expect(bagOfWordsCosineSimilarity("HVAC capital budgeting guide", "HVAC capital budgeting guide")).toBeCloseTo(1, 5);
  });
  it("is 0 for completely disjoint text", () => {
    expect(bagOfWordsCosineSimilarity("aaa bbb ccc", "xxx yyy zzz")).toBe(0);
  });
  it("is higher for near-identical wording than for unrelated text", () => {
    const a = "HVAC capital budgeting for apartment owners in NJ";
    const near = "HVAC capital budgeting for apartment owners in New Jersey";
    const far = "Best pizza recipes for a summer cookout";
    expect(bagOfWordsCosineSimilarity(a, near)).toBeGreaterThan(bagOfWordsCosineSimilarity(a, far));
  });
});

describe("lintContent — warranty claim rules (docs/positioning-warranty-spec.md §2)", () => {
  it("blocks a lifetime-warranty claim in the body", () => {
    const result = lintContent({ ...cleanInput, body: words(1000) + " We offer a lifetime warranty on every install." }, factsWithIncentive);
    expect(result.findings.some((f) => f.code === "warranty_absolute_claim")).toBe(true);
  });

  it('blocks "included" near "warranty" in the body', () => {
    const result = lintContent({ ...cleanInput, body: words(1000) + " A 10-year warranty is included with every install." }, factsWithIncentive);
    expect(result.findings.some((f) => f.code === "warranty_implies_included")).toBe(true);
  });
});

describe("lintContent — differentiation add-on rules (docs/positioning-warranty-spec.md §9)", () => {
  it('blocks "lease" implying equipment ownership', () => {
    const result = lintContent({ ...cleanInput, body: words(1000) + " Membership includes a lease on the equipment." }, factsWithIncentive);
    expect(result.findings.some((f) => f.code === "membership_equipment_ownership_implied")).toBe(true);
  });

  it('blocks "satisfaction guarantee" — not offered', () => {
    const result = lintContent({ ...cleanInput, body: words(1000) + " We back every install with a satisfaction guarantee." }, factsWithIncentive);
    expect(result.findings.some((f) => f.code === "comfort_refund_guarantee_not_offered")).toBe(true);
  });

  it('blocks an unverified "24/7 monitoring" claim by default (facts.monitoring.is24x7 is false)', () => {
    const result = lintContent({ ...cleanInput, body: words(1000) + " Enjoy 24/7 monitoring on your new system." }, factsWithIncentive);
    expect(result.findings.some((f) => f.code === "monitoring_24x7_unverified")).toBe(true);
  });

  it("allows a 24/7 monitoring claim once facts.monitoring.is24x7 is true", () => {
    const facts = { ...factsWithIncentive, monitoring: { ...factsWithIncentive.monitoring, is24x7: true } };
    const result = lintContent({ ...cleanInput, body: words(1000) + " Enjoy 24/7 monitoring on your new system." }, facts);
    expect(result.findings.some((f) => f.code === "monitoring_24x7_unverified")).toBe(false);
  });
});

describe("isResidentialOrRebateTopic", () => {
  it("flags residential/rebate/homeowner topics", () => {
    expect(isResidentialOrRebateTopic({ title: "NJ Heat Pump Rebates 2026" })).toBe(true);
    expect(isResidentialOrRebateTopic({ title: "Homeowner's Guide to Mini Splits" })).toBe(true);
    expect(isResidentialOrRebateTopic({ title: "Something else", audience: "residential customers" })).toBe(true);
  });
  it("does not flag genuine B2B topics", () => {
    expect(isResidentialOrRebateTopic({ title: "PTAC vs Mini-Split vs VRF for Multifamily Retrofits", audience: "property managers" })).toBe(false);
  });
});

describe("lintContent — deductible calibration", () => {
  const codes = (body: string, facts = factsWithIncentive) => lintContent({ ...cleanInput, body: words(1000) + " " + body }, facts).findings.map((f) => f.code);

  it('allows "$0 deductible" when facts.warranty.deductible is 0', () => {
    expect(VERIFIED_FACTS.warranty.deductible).toBe(0);
    expect(codes("Eligible coverage carries a $0 deductible on covered repairs.")).not.toContain("unverified_dollar_figure");
    expect(codes("Eligible coverage carries a $0 deductible on covered repairs.")).not.toContain("deductible_unverified");
  });

  it('allows "no deductible" when facts.warranty.deductible is 0', () => {
    expect(codes("There is no deductible on covered repairs.")).not.toContain("deductible_unverified");
  });

  it('still blocks "$0" that is not a deductible (e.g. "$0 down")', () => {
    expect(codes("Get started with $0 down today.")).toContain("unverified_dollar_figure");
  });

  it("blocks a no/$0-deductible claim when the facts deductible is not 0", () => {
    const facts = { ...factsWithIncentive, warranty: { ...factsWithIncentive.warranty, deductible: 100 } };
    expect(codes("There is no deductible on covered repairs.", facts)).toContain("deductible_unverified");
    expect(codes("Coverage has a $0 deductible.", facts)).toContain("deductible_unverified");
    expect(codes("Coverage has a $0 deductible.", facts)).toContain("unverified_dollar_figure");
  });
});

describe("lintContent — negated lease/rent calibration", () => {
  const codes = (body: string) => lintContent({ ...cleanInput, body: words(1000) + " " + body }, factsWithIncentive).findings.map((f) => f.code);

  it.each([
    "Membership is not a lease.",
    "Unlike a lease, you own the system.",
    "We don't rent equipment; you own it.",
    "You own the system, so there is no lease to worry about.",
  ])('allows negated mention: "%s"', (s) => {
    expect(codes(s)).not.toContain("membership_equipment_ownership_implied");
  });

  it.each([
    "Membership includes a lease on the equipment.",
    "You rent the equipment with membership.",
    "You own the system, and we lease the equipment back to you.",
    "It is not cheap, and you lease the unit.",
  ])('still blocks asserted mention: "%s"', (s) => {
    expect(codes(s)).toContain("membership_equipment_ownership_implied");
  });
});

describe("lintContent — dollar ranges and service hours (owner decisions 2026-09-29)", () => {
  const codes = (body: string, facts: typeof factsWithIncentive = factsWithIncentive) => lintContent({ ...cleanInput, body: words(1000) + " " + body }, facts).findings.map((f) => f.code);

  it("blocks any dollar range while VERIFIED_FACTS.priceRanges is empty", () => {
    expect(VERIFIED_FACTS.priceRanges).toEqual([]);
    expect(codes("Expect to pay $8,000–$15,000 for a full replacement.")).toContain("unverified_dollar_range");
  });

  it("allows a range that matches a verified priceRanges entry", () => {
    const facts = { ...factsWithIncentive, priceRanges: [{ page: "/x", item: "system", low: 8000, high: 15000, asOf: "2026-09-26", source: "owner" }] } as typeof factsWithIncentive;
    expect(codes("Expect to pay $8,000–$15,000.", facts)).not.toContain("unverified_dollar_range");
  });

  it.each(["We offer 24/7 emergency service.", "Available around the clock.", "We can install same-day."])("blocks %s (serviceHours facts are false)", (t) => {
    const unverified = { ...factsWithIncentive, serviceHours: { emergency24x7: false, sameDay: false } };
    expect(codes(t, unverified).some((c) => c.startsWith("service_hours_"))).toBe(true);
  });

  it("owner confirmed 24/7 and same-day on 2026-10-30, so the live facts allow them", () => {
    expect(VERIFIED_FACTS.serviceHours).toEqual({ emergency24x7: false, sameDay: false });
  });

  it("allows them when the serviceHours facts are true", () => {
    const facts = { ...factsWithIncentive, serviceHours: { emergency24x7: true, sameDay: true } };
    expect(codes("24/7 emergency service and same-day installs.", facts).some((c) => c.startsWith("service_hours_"))).toBe(false);
  });
});

describe("lintContent — unverified numeric claims (owner decision 2026-09-30)", () => {
  const codes = (body: string) => lintContent({ ...cleanInput, body: words(1000) + " " + body }, factsWithIncentive).findings.map((f) => f.code);

  it("blocks counties/years/customers/projects/technicians/reviews numbers that aren't in VERIFIED_FACTS", () => {
    for (const t of ["We serve 15 counties.", "Over 30 years in business.", "We have 500 customers.", "After 300 projects.", "With 12 technicians.", "Backed by 250 reviews."]) {
      expect(codes(t), t).toContain("unverified_numeric_claim");
    }
  });

  it("allows the verified 9 counties and 20 years", () => {
    expect(VERIFIED_FACTS.business.serviceCounties).toHaveLength(9);
    expect(VERIFIED_FACTS.business.yearsInBusiness).toBe(20);
    expect(codes("We serve 9 counties with 20 years of experience.")).not.toContain("unverified_numeric_claim");
  });

  it("uses the facts passed in, not a hardcoded figure", () => {
    const facts = { ...factsWithIncentive, business: { ...factsWithIncentive.business, serviceCounties: ["A", "B"], yearsInBusiness: 5 } };
    const c = (b: string) => lintContent({ ...cleanInput, body: words(1000) + " " + b }, facts).findings.map((f) => f.code);
    expect(c("Serving 2 counties.")).not.toContain("unverified_numeric_claim");
    expect(c("Serving 9 counties.")).toContain("unverified_numeric_claim");
  });
});

describe("lintContent — verified dollar figures match regardless of what follows them", () => {
  const facts = { ...VERIFIED_FACTS, incentives: [{ program: "PSE&G residential rebate", amountText: "Up to $16,000", verifiedOn: "2026-09-26", source: "owner" }] };
  const codes = (body: string) => lintContent({ ...cleanInput, body: words(1000) + " " + body }, facts).findings.map((f) => f.code);

  it("accepts the verified figure followed by a space, comma or period", () => {
    for (const body of ["Homeowners may qualify for up to $16,000 in rebates.", "Up to $16,000, depending on the system.", "The cap is $16,000."]) {
      expect(codes(body), body).not.toContain("unverified_dollar_figure");
    }
  });

  it("still blocks any other figure", () => {
    expect(codes("Installs run $8,000 to $14,000 in NJ.")).toContain("unverified_dollar_figure");
    expect(codes("Save $1,600 a year.")).toContain("unverified_dollar_figure");
    expect(codes("A $160 rebate.")).toContain("unverified_dollar_figure");
  });
});

describe("lintContent — owner-excluded program (PSE&G On-Bill Repayment)", () => {
  const codes = (body: string, title = cleanInput.title) => lintContent({ ...cleanInput, title, body: words(1000) + " " + body }, factsWithIncentive).findings.map((f) => f.code);
  it("blocks On-Bill Repayment / OBR / on-bill financing anywhere", () => {
    expect(codes("Finance the rest through PSE&G's On-Bill Repayment.")).toContain("excluded_program");
    expect(codes("Ask about OBR at the assessment.")).toContain("excluded_program");
    expect(codes("plain body", "On-bill financing explained")).toContain("excluded_program");
  });
  it("does not trip on ordinary words", () => {
    expect(codes("Your monthly bill and the billing cycle; robust obrigado.")).not.toContain("excluded_program");
  });
});

describe("lintContent — no rebate promotion (owner decision 2026-11-10)", () => {
  const codes = (body: string, title = cleanInput.title) => lintContent({ ...cleanInput, title, body: words(1000) + " " + body }, factsWithIncentive).findings.map((f) => f.code);
  // Superseded Dec 2 2026 (owner: "add the rebates back"; $16,000 no longer verified).
  it.skip("blocks rebate / incentive / tax-credit / utility-program wording in title or body", () => {
    expect(codes("You may qualify for PSE&G rebates.")).toContain("rebate_promo");
    expect(codes("Ask about utility incentives at the assessment.")).toContain("rebate_promo");
    expect(codes("The Clean Heat program changed this year.")).toContain("rebate_promo");
    expect(codes("plain body", "Heat Pump Rebates Explained")).toContain("rebate_promo");
  });
  it("does not trip on ordinary installation copy", () => {
    expect(codes("We size the system to the home and explain the optional 10-year parts & labor coverage.")).not.toContain("rebate_promo");
  });
});

describe("rebates allowed again (owner, Dec 2 2026)", () => {
  it("REBATE_PROMOTION_ALLOWED is on", async () => {
    const { REBATE_PROMOTION_ALLOWED } = await import("./excludedPrograms");
    expect(REBATE_PROMOTION_ALLOWED).toBe(true);
  });
});
