/**
 * Netlify Edge Function — injects correct SEO meta tags into the HTML
 * response for every page so crawlers see real content without JS.
 *
 * Runs at the CDN edge, rewrites the <head> of the SPA index.html
 * before it reaches the browser/crawler.
 *
 * ENHANCED: Now handles city pages, direct-install pages, og:image,
 * and adds prerender hints for search engine bots.
 */

import blogPosts from "./blog-meta.json" with { type: "json" };
import routesManifest from "./routes-manifest.json" with { type: "json" };
import { PHONE_DISPLAY as PHONE } from "../../shared/business.ts";
import { isInternalRoute } from "../../client/src/lib/navigation.ts";
import { NOINDEX_FOLLOW_PATHS, NOINDEX_NOFOLLOW_PATHS } from "../../shared/seoLockedRoutes.ts";
import overrides from "./seo-meta-overrides.json" with { type: "json" };

// PR-1 item E: /lp/rebate-guide is a pure duplicate of /rebate-guide.
const CANONICAL_OVERRIDES: Record<string, string> = {
  "/lp/rebate-guide": "https://mechanicalenterprise.com/rebate-guide",
};

const BASE = "https://mechanicalenterprise.com";
// PR-1 item H: was "...#1 MWBE HVAC Contractor..." — "#1" is an unverified
// claim (no certification/ranking documentation in the repo). Kept in sync
// with the client-side title in client/src/pages/Home.tsx (useSEO call).
// docs/positioning-warranty-spec.md §4 — leads with installation + optional
// 10-year coverage; no rebate promotion (owner, Nov 10 2026).
const DEFAULT_TITLE = "NJ HVAC Install & 10-Year Coverage | Mechanical Enterprise";
const DEFAULT_DESC =
  `Licensed NJ HVAC installation with optional 10-year parts & labor coverage. Free in-home assessment. Call ${PHONE}.`;
const DEFAULT_OG_IMAGE = `${BASE}/og-default.png`;

// ── Known page metadata ────────────────────────────────────────────────────

interface PageMeta {
  title: string;
  description: string;
  ogImage?: string;
}

