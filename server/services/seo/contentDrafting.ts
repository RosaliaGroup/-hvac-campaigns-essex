/**
 * Weekly B2B content drafting (docs/seo-automation-spec.md Part 2 "Drafting
 * rules"). One Anthropic call producing a complete BlogPostData object —
 * same provider/fallback convention as server/services/seo/ai/anthropicProvider.ts,
 * but this is a separate call for a separate artifact (a full post, not a
 * title/meta pair), so it lives in its own module rather than extending that
 * provider's narrow title/meta scope.
 */
import { REBATE_RULE_TEXT } from "../../../shared/excludedPrograms";
import { factsForWriters } from "../../../shared/excludedPrograms";
import { publicationDate } from "../../../shared/blogPublication";
import { callAnthropicModelChain } from "../../_core/anthropic";
import type { BlogPostData } from "../../../client/src/data/blogPosts";
import { normalizeBlogPost } from "../../../shared/blogPostRendering";
import type { VerifiedFacts } from "../../../shared/verifiedFacts";
import type { SeoContentQueueRow } from "../../../drizzle/schema";
import { EXPIRED_INCENTIVES, SUPERLATIVES, CERTIFICATION_WORDS, COMPETITOR_BRANDS } from "../../../shared/seoLinter";

const DEFAULT_MODEL = "claude-sonnet-5"; // matches this repo's existing drafting tier (anthropicProvider.ts)
const FALLBACK_MODELS = ["claude-haiku-4-5"];

function modelChain(): string[] {
  const override = process.env.SEO_AI_MODEL?.trim();
  const primary = override || DEFAULT_MODEL;
  return [primary, ...FALLBACK_MODELS.filter((m) => m !== primary)];
}

export class ContentDraftUnavailableError extends Error {
  constructor() {
    super("ANTHROPIC_API_KEY is not set — content drafting is unavailable.");
    this.name = "ContentDraftUnavailableError";
  }
}
export class ContentDraftParseError extends Error {
  constructor(raw: string) {
    super(`Content draft response was not parseable as the expected JSON shape: ${raw.slice(0, 300)}`);
    this.name = "ContentDraftParseError";
  }
}

