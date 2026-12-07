import { useState, useRef } from "react";
import { captureContext } from "@/lib/captureContext";
import { trackConversion } from "@/lib/conversions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import Turnstile from "@/components/Turnstile";
import HoneypotFields, { type HoneypotValues } from "@/components/HoneypotFields";
import { TcpaDisclosure } from "@/components/TcpaDisclosure";
import { TCPA_FORM_VERSION } from "@shared/leadFormVersion";
import { CheckCircle, Phone, Star, Clock, Home, ArrowRight, DollarSign, Leaf, ShieldCheck, FileText, CreditCard } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { useToast } from "@/hooks/use-toast";
import { useSEO } from "@/hooks/useSEO";
import ExitIntentPopup from "@/components/ExitIntentPopup";

/** Optional 10-year coverage copy (VERIFIED_FACTS.warranty). Exported so the claims linter test can check it. */
export const COVERAGE_HEADING = "Optional 10-Year Parts & Labor Coverage";
export const COVERAGE_INTRO =
  "Protect your new system for a decade. Coverage is an optional add-on you can choose when you install with Mechanical Enterprise.";
export const COVERAGE_POINTS = [
  "Parts and labor for 10 years",
  "$0 deductible on covered repairs",
  "All major brands",
  "Eligible existing systems may qualify after an inspection",
] as const;
export const COVERAGE_FOOTNOTE =
  "Coverage is purchased separately and priced per system. It is a third-party extended service agreement backed by A-rated insurers. Existing equipment is subject to inspection and program criteria.";

/** Rebate + financing copy (owner, Nov 30 2026): say we check eligibility and file the paperwork,
 * and that financing is available. No dollar amounts, percentages, monthly payments or rates,
 * no promise of eligibility, and no PSE&G On-Bill Repayment. */
export const REBATE_HEADING = "NJ Rebates on a New Heat Pump. We Do the Paperwork.";
export const REBATE_INTRO =
  "Many New Jersey homeowners qualify for utility rebates when they replace an old furnace, boiler or AC with a heat pump or high-efficiency system. At your free assessment we check what your home qualifies for, and if you go ahead we handle the rebate application for you.";
export const REBATE_POINTS = [
  "We check which rebates your home and system qualify for",
  "We fill out and submit the rebate paperwork",
  "Financing available so you can pay over time",
  "Written quote showing the rebate before you decide",
] as const;
export const REBATE_FOOTNOTE =
  "Rebates are set by your utility and the State of New Jersey, depend on your home, equipment and program rules, and are not guaranteed. Financing is subject to credit approval.";