const PAGE_META: Record<string, PageMeta> = {
  "/": { title: DEFAULT_TITLE, description: DEFAULT_DESC },
  // Warm & Safe senior campaign (owner, Nov 12 2026): link previews must show
  // the initiative, not the site default.
  "/warm-and-safe": {
    title: "Warm & Safe: Help a Senior Neighbor Stay Warm This Winter",
    description:
      "Know a NJ senior without safe heat? Nominate them for a free in-home heating assessment. For every 20 installations, Mechanical Enterprise installs a free heating system for a senior.",
    ogImage: `${BASE}/og-warm-and-safe.jpg`,
  },
  "/safe-and-warm": {
    title: "Warm & Safe: Nominate a NJ Senior for Safe Heat This Winter",
    description:
      "Know a NJ senior without safe heat? Nominate them for a free in-home heating assessment. For every 20 installations, Mechanical Enterprise installs a free heating system for a senior.",
    ogImage: `${BASE}/og-warm-and-safe.jpg`,
  },
  "/residential": {
    title: "Residential HVAC Installation NJ | Heat Pump & AC",
    description: "Expert residential HVAC installation in NJ. Heat pumps, central AC, ductless mini-splits & furnaces. Optional 10-year parts & labor coverage. Free in-home assessment.",
  },
  "/commercial": {
    title: "Commercial HVAC Contractor NJ | Direct Install | Up to 80% Covered",
    description: "Commercial HVAC installation & repair in NJ. PSE&G Direct Install covers up to 80% of costs. VRF/VRV specialists. MWBE certified. Free commercial assessment. Call (862) 419-1763.",
  },
  "/rebate-calculator": {
    title: "NJ HVAC Rebate Calculator | Mechanical Enterprise",
    description: "Calculate your NJ heat pump rebate in 2 minutes. PSE&G rebates up to $16K. Free assessment, no obligation.",
  },
  "/services": {
    title: "HVAC Services | Mechanical Enterprise NJ",
    description: "Full-service HVAC contractor in New Jersey. Installation, repair, maintenance. Heat pumps, AC, furnaces. WMBE certified.",
  },
  "/about": {
    title: "About Mechanical Enterprise | NJ HVAC Contractor",
    description: "Licensed NJ HVAC contractor serving 15 counties. WMBE/SBE certified. PSE&G approved. Call (862) 419-1763.",
  },
  "/company": {
    title: "Company Facts | Mechanical Enterprise LLC | NJ HVAC",
    description: "Mechanical Enterprise LLC: contact details, counties served, HVAC services and optional 10-year parts & labor coverage in New Jersey.",
  },
  "/contact": {
    title: "Contact Mechanical Enterprise | NJ HVAC",
    description: "Contact Mechanical Enterprise for HVAC service in New Jersey. Call (862) 419-1763 or request a free assessment online.",
  },
  "/blog": {
    title: "NJ HVAC Blog | Installation Guides & Heat Pump Tips",
    description: "HVAC installation guides for NJ homes and buildings: heat pumps, R22 replacement, oil-to-electric conversion and choosing the right system.",
  },
  "/direct-install": {
    title: "NJ Direct Install Program | Free Lighting & 80% HVAC | Mechanical Enterprise",
    description: "NJ Direct Install Program covers 100% of commercial lighting and up to 80% of HVAC. PSE&G Trade Ally. Free assessment for NJ businesses.",
  },
  "/pseg-rebate-contractor-nj": {
    title: "PSE&G Approved HVAC Contractor NJ | Mechanical Enterprise",
    description: "PSE&G-approved HVAC contractor for NJ rebate programs. We handle all paperwork. Up to $16K in rebates. Free assessment.",
  },
  "/pseg-rebate-checklist": {
    title: "PSE&G Rebate Checklist NJ | Mechanical Enterprise",
    description: "Complete PSE&G rebate checklist for NJ homeowners. Every step from assessment to rebate check. Free assessment included.",
  },
  "/rebate-guide": {
    title: "NJ HVAC Rebate Guide 2026 | Mechanical Enterprise",
    description: "Complete guide to every NJ HVAC rebate in 2026. PSE&G and state programs, up to $16K in combined savings.",
  },
  "/maintenance": {
    title: "HVAC Maintenance Plans NJ | Mechanical Enterprise",
    description: "HVAC maintenance plans for NJ homes and businesses. Prevent breakdowns, extend system life, maintain warranty coverage.",
  },
  "/testimonials": {
    title: "Customer Reviews | Mechanical Enterprise NJ",
    description: "Read what NJ homeowners and businesses say about Mechanical Enterprise HVAC installations.",
  },
  "/careers": {
    title: "HVAC Careers NJ | Mechanical Enterprise",
    description: "Join Mechanical Enterprise. HVAC technician and installer positions in New Jersey. Competitive pay, benefits, growth.",
  },
  "/partnerships": {
    title: "HVAC Referral Partnerships | Mechanical Enterprise NJ",
    description: "Partner with Mechanical Enterprise for HVAC referrals in NJ. Real estate agents, contractors, property managers welcome.",
  },
  // The 8 ServicePage-routed slugs (client/src/App.tsx) — title/description
  // here MUST exactly mirror what ServicePage.tsx's useSEO() call produces
  // for that slug, or the pre-render (crawler/social-share) value and the
  // post-hydration client value would disagree. Previously these all fell
  // through to DEFAULT_TITLE (the homepage's own title/description).
  "/heat-pump-installation-nj": {
    title: "Heat Pump Installation NJ | Free Assessment | Mechanical Enterprise",
    description: "Heat Pump installation in NJ with optional 10-year parts & labor coverage. Free in-home assessment, optional 10-year parts & labor coverage. Call (862) 419-1763.",
  },
  "/central-ac-installation-nj": {
    title: "Central AC Installation NJ | Free Assessment | Mechanical Enterprise",
    description: "Central AC installation in NJ with optional 10-year parts & labor coverage. Free in-home assessment, optional 10-year parts & labor coverage. Call (862) 419-1763.",
  },
  "/ductless-mini-split-installation-nj": {
    title: "Ductless Mini-Split Installation NJ | Free Assessment | Mechanical Enterprise",
    description: "Ductless Mini-Split installation in NJ with optional 10-year parts & labor coverage. Free in-home assessment, optional 10-year parts & labor coverage. Call (862) 419-1763.",
  },
  "/vrv-vrf-installation-nj": {
    title: "VRV/VRF System Installation NJ | Free Assessment | Mechanical Enterprise",
    description: "VRV/VRF System installation in NJ with optional 10-year parts & labor coverage. Free in-home assessment, optional 10-year parts & labor coverage. Call (862) 419-1763.",
  },
  "/hvac-system-replacement-nj": {
    title: "Full HVAC System Replacement Installation NJ | Free Assessment | Mechanical Enterprise",
    description: "Full HVAC System Replacement installation in NJ. Free in-home assessment, optional 10-year parts & labor coverage. Licensed NJ contractor. Call (862) 419-1763.",
  },
  "/commercial-hvac-installation-nj": {
    title: "Commercial HVAC Installation NJ | Free Assessment | Mechanical Enterprise",
    description: "Commercial HVAC installation in NJ. Free in-home assessment, optional 10-year parts & labor coverage. Licensed NJ contractor. Call (862) 419-1763.",
  },
  "/heat-pump-rebates-nj": {
    title: "Heat Pump Rebates NJ Installation NJ | Free Assessment | Mechanical Enterprise",
    description: "Heat Pump Rebates NJ installation in NJ. Free in-home assessment, optional 10-year parts & labor coverage. Licensed NJ contractor. Call (862) 419-1763.",
  },
  "/hvac-financing-nj": {
    title: "HVAC Financing Installation NJ | Free Assessment | Mechanical Enterprise",
    description: "HVAC Financing installation in NJ. Free in-home assessment, optional 10-year parts & labor coverage. Licensed NJ contractor. Call (862) 419-1763.",
  },
  // Mirrors client/src/pages/PromosLanding.tsx, which has no useSEO() call
  // of its own — this is the only title/description this page gets, so it
  // is authoritative rather than mirroring anything.
  "/promos": {
    title: "NJ HVAC Upgrade Promotions | Mechanical Enterprise",
    description: "Residential HVAC upgrade promotions and real project examples for NJ homeowners — financing options and project examples.",
  },
  // Mirrors client/src/pages/Privacy.tsx / Terms.tsx / Referral.tsx / CompetitorPage.tsx's own useSEO() calls exactly.
  "/privacy": {
    title: "Privacy Policy | Mechanical Enterprise",
    description: "Privacy policy for Mechanical Enterprise LLC — how we collect, use, and protect your personal information, including SMS/text messaging.",
  },
  "/terms": {
    title: "Terms of Service | Mechanical Enterprise",
    description: "Terms of service for Mechanical Enterprise LLC — conditions for using our website, HVAC services, and SMS/text messaging program.",
  },
  "/referral": {
    title: "Referral Program — Earn $500 Per Referral | Mechanical Enterprise",
    description: "Know someone who needs HVAC work? Send them our way. Earn $500 when they book. No cap. Open to everyone. Newark NJ.",
  },
  "/vs-aj-perri": {
    title: "A.J. Perri Alternative NJ | Free Assessment | Mechanical Enterprise",
    description: "Looking for an alternative to A.J. Perri in NJ? Mechanical Enterprise offers free HVAC assessments, optional 10-year parts & labor coverage, and local Newark-based service. Call (862) 419-1763.",
  },
  "/vs-gold-medal-service": {
    title: "Gold Medal Service Alternative NJ | Free Assessment | Mechanical Enterprise",
    description: "Looking for an alternative to Gold Medal Service in NJ? Mechanical Enterprise offers free HVAC assessments, optional 10-year parts & labor coverage, and local Newark-based service. Call (862) 419-1763.",
  },
  "/vs-horizon-services": {
    title: "Horizon Services Alternative NJ | Free Assessment | Mechanical Enterprise",
    description: "Looking for an alternative to Horizon Services in NJ? Mechanical Enterprise offers free HVAC assessments, optional 10-year parts & labor coverage, and local Newark-based service. Call (862) 419-1763.",
  },
  "/vs-hutchinson": {
    title: "Hutchinson Alternative NJ | Free Assessment | Mechanical Enterprise",
    description: "Looking for an alternative to Hutchinson in NJ? Mechanical Enterprise offers free HVAC assessments, optional 10-year parts & labor coverage, and local Newark-based service. Call (862) 419-1763.",
  },
  // /qualify and /assessment both route to client/src/pages/Qualify.tsx (no
  // useSEO() call of its own) — distinct titles since a shared exact title
  // would violate netlify/tests/inject-meta.test.ts's uniqueness check.
  "/qualify": {
    title: "Book a Free HVAC Assessment in NJ | Mechanical Enterprise",
    description: "Tell us about your home and system, then book a free in-home HVAC assessment with Mechanical Enterprise.",
  },
  "/assessment": {
    title: "Free HVAC Assessment NJ | Mechanical Enterprise",
    description: "Book a free HVAC assessment in NJ. Get a written replacement quote before you commit to anything.",
  },
  // /rebate-calc renders the identical RebateCalculator component as
  // /rebate-calculator — same precedent as /lp/rebate-guide vs /rebate-guide
  // above (a similar-but-distinct title, not an exact duplicate).
  "/rebate-calc": {
    title: "HVAC Rebate Calculator NJ | Mechanical Enterprise",
    description: "Quickly estimate your NJ heat pump rebate. PSE&G rebates up to $16K. Free assessment, no obligation.",
  },
  // NOINDEX_NOFOLLOW_PATHS already (shared/seoLockedRoutes.ts) — titles here
  // are for direct-visit/social-share correctness only, not indexing.
  "/courses": {
    title: "HVAC Training Courses | Mechanical Enterprise",
    description: "HVAC training and certification courses from Mechanical Enterprise.",
  },
  "/estimating": {
    title: "Takeoff & Estimating | Mechanical Enterprise",
    description: "Internal takeoff and estimating tool for Mechanical Enterprise commercial bids.",
  },
  "/presentation-2026": {
    title: "2026 Presentation | Mechanical Enterprise",
    description: "Mechanical Enterprise 2026 presentation materials.",
  },
  // Auth/portal utility pages — not marketing content, but still need a
  // real, distinct title so a direct visit or shared link isn't mislabeled.
  "/team-login": {
    title: "Team Login | Mechanical Enterprise",
    description: "Sign in to the Mechanical Enterprise team portal.",
  },
  "/accept-invite": {
    title: "Accept Team Invite | Mechanical Enterprise",
    description: "Accept your invitation to join the Mechanical Enterprise team portal.",
  },
  "/reset-password": {
    title: "Reset Your Password | Mechanical Enterprise",
    description: "Reset your Mechanical Enterprise team portal password.",
  },
};

