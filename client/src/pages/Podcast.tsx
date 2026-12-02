import { useEffect, useState } from "react";
import Navigation from "@/components/Navigation";
import Footer from "@/components/Footer";
import { useSEO } from "@/hooks/useSEO";
import { PHONE_DISPLAY, PHONE_TEL } from "@shared/business";

interface Episode {
  episode_date: string;
  title: string;
  description: string;
  sources: { title: string; url: string }[];
  audio_url: string;
  duration_sec: number;
}

/** "The Comfort Report" — daily podcast (owner, Dec 1 2026). Episodes come from /api/podcast/episodes. */
export default function Podcast() {
  useSEO({
    title: "The Comfort Report Podcast | HVAC & Home Building News | Mechanical Enterprise",
    description: "A short weekday briefing on heating, cooling and home building news from the US, Europe and Asia, and what it means for New Jersey homeowners.",
    ogUrl: "https://mechanicalenterprise.com/podcast",
  });
  const [episodes, setEpisodes] = useState<Episode[] | null>(null);
  useEffect(() => {
    fetch("/api/podcast/episodes").then((r) => (r.ok ? r.json() : [])).then(setEpisodes).catch(() => setEpisodes([]));
  }, []);
  const fmtDate = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric" });

  return (
    <div className="min-h-screen bg-white">
      <Navigation />
      <main className="max-w-3xl mx-auto px-4 pt-28 pb-16">
        <div className="flex flex-col sm:flex-row gap-6 items-start mb-10">
          <img src="/comfort-report-cover.jpg" alt="The Comfort Report podcast cover" className="w-40 h-40 rounded-xl shadow" />
          <div>
            <h1 className="text-3xl font-bold text-slate-900">The Comfort Report</h1>
            <p className="mt-2 text-slate-600">
              A short weekday briefing on heating, cooling and home building: what the big HVAC makers are doing, what Europe and Asia are
              building, and what it means for homeowners in New Jersey. Voiced by AI hosts for Mechanical Enterprise.
            </p>
            <p className="mt-3 text-sm">
              <a className="text-orange-600 underline" href="/api/podcast/feed.xml">RSS feed</a>
              <span className="text-slate-400"> · </span>
              <a className="text-orange-600 underline" href="/qualify">Book a free in-home estimate</a>
              <span className="text-slate-400"> · </span>
              <a className="text-orange-600 underline" href={PHONE_TEL}>{PHONE_DISPLAY}</a>
            </p>
          </div>
        </div>
        {episodes === null && <p className="text-slate-500">Loading episodes…</p>}
        {episodes?.length === 0 && <p className="text-slate-500">The first episode is coming soon.</p>}
        <ul className="space-y-8">
          {episodes?.map((e) => (
            <li key={e.episode_date} className="border-b pb-8">
              <p className="text-xs uppercase tracking-wide text-orange-600">{fmtDate(e.episode_date)} · {Math.round(e.duration_sec / 60)} min</p>
              <h2 className="text-xl font-semibold text-slate-900 mt-1">{e.title}</h2>
              <p className="text-slate-600 mt-2">{e.description}</p>
              <audio controls preload="none" src={e.audio_url} className="w-full mt-3" />
              {e.sources?.length > 0 && (
                <details className="mt-3 text-sm text-slate-600">
                  <summary className="cursor-pointer">Sources</summary>
                  <ul className="list-disc ml-5 mt-2 space-y-1">
                    {e.sources.map((s) => (
                      <li key={s.url}><a className="underline" href={s.url} target="_blank" rel="noopener noreferrer nofollow">{s.title}</a></li>
                    ))}
                  </ul>
                </details>
              )}
            </li>
          ))}
        </ul>
      </main>
      <Footer />
    </div>
  );
}
