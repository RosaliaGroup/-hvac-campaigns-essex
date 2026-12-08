/**
 * "The Comfort Report" — daily podcast script (owner, Dec 1 2026: "Every day create
 * blogs and a podcast"; "discuss articles and current events ... follow the main
 * players in the industry ... Europe and Asia ... construction, residential building").
 *
 * Two steps: (1) research today's news with Anthropic's server-side web search,
 * (2) write a two-host script as JSON. Audio is made by the GitHub Action
 * (.github/workflows/podcast-daily.yml, Kokoro TTS) and stored by the Supabase
 * `podcast` edge function. Rules: summarize and cite, never quote articles at
 * length; installs only; no prices, no rebate/incentive promotion, no 24/7 or
 * same-day claims; policy news reported neutrally.
 */
const MODEL = () => process.env.PODCAST_MODEL?.trim() || "claude-sonnet-5";
const API = "https://api.anthropic.com/v1/messages";

export interface EpisodeLine { speaker: "Jessica" | "Mike"; text: string }
export interface EpisodeScript {
  episode_date: string;
  title: string;
  description: string;
  sources: { title: string; url: string }[];
  lines: EpisodeLine[];
}

const BEATS = `Segments, in order:
1. Cold open + top story: the most important HVAC industry news of the last few days (main players: Carrier, Trane Technologies, Daikin, Lennox, Mitsubishi Electric, Johnson Controls, Bosch, Rheem, LG, Samsung, Midea, Gree; also refrigerant rules (A2L / R-454B / R-32), heat pump sales data, AHRI shipments, DOE efficiency standards, supply chain).
2. Around the world: what Europe and Asia (and other advanced markets) are doing ahead of the US: heat pumps, district heating, all-electric and passive-house construction, prefab/modular housing, building codes, smart home and grid integration.
3. Building and housing: US / New Jersey residential construction, codes, materials, home energy and comfort trends.
4. What it means for a New Jersey homeowner: one or two practical, plain-English takeaways about their own heating and cooling.`;

const RESEARCH_PROMPT = (date: string) => `Today is ${date}. You are the researcher for a short weekday podcast about heating, cooling and home building, made by Mechanical Enterprise (an HVAC installation company in Newark, New Jersey).
Search the web for the most relevant news from the last 7 days (prefer the last 3 days) for these segments:
${BEATS}
Run several searches (industry news sites like ACHR News, HVACR Business, Cooling Post, Heat Pumps Today, company newsrooms, Reuters/Bloomberg, European and Asian outlets). For each segment pick 1–2 real, dated stories. For every story give: headline, outlet, date, URL, and 3–5 factual bullet points in your own words. Do not invent anything. Finish with a plain list of all URLs used.`;

const WRITE_PROMPT = (date: string, notes: string) => `Write today's episode (${date}) of "The Comfort Report by Mechanical Enterprise" from these research notes:

<notes>
${notes}
</notes>

Hosts: Jessica and Mike, two friendly, knowledgeable co-hosts. Natural spoken conversation: short sentences, contractions, react to each other, no stage directions, no sound effects, no markdown, no emojis, no URLs read aloud, spell numbers the way people say them. 1,300–1,600 words total (about 9–10 minutes).
${BEATS}
Rules:
- Use only facts in the notes. Say where news came from in passing ("according to ACHR News"). Summarize in your own words; never read article text.
- Mechanical Enterprise does installations and replacements only (heat pumps, central AC, ductless mini-splits, furnaces, boilers). Never offer repair or maintenance, never mention prices or costs in dollars for our work, you may mention that PSE&G offers instant rebates on qualifying high-efficiency systems (never a dollar amount; we check what a home qualifies for), never tax credits as an offer (policy changes may be reported neutrally as news), never claim 24/7, same-day or emergency service.
- Open: "Good morning, this is The Comfort Report from Mechanical Enterprise..." with the date said naturally, and in the first two lines Jessica says plainly that she and Mike are AI hosts. Close: Mike invites listeners to book a free in-home estimate at mechanicalenterprise dot com slash qualify or call eight six two, four one nine, seventeen sixty-three; Jessica mentions the show is voiced by AI hosts and sources are in the show notes.
Return ONLY a JSON object:
{"title": "<episode title, under 70 chars, no date>", "description": "<2–3 sentence show notes>", "sources": [{"title": "<headline — outlet>", "url": "<url>"}], "lines": [{"speaker": "Jessica" | "Mike", "text": "..."}]}`;