// ── SEO landing pages (repair/service intent) ──────────────────────────────
// Titles/descriptions MUST stay in sync with client/src/data/seoLandingPages.ts
// (that file drives the client-side useSEO; this drives the crawler-facing meta).
interface LandingMeta { title: string; description: string; parent: "Residential" | "Commercial"; name: string }
const SEO_LANDING_META: Record<string, LandingMeta> = {
  "/ac-repair-nj": { parent: "Residential", name: "AC Repair", title: "AC Repair NJ | Same-Day Air Conditioning Repair | Mechanical Enterprise", description: "Same-day AC repair across New Jersey. Licensed techs, all makes, upfront pricing, rebates on upgrades. Call (862) 419-1763." },
  "/heating-repair-nj": { parent: "Residential", name: "Heating Repair", title: "Heating Repair NJ | Same-Day No-Heat Service | Mechanical Enterprise", description: "Fast heating repair across NJ — furnaces, boilers & heat pumps. Same-day & 24/7 no-heat service, upfront pricing. Call (862) 419-1763." },
  "/furnace-repair-nj": { parent: "Residential", name: "Furnace Repair", title: "Furnace Repair NJ | 24/7 No-Heat Service | Mechanical Enterprise", description: "Gas & electric furnace repair across NJ. Same-day & 24/7 no-heat service, safety checks, upfront pricing. Call (862) 419-1763." },
  "/boiler-repair-nj": { parent: "Residential", name: "Boiler Repair", title: "Boiler Repair NJ | Steam & Hot-Water Boilers | Mechanical Enterprise", description: "Boiler repair across NJ — steam & hot-water systems, no heat, leaks, low pressure. Same-day & 24/7 service. Call (862) 419-1763." },
  "/indoor-air-quality-nj": { parent: "Residential", name: "Indoor Air Quality", title: "Indoor Air Quality NJ | Air Purifiers & Filtration | Mechanical Enterprise", description: "Improve your NJ home's air — purifiers, filtration, UV lights, humidity control & duct sealing. Free assessment. Call (862) 419-1763." },
  "/heat-pump-repair-nj": { parent: "Residential", name: "Heat Pump Repair", title: "Heat Pump Repair NJ | Ducted & Ductless | Mechanical Enterprise", description: "Expert heat pump repair across NJ — no heat/cooling, defrost & refrigerant faults, all brands. Upgrade rebates. Call (862) 419-1763." },
  "/ductless-mini-split-repair-nj": { parent: "Residential", name: "Ductless Mini-Split Repair", title: "Ductless Mini-Split Repair NJ | All Brands | Mechanical Enterprise", description: "Mini-split repair across NJ — not cooling, leaks, error codes, comm faults. Mitsubishi, Daikin, Fujitsu & more. Call (862) 419-1763." },
  "/emergency-hvac-repair-nj": { parent: "Commercial", name: "Emergency HVAC Repair", title: "Emergency HVAC Repair NJ | Buildings & Multifamily", description: "Emergency HVAC repair for NJ apartment, office and retail buildings: no heat, no cooling, failed RTUs and boilers. Call (862) 419-1763 to report a failure." },
  "/commercial-hvac-service-nj": { parent: "Commercial", name: "Commercial HVAC Service", title: "Commercial HVAC Service & Repair NJ | RTU, VRF, PTAC", description: "Commercial HVAC repair and service calls for NJ offices, retail and multifamily buildings: RTUs, splits, VRF, PTACs and controls. Call (862) 419-1763." },
  "/commercial-rtu-service-nj": { parent: "Commercial", name: "RTU Service", title: "Rooftop Unit (RTU) Repair & Service NJ | Commercial", description: "Commercial rooftop unit repair and service in NJ: compressors, gas heat, economizers, belts and controls on packaged RTUs. Call (862) 419-1763." },
  "/commercial-hvac-maintenance-nj": { parent: "Commercial", name: "Commercial HVAC Maintenance", title: "Commercial HVAC Maintenance Agreements NJ | Portfolios", description: "Preventive HVAC maintenance agreements for NJ commercial and multifamily buildings, priced per unit per year with quarterly reports. (862) 419-1763." },
  "/restaurant-hvac-nj": { parent: "Commercial", name: "Restaurant HVAC", title: "Restaurant HVAC & Kitchen Ventilation NJ | Mechanical Enterprise", description: "Restaurant HVAC across NJ — kitchen exhaust & makeup air, dining comfort, RTUs. Off-hours service to avoid closures. Call (862) 419-1763." },
  "/warehouse-hvac-nj": { parent: "Commercial", name: "Warehouse HVAC", title: "Warehouse HVAC NJ | Heating, Ventilation & Cooling | Mechanical Enterprise", description: "Warehouse & distribution HVAC across NJ — unit heaters, ventilation, HVLS, rooftop units. Worker comfort & compliance. Call (862) 419-1763." },
  "/office-building-hvac-nj": { parent: "Commercial", name: "Office Building HVAC", title: "Office Building HVAC NJ | Multi-Zone Comfort | Mechanical Enterprise", description: "Office HVAC across NJ — RTUs, VAV/VRF, chillers, controls & IAQ. Tenant comfort, fewer complaints. Call (862) 419-1763." },
  "/industrial-hvac-nj": { parent: "Commercial", name: "Industrial HVAC", title: "Industrial HVAC NJ | Process Cooling & Chillers | Mechanical Enterprise", description: "Industrial HVAC across NJ — process cooling, chillers, ventilation & makeup air. 24/7 uptime & compliance. Call (862) 419-1763." },
  // docs/positioning-warranty-spec.md §3/§4 — breadcrumb parent "Residential" per spec's "breadcrumb → Residential".
  // Meta description trimmed from the spec's literal 170-char text to fit the 155-char limit (shared/seoLinter.ts).
  "/warranty": { parent: "Residential", name: "10-Year Coverage", title: "10-Year Parts & Labor HVAC Coverage | Mechanical Enterprise", description: "Optional 10-year parts & labor coverage for new HVAC installs and qualifying existing systems in NJ. No deductible on covered repairs. Call (862) 419-1763." },
  // docs/positioning-warranty-spec.md §9d.
  "/commercial/property-managers": { parent: "Commercial", name: "Property Manager Portfolio Pricing", title: "Fixed Per-Unit HVAC Pricing for Portfolios | Mechanical Enterprise", description: "Fixed per-unit HVAC pricing for NJ property portfolios — PTAC, mini-split, RTU, split. Quarterly reporting, one point of contact. Free consultation." },
  "/commercial/hvac-service-contracts": { parent: "Commercial", name: "Portfolio Service Contracts", title: "Portfolio-Wide HVAC Service Contracts | Mechanical Enterprise", description: "Portfolio-wide HVAC service contracts for NJ commercial buildings — fixed per-unit pricing, one point of contact, quarterly reporting. Free consultation." },
};

