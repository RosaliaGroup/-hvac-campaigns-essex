import Navigation from "@/components/Navigation";
import Footer from "@/components/Footer";
import { useSEO } from "@/hooks/useSEO";
import { PHONE_DISPLAY, PHONE_TEL } from "@shared/business";

/**
 * PSE&G rebates page (owner, Dec 2 2026: "add the rebates back").
 * Every figure here comes from PSE&G's HVAC Instant Rebates page, checked 2026-12-02:
 * https://myhomeenergy.pseg.com/appliance-offers/heatingandcooling — keep in sync with
 * VERIFIED_FACTS.incentives. No other amounts, no tax credits, no on-bill repayment.
 */
const SOURCE = "https://myhomeenergy.pseg.com/appliance-offers/heatingandcooling";

export default function Rebates() {
  useSEO({
    title: "PSE&G HVAC Rebates NJ | Heat Pump & AC Instant Rebates | Mechanical Enterprise",
    description: "PSE&G customers can get instant rebates of up to $1,050 on qualifying high-efficiency heating and cooling systems. We check what your home qualifies for at a free in-home estimate.",
    ogUrl: "https://mechanicalenterprise.com/rebates",
  });
  return (
    <div className="min-h-screen bg-white">
      <Navigation />
      <main className="max-w-3xl mx-auto px-4 pt-28 pb-16 text-slate-700">
        <p className="text-sm uppercase tracking-wide text-orange-600 font-semibold">PSE&amp;G customers</p>
        <h1 className="text-3xl md:text-4xl font-bold text-slate-900 mt-2">PSE&amp;G instant rebates on a new heating &amp; cooling system</h1>
        <p className="mt-4 text-lg">
          Replacing your furnace, boiler, central AC or switching to a heat pump? If you're a PSE&amp;G residential customer, a qualifying
          high-efficiency system can come with an <strong>instant rebate of up to $1,050</strong>, taken right off the installation invoice.
        </p>
        <div className="mt-6 flex flex-wrap gap-3">
          <a href="/qualify" className="bg-orange-600 hover:bg-orange-700 text-white font-semibold px-5 py-3 rounded-lg">Book a free in-home estimate</a>
          <a href={PHONE_TEL} className="border border-slate-300 font-semibold px-5 py-3 rounded-lg">Call {PHONE_DISPLAY}</a>
        </div>

        <h2 className="text-2xl font-bold text-slate-900 mt-12">What PSE&amp;G offers</h2>
        <ul className="list-disc ml-6 mt-3 space-y-2">
          <li><strong>Up to $1,050 in instant rebates</strong> on qualifying high-efficiency heating and cooling equipment (heat pumps, central AC, high-efficiency gas furnaces).</li>
          <li><strong>Up to $300 more per eligible item</strong> for income-qualified customers.</li>
          <li>Smart thermostats and water heaters can qualify for their own rebates.</li>
          <li>The rebate is applied as a <strong>credit on the participating contractor's invoice</strong>, so you don't wait for a check.</li>
        </ul>

        <h2 className="text-2xl font-bold text-slate-900 mt-10">Who qualifies</h2>
        <ul className="list-disc ml-6 mt-3 space-y-2">
          <li>Current PSE&amp;G residential electric customers (or Butler Electric customers with PSE&amp;G gas).</li>
          <li>Single-family homes and 1–4 unit homes; you own the home where the work is done.</li>
          <li>The whole system has to meet PSE&amp;G's efficiency ratings, so the equipment has to be chosen and matched correctly.</li>
          <li>New construction and commercial properties aren't eligible for this program.</li>
        </ul>

        <h2 className="text-2xl font-bold text-slate-900 mt-10">How we help</h2>
        <ol className="list-decimal ml-6 mt-3 space-y-2">
          <li>We visit your home, check your current system and size the new one properly.</li>
          <li>We recommend equipment that meets the efficiency ratings the rebate requires.</li>
          <li>You get a written quote that shows which rebates your project qualifies for.</li>
        </ol>

        <div className="mt-12 rounded-xl bg-slate-50 border p-6">
          <h2 className="text-xl font-bold text-slate-900">See what your home qualifies for</h2>
          <p className="mt-2">The in-home estimate is free and there's no obligation.</p>
          <div className="mt-4 flex flex-wrap gap-3">
            <a href="/qualify" className="bg-orange-600 hover:bg-orange-700 text-white font-semibold px-5 py-3 rounded-lg">Book a free in-home estimate</a>
            <a href={PHONE_TEL} className="border border-slate-300 font-semibold px-5 py-3 rounded-lg">Call {PHONE_DISPLAY}</a>
          </div>
        </div>

        <p className="mt-10 text-xs text-slate-500">
          Rebate amounts and rules are set by PSE&amp;G and can change or end without notice. Figures from PSE&amp;G's{" "}
          <a className="underline" href={SOURCE} target="_blank" rel="noopener noreferrer">HVAC Instant Rebates page</a>, checked December 2, 2026.
          Eligibility is confirmed by PSE&amp;G.
        </p>
      </main>
      <Footer />
    </div>
  );
}