async function call(body: Record<string, unknown>): Promise<any> {
  const res = await fetch(API, {
    method: "POST",
    headers: { "x-api-key": process.env.ANTHROPIC_API_KEY!, "anthropic-version": "2023-06-01", "Content-Type": "application/json" },
    signal: AbortSignal.timeout(240_000),
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`Anthropic ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return res.json();
}

async function research(date: string): Promise<{ notes: string; urls: string[] }> {
  const messages: any[] = [{ role: "user", content: RESEARCH_PROMPT(date) }];
  const urls = new Set<string>();
  let notes = "";
  for (let turn = 0; turn < 5; turn++) {
    const body = await call({ model: MODEL(), max_tokens: 6000, tools: [{ type: "web_search_20250305", name: "web_search", max_uses: 12 }], messages });
    for (const b of body.content ?? []) {
      if (b.type === "text") notes += b.text ?? "";
      if (b.type === "web_search_tool_result" && Array.isArray(b.content)) for (const r of b.content) if (r.url) urls.add(r.url);
    }
    if (body.stop_reason !== "pause_turn") break;
    messages.push({ role: "assistant", content: body.content });
  }
  if (notes.trim().length < 400) throw new Error("research came back too thin");
  return { notes, urls: Array.from(urls) };
}

export function parseScript(text: string): Omit<EpisodeScript, "episode_date"> {
  const s = text.indexOf("{"), e = text.lastIndexOf("}");
  const j = JSON.parse(text.slice(s, e + 1));
  const lines = (j.lines ?? []).filter((l: any) => (l.speaker === "Jessica" || l.speaker === "Mike") && typeof l.text === "string" && l.text.trim());
  if (!j.title || lines.length < 10) throw new Error("script incomplete");
  return { title: String(j.title).slice(0, 90), description: String(j.description ?? ""), sources: (j.sources ?? []).filter((x: any) => /^https?:\/\//.test(x?.url ?? "")).slice(0, 12), lines };
}

/** Forbidden claims that must never be spoken (same rules as the rest of the marketing). */
export function scriptViolations(lines: EpisodeLine[]): string[] {
  const all = lines.map((l) => l.text).join(" ");
  const bad: string[] = [];
  if (/\b24\/7\b|twenty-four seven|same[- ]day|emergency service/i.test(all)) bad.push("24/7 or same-day claim");
  if (/we (can )?(get|help) you (a |the )?(rebate|incentive|tax credit)|qualify for (up to|a) .*rebate/i.test(all)) bad.push("rebate promotion");
  if (/(862|eight six two)[^.]{0,12}(423|four two three)|(201|two oh one)[^.]{0,12}(449|four four nine)|646[- ]?226|six four six,? two two six/i.test(all)) bad.push("private phone number");
  return bad;
}

export async function generateEpisodeScript(date: string): Promise<EpisodeScript> {
  const { notes } = await research(date);
  let lastErr: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const body = await call({ model: MODEL(), max_tokens: 8000, messages: [{ role: "user", content: WRITE_PROMPT(date, notes) }] });
      const text = (body.content ?? []).filter((b: any) => b.type === "text").map((b: any) => b.text).join("");
      const script = parseScript(text);
      const bad = scriptViolations(script.lines);
      if (bad.length) throw new Error(`script broke rules: ${bad.join(", ")}`);
      return { episode_date: date, ...script };
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

// In-memory job cache, keyed by date (the Action starts a job, then polls).
const jobs = new Map<string, { status: "running" | "done" | "error"; script?: EpisodeScript; error?: string; at: number }>();

export function startEpisodeJob(date: string, force = false): { status: string } {
  const j = jobs.get(date);
  if (j && !force && (j.status === "running" || j.status === "done")) return { status: j.status };
  jobs.set(date, { status: "running", at: Date.now() });
  generateEpisodeScript(date)
    .then((script) => { jobs.set(date, { status: "done", script, at: Date.now() }); console.log(`[Podcast] script ready for ${date}: ${script.title} (${script.lines.length} lines)`); })
    .catch((e) => { jobs.set(date, { status: "error", error: e instanceof Error ? e.message : String(e), at: Date.now() }); console.error(`[Podcast] script failed for ${date}:`, e); });
  return { status: "running" };
}

export function getEpisodeJob(date: string) {
  return jobs.get(date) ?? null;
}