// ── Dynamic page metadata generators ──────────────────────────────────────

function getCityMeta(slug: string): PageMeta & { canonical: string } {
  // slug is like "hvac-newark-nj" — extract city name
  const cityPart = slug.replace("hvac-", "").replace("-nj", "");
  const city = cityPart.split("-").map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
  return {
    title: `${city} NJ HVAC Contractor | AC & Heat Pump Installation | Up to $16K Rebates`,
    description: `Top-rated HVAC contractor in ${city}, NJ. Heat pump, central AC & furnace installation and repair. Up to $16K in NJ rebates. Free assessment, no obligation. Call ${PHONE}.`,
    canonical: `${BASE}/${slug}`,
  };
}

function getDirectInstallMeta(slug: string): PageMeta & { canonical: string } {
  // slug is like "accounting-offices-nj"
  const industryPart = slug.replace("-nj", "");
  const industry = industryPart.split("-").map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
  return {
    title: `Free HVAC & Lighting for ${industry} in NJ | Direct Install Program`,
    description: `NJ ${industry.toLowerCase()} qualify for 100% free commercial lighting and up to 80% off HVAC upgrades through the NJ Direct Install Program. PSE&G Trade Ally. No upfront cost. Free assessment. Call ${PHONE}.`,
    canonical: `${BASE}/direct-install/${slug}`,
  };
}

