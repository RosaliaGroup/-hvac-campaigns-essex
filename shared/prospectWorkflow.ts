import { isVerifiedProspect } from "../server/services/outreachProspectRules";
export type ResearchedProspect = {
  name: string;
  title: string;
  company: string;
  email: string;
  verificationUrl: string;
  evidence: string;
  reason: string;
  phone?: string;
};
export function prospectHour(now: Date): string | null {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/New_York",
      weekday: "short",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(now)
      .map(p => [p.type, p.value])
  );
  const hour = Number(parts.hour);
  return !["Sat", "Sun"].includes(parts.weekday) && hour >= 9 && hour < 17
    ? `${parts.year}-${parts.month}-${parts.day}T${parts.hour}`
    : null;
}
export function verifiedCandidates(
  raw: unknown,
  citations: string[]
): ResearchedProspect[] {
  if (!Array.isArray(raw)) return [];
  const sources = new Set(citations);
  const emails = new Set<string>(),
    companies = new Set<string>();
  return raw
    .filter((p): p is ResearchedProspect => {
      if (
        !p ||
        ![
          "name",
          "title",
          "company",
          "email",
          "verificationUrl",
          "evidence",
          "reason",
        ].every(
          k => typeof p[k] === "string" && p[k].trim() && p[k].length <= 2000
        )
      )
        return false;
      if (
        p.name.length > 255 ||
        p.title.length > 255 ||
        p.company.length > 255 ||
        p.email.length > 320
      )
        return false;
      const email = p.email.trim().toLowerCase(),
        company = p.company.trim().toLowerCase();
      if (
        !isVerifiedProspect(p) ||
        !sources.has(p.verificationUrl) ||
        !p.evidence.toLowerCase().includes(email) ||
        !p.evidence.toLowerCase().includes(p.name.trim().toLowerCase()) ||
        emails.has(email) ||
        companies.has(company)
      )
        return false;
      emails.add(email);
      companies.add(company);
      return true;
    })
    .slice(0, 10);
}
/**
 * Ana's Mechanical Enterprise email signature, exactly as in her Gmail (Dec 15, 2026).
 * Every outreach email (introduction, follow-ups, GC/builder emails) signs with this.
 */
export const OUTREACH_SIGNATURE = [
  "--",
  "Ana Haynes",
  "President | Mechanical Enterprise LLC",
  "sales@mechanicalenterprise.com",
  "(862) 419-1763",
  "Certified SBE| SEBD | WMBE | Minority & Woman-Owned Mechanical Contractor",
  "",
  "Serving New Jersey | Commercial \u2022 Residential",
  "",
  "\u{1F6E0}\uFE0F HVAC | Fabrication | Installations | Service | Compliance",
].join("\n");

/**
 * Swap any older typed sign-off (from "Ana Haynes\nPresident | Mechanical Enterprise LLC"
 * up to the opt-out line) for OUTREACH_SIGNATURE, so emails researched before the change
 * and still waiting in the queue go out with the current signature too.
 */
export function withOutreachSignature(body: string): string {
  if (body.includes(OUTREACH_SIGNATURE)) return body;
  return body.replace(
    /(?:--\n)?Ana Haynes\nPresident \| Mechanical Enterprise LLC\n[\s\S]*?(?=\nIf you prefer no further outreach|$)/,
    OUTREACH_SIGNATURE,
  );
}

export function introduction(
  p: Pick<ResearchedProspect, "name" | "company" | "title">
) {
  return `Hi ${p.name.split(" ")[0]},\n\nI’m Ana, President of Mechanical Enterprise. I’m reaching out to introduce our HVAC team as a potential service partner for ${p.company}. We support property owners and managers across northern and central New Jersey with HVAC service, preventive maintenance, installations, and replacements.\n\nWould you be the right person to discuss your HVAC needs, or could you point me to whoever oversees them?\n\n${OUTREACH_SIGNATURE}\n\nIf you prefer no further outreach, reply and I’ll remove you from our list.`;
}