export function buildContentSystemPrompt(topic: SeoContentQueueRow, facts: VerifiedFacts, priorFindings: string[] = []): string {
  const findingsBlock = priorFindings.length
    ? ["", "A PREVIOUS DRAFT OF THIS TOPIC WAS BLOCKED FOR THE FOLLOWING FINDINGS. Your new draft MUST fix every one of them:", ...priorFindings.map((f) => `- ${f}`)]
    : [];
  const homeowner = /homeowner|residential|home ?owner/i.test(`${topic.audience ?? ""} ${topic.title}`);
  return [
    "You are an SEO content writer for Mechanical Enterprise LLC, an HVAC contractor in New Jersey.",
    homeowner
      ? "Write for New Jersey HOMEOWNERS planning to replace or install a heating / cooling system (heat pump, central AC, ductless mini-split, furnace, boiler). Mechanical Enterprise does installations and replacements only — never offer repair or maintenance."
      : "Write B2B content for property managers, general contractors, or commercial/multifamily building owners.",
    homeowner ? `Rebates: ${REBATE_RULE_TEXT}` : "",
    "",
    `Topic: ${topic.title}`,
    `Audience: ${topic.audience ?? "commercial/multifamily property decision-makers"}`,
    `Brief: ${topic.brief ?? ""}`,
    "",
    "VERIFIED FACTS — the ONLY source of truth for any number, program, service, county, or credential. Never state anything beyond what's here:",
    JSON.stringify(facts, null, 2),
    "",
    // docs/positioning-warranty-spec.md §6 — verbatim positioning sentence, added to both the content lane (here) and the meta lane (ai/anthropicProvider.ts).
    "Lead with installation quality, system fit and the optional 10-year parts & labor coverage. Never describe coverage as included or free.",
    // Owner direction (Oct 28, 2026): B2B posts sell paid commercial work; rebate sections were diluting the lead ask.
    homeowner
      ? "This is the homeowner lane: explain the decision in plain English (what drives cost in words — never a dollar price for our work — system fit, sizing, efficiency, what a good quote includes) and make the cta_box a request for a free in-home estimate (buttonUrl https://mechanicalenterprise.com/qualify). Never mention On-Bill Repayment."
      : "This is the B2B lane: center the post on the paid work the reader needs — repair response, preventive maintenance agreements and replacement planning — and make the cta_box a request for a service visit or consultation. Do NOT include a rebates, incentives or financing section, and do not mention rebate, incentive, Direct Install or On-Bill Repayment programs anywhere in the post.",
    ...findingsBlock,
    "",
    "Rules:",
    "- `title`: AT MOST 60 characters including spaces. The topic above is a SUBJECT, not the title — write a new, shorter page title; never paste the topic text as the title if it is longer than 60 characters.",
    "- `metaDescription`: AT MOST 155 characters including spaces (aim for 140-150).",
    "- 1,000-1,250 words total across all sections combined (the linter rejects anything under 900 or over 1,400, so don't aim at either edge). Plan for 7-8 sections of 130-170 words each plus a 3-question FAQ — that lands near 1,100 words; a draft of 8 short 100-word sections will come up short.",
    "- The `title` field IS the page's one H1 — do not repeat it as a section.",
    "- At most 6 `h2` sections. No sub-headings beyond h2 (the format has no h3).",
    homeowner
      ? "- Include exactly one `cta_box` section with buttonUrl https://mechanicalenterprise.com/qualify (free in-home estimate)."
      : "- Include exactly one `cta_box` section linking to a B2B page (buttonUrl must start with https://mechanicalenterprise.com/commercial).",
    "- Include a specific NJ angle (a named county, program, or building type).",
    "- Include a \"what to send us / what to ask bidders\" checklist or paragraph somewhere in the body.",
    "- NEVER include: case studies, a specific count of completed projects, any named client/customer, any dollar figure not in VERIFIED FACTS incentives, rebate promises, certification claims, superlatives (\"#1\", \"best\", \"award-winning\", etc.), expired tax-credit references (25C, IRA credit), or competitor names.",
    "- Warranty/coverage claims: never imply the optional 10-year parts & labor coverage is included, free, or standard — it's a paid add-on. Never say \"lifetime\", \"unlimited\", or \"guaranteed for life\". Never use a year count other than 10 next to \"warranty\"/\"coverage\". Never present a manufacturer's warranty as Mechanical Enterprise's own coverage. Never name the coverage administrator or insurer. Never mention existing-system coverage without \"eligible\"/\"qualify\" in the same sentence.",
    "- Coverage must be described as an optional paid add-on, never as included or standard. Avoid using the word included in any sentence about warranties or coverage.",
    "- For existing systems, explicitly state eligible existing systems may qualify in the same sentence as any coverage claim. Do not imply blanket eligibility.",
    "- Do not mix manufacturer warranties with separately purchased coverage. Do not invent durations, pricing, or guaranteed outcomes.",
    // The checker blocks these words in ANY sense (Oct 30: "affordable hvac new jersey" was blocked 3x for "cheapest").
    `- These words and phrases are blocked by the checker in ANY sense, so never use them anywhere, including the title, meta and FAQ (rephrase instead): ${[...EXPIRED_INCENTIVES, ...SUPERLATIVES, ...CERTIFICATION_WORDS].map((w) => `"${w}"`).join(", ")}. For "affordable"/"low-cost" topics, talk about value, total cost of ownership and what drives price — never "cheapest" or "lowest price". Write "you may be told" instead of "you'll hear".`,
    `- Never name these companies: ${COMPETITOR_BRANDS.join(", ")}.`,
    "- Before returning JSON, verify title length at most 60 characters and meta description at most 155 characters; target 55 and 145 to leave a margin.",
    "- Before returning JSON, verify rendered body length 900-1400 words and no more than six h2 headings. Use clear, concise language rather than filler.",
    "- Never invent $0 offers or specific maintenance frequency; use only the verified facts provided.",
    "- Comfort Membership: the customer owns the system — never say \"lease\", \"rent\", \"subscription includes the equipment\", or \"$0 down for everything\".",
    "- Never offer a comfort/refund guarantee: no \"money-back\", \"refund if\", \"remove it and refund\", or \"satisfaction guarantee\" — none of that is offered.",
    "- Never say \"guaranteed uptime\" or \"never fail\". Never state an SLA response-hour figure unless it matches VERIFIED_FACTS.portfolioSla.responseHours exactly. Never say \"24/7 monitoring\" unless VERIFIED_FACTS.monitoring.is24x7 is true. Never say \"guaranteed detection\".",
    "- Never state an installed-price figure unless it matches a VERIFIED_FACTS.priceRanges entry for this exact page.",
    "- Only include a `faqSchema` array if you have 3 or more genuinely distinct, real questions for this exact topic — otherwise omit it.",
    "",
    'Respond with ONLY a JSON object, no markdown fences, no prose outside it, matching exactly:',
    '{ "title": string, "slug": string (kebab-case), "date": string (the actual current publication date; server stamps the final date), "readTime": string (e.g. "8 min read"), "category": string, "metaDescription": string (<=155 chars), "excerpt": string, "sections": [ { "type": "intro"|"h2"|"paragraph"|"stat_box"|"checklist"|"numbered_list"|"cta_box", "content"?: string, "items"?: string[], "buttonText"?: string, "buttonUrl"?: string } ], "faqSchema"?: [ { "question": string, "answer": string } ] }',
  ].join("\n");
}