function getLandingPageMeta(slug: string): PageMeta & { canonical: string } {
  const LP_META: Record<string, PageMeta> = {
    "heat-pump-rebates": {
      title: "NJ Heat Pump Rebates 2026 | Up to $16,000 Back | Mechanical Enterprise",
      description: "Get up to $16,000 in NJ heat pump rebates. PSE&G and state programs. Free assessment, we handle all paperwork.",
    },
    "emergency-hvac": {
      title: "Emergency HVAC Repair NJ | Same-Day Service | Mechanical Enterprise",
      description: "Emergency HVAC repair in NJ. Same-day service available. Licensed contractor. Call now for immediate assistance.",
    },
    "commercial-vrv": {
      title: "Commercial VRV/VRF Installation NJ | Mechanical Enterprise",
      description: "Commercial VRV/VRF system installation in NJ. Up to 80% covered by Direct Install. Free commercial assessment.",
    },
    "maintenance-offer": {
      title: "HVAC Maintenance Special NJ | Mechanical Enterprise",
      description: "HVAC maintenance plans for NJ homes. Prevent breakdowns, extend system life. Special offer available.",
    },
    "rebate-guide": {
      title: "NJ HVAC Rebate Guide 2026 | Every Program Explained",
      description: "Complete guide to NJ HVAC rebates in 2026. PSE&G, HEEHRA, Clean Heat. Up to $16,000 in combined residential savings.",
    },
    "referral-partner": {
      title: "HVAC Referral Partner Program NJ | Mechanical Enterprise",
      description: "Earn referral fees for HVAC leads in NJ. Real estate agents, contractors, property managers. Easy signup.",
    },
    "fb-commercial": {
      title: "Commercial HVAC Solutions NJ | Free Assessment | Mechanical Enterprise",
      description: "Commercial HVAC for NJ businesses. Direct Install covers up to 80%. Free assessment, PSE&G Trade Ally.",
    },
    "fb-residential": {
      title: "Home HVAC Installation NJ | Up to $16K Rebates | Mechanical Enterprise",
      description: "Residential HVAC installation in NJ. Heat pumps, central AC. Up to $16K in rebates. Free assessment.",
    },
  };
  const meta = LP_META[slug];
  if (meta) {
    return { ...meta, canonical: `${BASE}/lp/${slug}` };
  }
  return { title: DEFAULT_TITLE, description: DEFAULT_DESC, canonical: `${BASE}/lp/${slug}` };
}

/**
 * seo-bulk-approve override — title/meta a human approved via the gated
 * bulk-approve PR flow (docs/seo-bulk-approve-spec.md). Checked FIRST, ahead
 * of every other mechanism below (static PAGE_META, blog, city/direct-install
 * templates, LP pages) so an approved edit always wins regardless of which of
 * those five mechanisms would otherwise have served the page. This is the
 * ONLY place bulk-approve writes to — see server/seo/bulkApprove.ts. The
 * client-side equivalent is client/src/hooks/useSEO.ts, which imports this
 * same JSON file so hydration can never revert an approved title.
 */
type SeoOverride = { title: string; description: string };
const SEO_OVERRIDES = overrides as Record<string, SeoOverride>;

function getMetaForPath(urlPath: string): PageMeta & { canonical: string } {
  const clean = urlPath.split("?")[0].replace(/\/+$/, "") || "/";

  const override = SEO_OVERRIDES[clean];
  if (override) {
    return { title: override.title, description: override.description, canonical: `${BASE}${clean === "/" ? "" : clean}` };
  }

  // Blog post
  if (clean.startsWith("/blog/")) {
    const slug = clean.replace("/blog/", "");
    const post = (blogPosts as Array<{ slug: string; title: string; metaDescription: string }>).find(
      (p) => p.slug === slug
    );
    if (post) {
      return {
        title: `${post.title} | Mechanical Enterprise`,
        description: post.metaDescription,
        canonical: `${BASE}/blog/${post.slug}`,
      };
    }
  }

  // Known static page and SEO landing pages are checked BEFORE the city-page
  // regex below — a registered static route like /hvac-financing-nj or
  // /hvac-system-replacement-nj would otherwise match "/^\/hvac-[a-z-]+-nj$/"
  // and get a FABRICATED city page for a nonexistent town ("Financing, NJ").
  // Exact-key lookups here can never false-positive against a real city slug
  // (no city page is ever also a PAGE_META/SEO_LANDING_META key), so moving
  // them first is a pure bugfix with no new ambiguity.
  const landing = SEO_LANDING_META[clean];
  if (landing) {
    return { title: landing.title, description: landing.description, canonical: `${BASE}${clean}` };
  }
  const known = PAGE_META[clean];
  if (known) {
    return { ...known, canonical: `${BASE}${clean === "/" ? "" : clean}` };
  }

  // City page (hvac-*-nj pattern)
  if (clean.match(/^\/hvac-[a-z-]+-nj$/)) {
    return getCityMeta(clean.slice(1));
  }

  // Direct-install page
  if (clean.startsWith("/direct-install/") && clean !== "/direct-install") {
    const slug = clean.replace("/direct-install/", "");
    return getDirectInstallMeta(slug);
  }

  // Landing pages
  if (clean.startsWith("/lp/")) {
    const slug = clean.replace("/lp/", "");
    return getLandingPageMeta(slug);
  }

  // Fallback
  return { title: DEFAULT_TITLE, description: DEFAULT_DESC, canonical: `${BASE}${clean}` };
}

// ── PR-1: registered-route check (404 vs internal vs marketing) ────────────
// MANIFEST is the exact set of resolvable public marketing/content URLs —
// generated by scripts/generate-sitemap.ts from the App.tsx <Route> registry
// (plus enumerated blog/direct-install slugs) into routes-manifest.json. It
// is NOT the same list as sitemap.xml: some real, working pages (e.g.
// /courses, /portal) are deliberately kept out of the sitemap for SEO
// reasons but must still resolve normally here.
//
// Previously, ANY path matching /^\/hvac-[a-z-]+-nj$/ got a full,
// plausible-looking SEO title/description/canonical/JSON-LD from
// getCityMeta() even if no such city page was actually registered (e.g.
// /hvac-paterson-nj) — the "slug-based title injection for unregistered
// slugs" bug. Gating on MANIFEST first fixes it: an unregistered slug never
// reaches getMetaForPath()'s pattern matching.
const MANIFEST = new Set<string>(routesManifest as string[]);