export default function LPFBResidential() {
  const { toast } = useToast();
  useSEO({
    title: "NJ Heat Pump Rebates + Free Assessment | Mechanical Enterprise",
    description: "Replacing an old furnace, boiler or AC? We check which NJ rebates you qualify for, handle the paperwork, and offer financing. Free in-home assessment from a licensed NJ HVAC contractor.",
    ogUrl: "https://mechanicalenterprise.com/lp/fb-residential",
  });
  // Short form on purpose (Nov 1): name + phone + optional email. The old 4-field
  // form got ~137 paid clicks and 0 submissions in October.
  const [form, setForm] = useState({ name: "", email: "", phone: "" });
  const [submitted, setSubmitted] = useState(false);
  const [turnstileToken, setTurnstileToken] = useState("");
  // Spam protection: honeypot decoy fields + form-load timestamp (too-fast submit).
  const [honeypot, setHoneypot] = useState<HoneypotValues>({ website: "", company_url: "" });
  const loadedAt = useRef(Date.now());
  // Stable per-mount idempotency key for the GA4 conversion.
  const [convKey] = useState(() => `lp_fb_residential-${Date.now()}-${Math.floor(Math.random() * 1e9)}`);

  const captureLead = trpc.leadCaptures.create.useMutation({
    onSuccess: () => {
      setSubmitted(true);
      setTurnstileToken("");
      // Existing Facebook Pixel + Google Ads conversions — left untouched.
      if (typeof window !== "undefined" && (window as any).fbq) {
        (window as any).fbq("track", "Lead");
      }
      // The shared helper below sends one verified Quote Request Ads action.
      // Do not emit the former placeholder conversion label "fb_residential_lp".
      // Additive GA4 conversion (no PII) — fires only when GA4 is configured.
      trackConversion(
        "residential_quote_request",
        { form_type: "lp_fb_residential", service_category: "residential", customer_segment: "residential", lead_source_surface: "lp_fb_residential" },
        { dedupeKey: convKey },
      );
    },
    onError: () => {
      toast({ title: "Something went wrong", description: "Please call (862) 419-1763", variant: "destructive" });
    },
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.phone && !form.email) {
      toast({ title: "Please enter your phone number", variant: "destructive" });
      return;
    }
    const [firstName, ...rest] = form.name.trim().split(/\s+/);
    captureLead.mutate({
      firstName: firstName ?? "",
      lastName: rest.join(" "),
      email: form.email,
      phone: form.phone,
      captureType: "lp_fb_residential",
      ...captureContext(),
      message: "Facebook LP: Residential Homeowners Replacement",
      website: honeypot.website || undefined,
      company_url: honeypot.company_url || undefined,
      _ts: loadedAt.current,
      cfTurnstileResponse: turnstileToken || undefined,
      formVersion: TCPA_FORM_VERSION,
    });
  };

  return (
    <div className="min-h-screen bg-white font-sans">
      {/* Top Bar */}
      <div className="bg-[#1e3a5f] text-white py-2 px-4 text-center text-sm font-medium">
        🏠 NJ Homeowners: <strong className="text-[#ff6b35]">Rebates</strong> on a new heat pump. We do the paperwork. Financing available.
      </div>

      {/* Hero — Facebook style: story-driven, visual, emotional */}
      <section className="py-5 md:py-12 px-4 bg-gradient-to-b from-blue-50 to-white">
        <div className="max-w-4xl mx-auto text-center">
          <Badge className="hidden md:inline-flex mb-4 bg-green-100 text-green-800 border border-green-200">✅ For NJ Homeowners — Free Assessment</Badge>
          <h1 className="text-2xl md:text-5xl font-bold text-[#1e3a5f] leading-tight mb-2 md:mb-4">
            Replace Your Old Heating or AC <span className="text-[#ff6b35]">With Rebates</span>
          </h1>
          <p className="text-base md:text-xl text-gray-600 mb-4 md:mb-6 max-w-2xl mx-auto">
            Many NJ homeowners qualify for rebates on a new heat pump. At a free in-home assessment we check what you qualify for, size the system to your home, and handle the rebate paperwork. Financing available.
          </p>

          {/* Lead Form — centered, prominent */}
          <div className="max-w-md mx-auto bg-white rounded-2xl shadow-xl border border-gray-100 p-4 md:p-6">
            {submitted ? (
              <div className="text-center py-6">
                <CheckCircle className="h-14 w-14 text-green-500 mx-auto mb-3" />
                <h3 className="text-xl font-bold text-[#1e3a5f] mb-2">You're In!</h3>
                <p className="text-gray-600 text-sm mb-4">We'll call you to schedule your free assessment.</p>
                <a href="tel:+18624191763">
                  <Button className="w-full bg-[#ff6b35] hover:bg-[#ff6b35]/90 text-white font-bold">
                    <Phone className="h-4 w-4 mr-2" /> Call (862) 419-1763
                  </Button>
                </a>
              </div>
            ) : (
              <>
                <a href="tel:+18624191763" className="block mb-4">
                  <Button type="button" className="w-full bg-[#1e3a5f] hover:bg-[#1e3a5f]/90 text-white font-bold py-4">
                    <Phone className="h-4 w-4 mr-2" /> Call Now: (862) 419-1763
                  </Button>
                </a>
                <p className="text-xs text-gray-500 text-center mb-4">Old furnace, boiler or AC? Call for a free in-home replacement assessment.</p>
                <h2 className="text-lg font-bold text-[#1e3a5f] mb-1 text-center">Or Request Your Free Assessment</h2>
                <p className="text-xs text-gray-400 text-center mb-4">Two fields. We call you back.</p>
                <form onSubmit={handleSubmit} className="space-y-3">
                  <HoneypotFields values={honeypot} onChange={setHoneypot} />
                  <Input autoComplete="name" placeholder="Your Name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
                  <Input type="tel" inputMode="tel" autoComplete="tel" required placeholder="Phone Number" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
                  <Input type="email" autoComplete="email" placeholder="Email (optional)" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
                  <Turnstile className="flex justify-center" onVerify={setTurnstileToken} onExpire={() => setTurnstileToken("")} />
                  <Button type="submit" disabled={captureLead.isPending} className="w-full bg-[#ff6b35] hover:bg-[#ff6b35]/90 text-white font-bold py-4">
                    {captureLead.isPending ? "Sending..." : "Get My Free Assessment →"}
                  </Button>
                <TcpaDisclosure />
                  </form>
                <p className="text-xs text-gray-400 text-center mt-3">We never sell your info. Unsubscribe anytime.</p>
              </>
            )}
          </div>
          {/* Social Proof Bar */}
          <div className="flex flex-wrap justify-center gap-6 mt-6 text-sm text-gray-500">
            <span className="flex items-center gap-1"><CheckCircle className="h-4 w-4 text-green-500" /> NJ Master HVACR License #19HC00400700</span>
            <span className="flex items-center gap-1"><Home className="h-4 w-4 text-[#ff6b35]" /> Free in-home assessment</span>
            <span className="flex items-center gap-1"><Clock className="h-4 w-4 text-[#1e3a5f]" /> Written quote before you decide</span>
          </div>

        </div>
      </section>

      {/* Rebates + financing (owner Nov 30 2026) — no amounts, no OBR. */}
      <section id="rebates" className="py-12 px-4 bg-white">
        <div className="max-w-4xl mx-auto">
          <div className="text-center mb-8">
            <FileText className="h-10 w-10 text-[#ff6b35] mx-auto mb-3" />
            <h2 className="text-3xl font-bold text-[#1e3a5f] mb-2">{REBATE_HEADING}</h2>
            <p className="text-gray-600 max-w-2xl mx-auto">{REBATE_INTRO}</p>
          </div>
          <div className="grid sm:grid-cols-2 gap-4 max-w-3xl mx-auto">
            {REBATE_POINTS.map((point, i) => (
              <div key={point} className="flex items-start gap-3 bg-blue-50 rounded-xl border border-blue-100 p-4">
                {i === 2 ? <CreditCard className="h-5 w-5 text-[#1e3a5f] shrink-0 mt-0.5" /> : <CheckCircle className="h-5 w-5 text-green-500 shrink-0 mt-0.5" />}
                <span className="text-gray-700">{point}</span>
              </div>
            ))}
          </div>
          <p className="text-xs text-gray-500 text-center mt-6 max-w-2xl mx-auto">{REBATE_FOOTNOTE}</p>
        </div>
      </section>

      {/* How it works — verified facts only. No price
          estimates or testimonials until real, attributable ones exist. */}
      <section className="py-12 px-4 bg-[#1e3a5f] text-white">
        <div className="max-w-4xl mx-auto text-center">
          <h2 className="text-3xl font-bold mb-2">How It Works</h2>
          <p className="text-white/70 mb-8">Three steps from old system to new heat pump</p>
          <div className="grid md:grid-cols-3 gap-4">
            {[
              { label: "1. Free assessment", sub: "We look at your home, your current system and your ductwork, and size the new system.", icon: Home },
              { label: "2. Clear quote", sub: "You get a written quote with the equipment, scope, timeline and any rebate before you decide anything.", icon: DollarSign },
              { label: "3. Installation + rebate", sub: "Licensed installation, permits and inspections handled for you, and we submit your rebate paperwork. Optional 10-year parts & labor coverage.", icon: Leaf },
            ].map((item) => (
              <div key={item.label} className="bg-white/10 rounded-xl p-5 text-left">
                <item.icon className="h-6 w-6 text-[#ff6b35] mb-2" />
                <div className="font-semibold mb-1">{item.label}</div>
                <div className="text-sm text-white/70">{item.sub}</div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Optional coverage — matches the "Optional 10-Year Coverage" Google Ads headlines that land here.
          Wording comes from VERIFIED_FACTS.warranty only: optional paid add-on, parts & labor, 10 years,
          $0 deductible, all major brands, existing systems only after an eligibility inspection. */}
      <section id="coverage" className="py-12 px-4 bg-gray-50">
        <div className="max-w-4xl mx-auto">
          <div className="text-center mb-8">
            <ShieldCheck className="h-10 w-10 text-[#1e3a5f] mx-auto mb-3" />
            <h2 className="text-3xl font-bold text-[#1e3a5f] mb-2">{COVERAGE_HEADING}</h2>
            <p className="text-gray-600 max-w-2xl mx-auto">{COVERAGE_INTRO}</p>
          </div>
          <div className="grid sm:grid-cols-2 gap-4 max-w-3xl mx-auto">
            {COVERAGE_POINTS.map((point) => (
              <div key={point} className="flex items-start gap-3 bg-white rounded-xl border border-gray-100 p-4">
                <CheckCircle className="h-5 w-5 text-green-500 shrink-0 mt-0.5" />
                <span className="text-gray-700">{point}</span>
              </div>
            ))}
          </div>
          <p className="text-xs text-gray-500 text-center mt-6 max-w-2xl mx-auto">{COVERAGE_FOOTNOTE}</p>
          <div className="text-center mt-4">
            <a href="/warranty" className="inline-flex items-center font-semibold text-[#1e3a5f] hover:underline">
              See coverage details <ArrowRight className="h-4 w-4 ml-1" />
            </a>
          </div>
        </div>
      </section>

      {/* Bottom CTA */}
      <section className="py-12 px-4 bg-[#ff6b35] text-white text-center">
        <div className="max-w-2xl mx-auto">
          <h2 className="text-3xl font-bold mb-3">Find Out What You Qualify For</h2>
          <p className="text-white/90 mb-6">The assessment is free and there is no obligation.</p>
          <div className="flex flex-col sm:flex-row gap-4 justify-center">
            <a href="tel:+18624191763">
              <Button size="lg" className="bg-white text-[#ff6b35] hover:bg-gray-100 font-bold px-8">
                <Phone className="h-5 w-5 mr-2" /> Call (862) 419-1763
              </Button>
            </a>
            <Button size="lg" variant="outline" className="border-white text-white hover:bg-white/10" onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })}>
              Check Eligibility <ArrowRight className="h-5 w-5 ml-2" />
            </Button>
          </div>
        </div>
      </section>

      {/* Last-chance email capture for paid visitors leaving without submitting. */}
      {!submitted && <ExitIntentPopup />}
    </div>
  );
}