export function parseContentDraftResponse(text: string): BlogPostData {
  const trimmed = text.trim();
  const jsonMatch = trimmed.match(/\{[\s\S]*\}/);
  if (!jsonMatch) throw new ContentDraftParseError(trimmed);
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonMatch[0]);
  } catch {
    throw new ContentDraftParseError(trimmed);
  }
  const p = parsed as Partial<BlogPostData>;
  if (typeof p.title !== "string" || typeof p.slug !== "string" || !Array.isArray(p.sections)) {
    throw new ContentDraftParseError(trimmed);
  }
  const problem = describeShapeProblem(p);
  if (problem) throw new ContentDraftParseError(problem);
  // Drop any stray keys the model added (a checklist "content" label broke tsc on main in PR #162).
  return normalizeBlogPost(parsed as BlogPostData);
}

const TEXT_SECTION_TYPES = new Set(["intro", "h2", "paragraph", "stat_box", "cta_box"]);
const LIST_SECTION_TYPES = new Set(["checklist", "numbered_list"]);
const isNonEmptyString = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;

/**
 * Structural check of a parsed draft beyond "it is JSON": every section must have the fields its type needs. A section
 * with no `content` used to reach the renderer and crash the run (TypeError on undefined); now it is reported as a
 * retryable parse error naming the problem, so the next attempt is told exactly what to fix. Returns null when sound.
 */
export function describeShapeProblem(p: Partial<BlogPostData>): string | null {
  if (!isNonEmptyString(p.title)) return '"title" is missing or empty';
  if (!isNonEmptyString(p.slug)) return '"slug" is missing or empty';
  if (!isNonEmptyString(p.metaDescription)) return '"metaDescription" is missing or empty';
  if (!isNonEmptyString(p.excerpt)) return '"excerpt" is missing or empty';
  const sections = p.sections as unknown[];
  if (sections.length === 0) return '"sections" is empty';
  for (let i = 0; i < sections.length; i++) {
    const s = sections[i] as Record<string, unknown> | null;
    if (!s || typeof s !== "object") return `section ${i} is not an object`;
    const type = s.type;
    if (typeof type !== "string" || !(TEXT_SECTION_TYPES.has(type) || LIST_SECTION_TYPES.has(type))) return `section ${i} has an unknown type (${JSON.stringify(type)})`;
    if (TEXT_SECTION_TYPES.has(type) && !isNonEmptyString(s.content)) return `section ${i} (${type}) is missing its "content" string`;
    if (LIST_SECTION_TYPES.has(type) && !(Array.isArray(s.items) && s.items.length > 0 && s.items.every((x) => typeof x === "string"))) return `section ${i} (${type}) is missing its "items" array of strings`;
    if (type === "cta_box" && !(isNonEmptyString(s.buttonText) && isNonEmptyString(s.buttonUrl))) return `section ${i} (cta_box) is missing "buttonText" or "buttonUrl"`;
  }
  if (p.faqSchema !== undefined) {
    if (!Array.isArray(p.faqSchema)) return '"faqSchema" is not an array';
    const faq = p.faqSchema as unknown[];
    for (let i = 0; i < faq.length; i++) {
      const q = faq[i] as Record<string, unknown> | null;
      if (!q || !isNonEmptyString(q.question) || !isNonEmptyString(q.answer)) return `faqSchema[${i}] needs a "question" and an "answer" string`;
    }
  }
  return null;
}

/** Draft a complete post for `topic`. Throws ContentDraftUnavailableError/ContentDraftParseError rather than returning a partial/invalid post. */
/** @slow expected to exceed the ~20s gateway timeout — never await from a tRPC .mutation(); start it with startJob (server/services/asyncLaneJob.ts). */
export async function draftContentPost(topic: SeoContentQueueRow, facts: VerifiedFacts, priorFindings: string[] = []): Promise<BlogPostData> {
  const apiKey = process.env.ANTHROPIC_API_KEY?.trim();
  if (!apiKey) throw new ContentDraftUnavailableError();

  const result = await callAnthropicModelChain({
    apiKey,
    models: modelChain(),
    system: buildContentSystemPrompt(topic, factsForWriters(facts), priorFindings),
    messages: [{ role: "user", content: "Draft the post now." }],
    maxTokens: 16000, // thinking tokens count against this; 8000 could leave no room for the JSON
    retry: { timeoutMs: 180_000 }, // a 900-1400 word JSON post can exceed the 60s default
  });

  if (!result.ok || result.text === undefined) {
    throw new Error(`Content drafting call failed: ${result.error ?? "no response text"}`);
  }
  return { ...parseContentDraftResponse(result.text), date: publicationDate() };
}