// /courses/:id (CourseDetail) is the one public, non-CRM route with a
// dynamic param — it can't be enumerated into the manifest the way blog/
// direct-install slugs are. isInternalRoute() covers every other dynamic
// route (/leads/:id, /jobs/:id, /opportunities/:id, /takeoff-ai/:id,
// /portal/:rest*, etc. — all protect()-wrapped or under an internal prefix
// in client/src/lib/navigation.ts).
const PUBLIC_DYNAMIC_PREFIXES = ["/courses/"];

export interface RouteStatus {
  /** False only for a truly unregistered path — gets a real 404. */
  isRegistered: boolean;
  /** True for CRM/internal routes and public-dynamic (non-marketing) routes:
   *  known-good, but must never get fabricated marketing SEO metadata, and
   *  must get noindex (belt-and-braces alongside the X-Robots-Tag header). */
  isInternalOrDynamic: boolean;
}

export function getRouteStatus(pathname: string): RouteStatus {
  const clean = pathname.split("?")[0].replace(/\/+$/, "") || "/";
  const isInternalOrDynamic =
    isInternalRoute(clean) || PUBLIC_DYNAMIC_PREFIXES.some((p) => clean.startsWith(p));
  return { isRegistered: MANIFEST.has(clean) || isInternalOrDynamic, isInternalOrDynamic };
}

// ── HTML rewriting ─────────────────────────────────────────────────────────

function escHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function injectMeta(html: string, urlPath: string): string {
  const meta = getMetaForPath(urlPath);
  const t = escHtml(meta.title);
  const d = escHtml(meta.description);
  const c = escHtml(meta.canonical);
  const ogImage = escHtml(meta.ogImage || DEFAULT_OG_IMAGE);

  html = html.replace(/<title>[^<]*<\/title>/, `<title>${t}</title>`);
  html = html.replace(
    /<meta name="description" content="[^"]*" \/>/,
    `<meta name="description" content="${d}" />`
  );
  html = html.replace(
    /<meta property="og:title" content="[^"]*" \/>/,
    `<meta property="og:title" content="${t}" />`
  );
  html = html.replace(
    /<meta property="og:description" content="[^"]*" \/>/,
    `<meta property="og:description" content="${d}" />`
  );
  html = html.replace(
    /<meta property="og:url" content="[^"]*" \/>/,
    `<meta property="og:url" content="${c}" />`
  );
  html = html.replace(
    /<meta name="twitter:title" content="[^"]*" \/>/,
    `<meta name="twitter:title" content="${t}" />`
  );
  html = html.replace(
    /<meta name="twitter:description" content="[^"]*" \/>/,
    `<meta name="twitter:description" content="${d}" />`
  );

  // Inject og:image if not present
  if (!html.includes('og:image')) {
    html = html.replace(
      /<meta property="og:url"/,
      `<meta property="og:image" content="${ogImage}" />\n    <meta property="og:image:width" content="1200" />\n    <meta property="og:image:height" content="630" />\n    <meta property="og:url"`
    );
  }

  // Inject twitter:card and twitter:image if not present
  if (!html.includes('twitter:card')) {
    html = html.replace(
      /<meta name="twitter:title"/,
      `<meta name="twitter:card" content="summary_large_image" />\n    <meta name="twitter:image" content="${ogImage}" />\n    <meta name="twitter:title"`
    );
  }

  // Inject canonical link
  if (!html.includes('rel="canonical"')) {
    html = html.replace("</head>", `  <link rel="canonical" href="${c}" />\n  </head>`);
  }

  // Inject LocalBusiness JSON-LD schema on all pages
  if (!html.includes('"@type":"HVACBusiness"') && !html.includes('application/ld+json')) {
    const localBusinessSchema = JSON.stringify({
      "@context": "https://schema.org",
      "@type": "HVACBusiness",
      "name": "Mechanical Enterprise LLC",
      "url": BASE,
      "telephone": PHONE,
      "email": "info@mechanicalenterprise.com",
      "address": {
        "@type": "PostalAddress",
        "streetAddress": "Newark",
        "addressLocality": "Newark",
        "addressRegion": "NJ",
        "postalCode": "07102",
        "addressCountry": "US"
      },
      "geo": {
        "@type": "GeoCoordinates",
        "latitude": 40.7357,
        "longitude": -74.1724
      },
      "areaServed": {
        "@type": "State",
        "name": "New Jersey"
      },
      "priceRange": "$$",
      "openingHoursSpecification": [
        { "@type": "OpeningHoursSpecification", "dayOfWeek": ["Monday","Tuesday","Wednesday","Thursday","Friday"], "opens": "07:00", "closes": "18:00" },
        { "@type": "OpeningHoursSpecification", "dayOfWeek": "Saturday", "opens": "08:00", "closes": "14:00" }
      ],
      "sameAs": [
        "https://www.google.com/maps/place/Mechanical+Enterprise"
      ],
      "hasOfferCatalog": {
        "@type": "OfferCatalog",
        "name": "HVAC Services",
        "itemListElement": [
          { "@type": "Offer", "itemOffered": { "@type": "Service", "name": "Heat Pump Installation" } },
          { "@type": "Offer", "itemOffered": { "@type": "Service", "name": "Central AC Installation" } },
          { "@type": "Offer", "itemOffered": { "@type": "Service", "name": "Ductless Mini-Split Installation" } },
          { "@type": "Offer", "itemOffered": { "@type": "Service", "name": "Commercial VRF/VRV Systems" } },
          { "@type": "Offer", "itemOffered": { "@type": "Service", "name": "HVAC Repair & Maintenance" } }
        ]
      }
    });
    html = html.replace("</head>", `  <script type="application/ld+json">${localBusinessSchema}</script>\n  </head>`);
  }

  // Inject BreadcrumbList schema for non-homepage
  const clean = urlPath.split("?")[0].replace(/\/+$/, "") || "/";
  if (clean !== "/" && !html.includes('"@type":"BreadcrumbList"')) {
    const breadcrumbs = buildBreadcrumbs(clean);
    if (breadcrumbs.length > 0) {
      const breadcrumbSchema = JSON.stringify({
        "@context": "https://schema.org",
        "@type": "BreadcrumbList",
        "itemListElement": breadcrumbs
      });
      html = html.replace("</head>", `  <script type="application/ld+json">${breadcrumbSchema}</script>\n  </head>`);
    }
  }

  return html;
}

function buildBreadcrumbs(path: string): Array<{"@type": string; position: number; name: string; item: string}> {
  const items: Array<{"@type": string; position: number; name: string; item: string}> = [
    { "@type": "ListItem", position: 1, name: "Home", item: BASE }
  ];
  if (path.startsWith("/blog/")) {
    items.push({ "@type": "ListItem", position: 2, name: "Blog", item: `${BASE}/blog` });
    const slug = path.replace("/blog/", "");
    const title = slug.split("-").map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
    items.push({ "@type": "ListItem", position: 3, name: title.slice(0, 50), item: `${BASE}${path}` });
  } else if (path.startsWith("/direct-install/")) {
    items.push({ "@type": "ListItem", position: 2, name: "Direct Install", item: `${BASE}/direct-install` });
    const slug = path.replace("/direct-install/", "").replace("-nj", "");
    const title = slug.split("-").map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
    items.push({ "@type": "ListItem", position: 3, name: title, item: `${BASE}${path}` });
  } else if (path.match(/^\/hvac-[a-z-]+-nj$/)) {
    items.push({ "@type": "ListItem", position: 2, name: "Service Areas", item: `${BASE}/services` });
    const city = path.replace("/hvac-", "").replace("-nj", "").split("-").map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
    items.push({ "@type": "ListItem", position: 3, name: `${city}, NJ`, item: `${BASE}${path}` });
  } else if (path.startsWith("/lp/")) {
    items.push({ "@type": "ListItem", position: 2, name: "Offers", item: `${BASE}/lp/heat-pump-rebates` });
  } else if (SEO_LANDING_META[path]) {
    const lp = SEO_LANDING_META[path];
    const parentPath = lp.parent === "Commercial" ? "/commercial" : "/residential";
    items.push({ "@type": "ListItem", position: 2, name: `${lp.parent} HVAC`, item: `${BASE}${parentPath}` });
    items.push({ "@type": "ListItem", position: 3, name: lp.name, item: `${BASE}${path}` });
  } else {
    const pageName = path.slice(1).split("-").map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
    items.push({ "@type": "ListItem", position: 2, name: pageName, item: `${BASE}${path}` });
  }
  return items;
}

// ── Edge Function handler ──────────────────────────────────────────────────

export default async function handler(request: Request, context: any) {
  const url = new URL(request.url);

  // ── 301 Redirects for old/renamed URLs (must run before SPA fallback) ──
  const REDIRECTS: Record<string, string> = {
    "/blog/how-to-apply-pseg-rebate-nj": "/blog/pseg-rebate-application-process",
    "/blog/r22-replacement-cost-nj": "/blog/how-much-does-r22-replacement-cost-nj",
    "/blog/warehouse-lighting-hvac-direct-install-nj": "/blog/warehouse-hvac-nj",
    "/blog/old-ac-replacement-nj-rebates": "/blog/central-ac-replacement-nj-cost",
    "/blog/nj-direct-install-program-commercial-guide": "/direct-install",
    // Duplicated a city/service page's own ranking — see netlify.toml.
    "/blog/hvac-contractor-newark-nj": "/hvac-newark-nj",
    "/blog/hvac-contractor-jersey-city-nj": "/hvac-jersey-city-nj",
    "/blog/hvac-contractor-elizabeth-nj": "/hvac-elizabeth-nj",
    "/blog/hvac-contractor-clifton-nj": "/hvac-clifton-nj",
    "/blog/hvac-contractor-woodbridge-nj": "/hvac-woodbridge-nj",
    "/blog/commercial-hvac-newark-nj": "/commercial",
    "/blog/commercial-hvac-jersey-city-nj": "/commercial",
    "/blog/commercial-hvac-paterson-nj": "/commercial",
    "/blog/emergency-hvac-repair-newark-nj": "/lp/emergency-hvac",
    "/blog/heating-not-working-newark-nj": "/lp/emergency-hvac",
    // PR-1: pure content duplicate — /rebate-calc and /rebate-calculator both
    // render the exact same RebateCalculator component. Consolidate to one URL.
    // (/referral is intentionally NOT redirected here — see PR-1 notes: it is
    // the live URL Vapi's sendReferralLink SMS tool sends to real customers,
    // server/services/referralSms.ts CUSTOMER_REFERRAL_LINK. Flagged for the
    // owner rather than changed.)
    "/rebate-calc": "/contact",
    // Owner decision Nov 10 2026: no residential rebate promotion — the rebate pages are retired.
    // (The 49 rebate-topic blog posts stay live as-is; see shared/excludedPrograms.ts.)
    "/rebate-calculator": "/contact",
    "/rebate-guide": "/residential",
    "/lp/rebate-guide": "/lp/fb-residential",
    "/lp/heat-pump-rebates": "/lp/fb-residential",
    "/pseg-rebate-contractor-nj": "/residential",
    "/pseg-rebate-checklist": "/contact",
    "/heat-pump-rebates-nj": "/heat-pump-installation-nj",
    "/promos": "/residential",
    // Owner rule: no PSE&G On-Bill Repayment in marketing — both OBR posts taken down Nov 10 2026.
    "/blog/pseg-on-bill-repayment-hvac": "/blog/hvac-financing-nj-options",
    "/blog/nj-on-bill-repayment-zero-upfront-hvac": "/blog/hvac-financing-nj-options",
  };
  const redirectTarget = REDIRECTS[url.pathname.length > 1 ? url.pathname.replace(/\/+$/, "") : url.pathname];
  if (redirectTarget) {
    // Keep the query string (utm_*, gclid, fbclid, …) so paid clicks on a
    // retired ad URL like /lp/heat-pump-rebates keep their attribution — the
    // lead form reads it back from window.location.href.
    return new Response(null, {
      status: 301,
      headers: { "Location": `${url.origin}${redirectTarget}${url.search}` },
    });
  }

  // Private pages: /p/<slug> serves the page at URL (proxied), from the PRIVATE_SHORT_LINKS env var
  // (JSON {slug: url}) set in Netlify. Slugs and targets never live in this
  // public repo. Unknown slugs fall through to the normal 404.
  if (url.pathname.startsWith("/p/")) {
    try {
      const links = JSON.parse(Deno.env.get("PRIVATE_SHORT_LINKS") ?? "{}") as Record<string, string>;
      const target = links[url.pathname.slice(3).replace(/\/+$/, "")];
      if (target && /^https:\/\//.test(target)) {
        // Serve the page in place so the address bar stays on our domain.
        const upstream = await fetch(target, { headers: { "Accept": "text/html" } });
        return new Response(upstream.body, {
          status: upstream.status,
          headers: {
            "Content-Type": upstream.headers.get("content-type") ?? "text/html; charset=utf-8",
            "X-Robots-Tag": "noindex, nofollow, noarchive",
            "Cache-Control": "no-store",
          },
        });
      }
    } catch { /* bad JSON → fall through */ }
  }

  // Static files — skip entirely so Netlify serves them as-is
  if (url.pathname.endsWith(".xml") || url.pathname.endsWith(".txt") || url.pathname.endsWith(".csv") || url.pathname === "/247-partners.html") {
    return;
  }

  // Terms pages are versioned, standalone static HTML that must render
  // identically forever — never rewrite their <head>. (/terms itself is a
  // 302 redirect handled by netlify.toml; skipping it here is harmless.)
  if (url.pathname === "/terms" || url.pathname.startsWith("/terms/")) {
    return;
  }

  // Partner update links are 302s to external pages (netlify.toml) — pass through.
  if (url.pathname.startsWith("/partners/")) {
    return;
  }

  // Skip non-HTML requests (assets, API, etc.)
  if (
    url.pathname.startsWith("/api/") ||
    url.pathname.startsWith("/assets/") ||
    url.pathname.match(/\.\w{2,5}$/) // has file extension like .js, .css, .png
  ) {
    return;
  }

  // Get the original response (index.html via SPA fallback)
  const response = await context.next();

  // Only rewrite HTML responses
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("text/html")) {
    return response;
  }

  const html = await response.text();
  const { isRegistered, isInternalOrDynamic } = getRouteStatus(url.pathname);

  if (!isRegistered) {
    // Real 404: same empty SPA shell (client-side NotFound already renders
    // correctly here — wouter's <Route component={NotFound}/> catch-all),
    // but with an honest status code and no fabricated SEO metadata.
    let notFoundHtml = html.replace(/<title>[^<]*<\/title>/, "<title>Page Not Found | Mechanical Enterprise</title>");
    if (!notFoundHtml.includes('name="robots"')) {
      notFoundHtml = notFoundHtml.replace("</head>", `  <meta name="robots" content="noindex" />\n  </head>`);
    }
    return new Response(notFoundHtml, {
      status: 404,
      headers: response.headers,
    });
  }

  if (isInternalOrDynamic) {
    // CRM/internal or public-dynamic (non-marketing) route: known-good, but
    // never gets the marketing injectMeta() treatment (no fabricated title/
    // canonical/JSON-LD for a dashboard page). Belt-and-braces noindex meta
    // tag alongside the X-Robots-Tag header (netlify.toml) — see PR-1 item B.
    let internalHtml = html;
    if (!internalHtml.includes('name="robots"')) {
      internalHtml = internalHtml.replace("</head>", `  <meta name="robots" content="noindex, nofollow" />\n  </head>`);
    }
    return new Response(internalHtml, {
      status: response.status,
      headers: response.headers,
    });
  }

  let rewritten = injectMeta(html, url.pathname);
  const clean = url.pathname.split("?")[0].replace(/\/+$/, "") || "/";

  // PR-1 items C/E/K/L: real marketing-adjacent pages that must still resolve
  // normally and keep sensible title/description (so injectMeta() above ran
  // as usual), but must not be indexed. Belt-and-braces meta tag alongside
  // the matching X-Robots-Tag header in netlify.toml.
  const robotsValue = NOINDEX_FOLLOW_PATHS.has(clean)
    ? "noindex, follow"
    : NOINDEX_NOFOLLOW_PATHS.has(clean)
      ? "noindex, nofollow"
      : null;
  if (robotsValue && !rewritten.includes('name="robots"')) {
    rewritten = rewritten.replace("</head>", `  <meta name="robots" content="${robotsValue}" />\n  </head>`);
  }

  // PR-1 item E: /lp/rebate-guide canonicalizes to /rebate-guide instead of
  // the self-canonical injectMeta() already wrote above.
  const canonicalOverride = CANONICAL_OVERRIDES[clean];
  if (canonicalOverride) {
    rewritten = rewritten.replace(
      /<link rel="canonical" href="[^"]*" \/>/,
      `<link rel="canonical" href="${canonicalOverride}" />`
    );
  }

  return new Response(rewritten, {
    status: response.status,
    headers: response.headers,
  });
}

export const config = {
  path: "/*",
};
