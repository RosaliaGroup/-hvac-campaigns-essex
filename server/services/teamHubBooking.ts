/**
 * "Ask Jhon" bookings (owner, Dec 11): when a caller marks "Visit booked" on a visit the
 * team confirmed, the Daily Hub calls this to put it on the CRM calendar for everyone.
 *
 * POST /api/team-hub/book-visit   header x-hub-secret: TEAM_HUB_SECRET
 *
 * Goes through the same `appointments.create` procedure as a staff booking, so it gets
 * the same customer/property linking, the client's confirmation text, the CRM calendar
 * entry and Google Calendar invites (Jhon, sales@ and the client when we have an email).
 * Idempotent per visit request (marker in the appointment notes).
 */
import type { Express, Request, Response } from "express";
import { timingSafeEqual } from "node:crypto";
import { like } from "drizzle-orm";
import { appointments, leadCaptures } from "../../drizzle/schema";
import { eq } from "drizzle-orm";
import { getDb, getTeamMemberByEmail } from "../db";

const JHON = "jhon@mechanicalenterprise.com";
const SALES = "sales@mechanicalenterprise.com";

function secretOk(req: Request): boolean {
  const want = process.env.TEAM_HUB_SECRET?.trim();
  const got = String(req.headers["x-hub-secret"] ?? "");
  if (!want || want.length < 24 || got.length !== want.length) return false;
  return timingSafeEqual(Buffer.from(got), Buffer.from(want));
}

/** "2026-12-14" + 10 (New York wall clock) → the real instant, DST-safe. */
export function nyWallClockToDate(date: string, hour: number): Date {
  const [y, m, d] = date.split("-").map(Number);
  const guess = new Date(Date.UTC(y, m - 1, d, hour));
  const off = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", timeZoneName: "shortOffset" })
    .formatToParts(guess).find((p) => p.type === "timeZoneName")?.value ?? "GMT-5";
  const h = Number(off.replace("GMT", "") || "0");
  return new Date(Date.UTC(y, m - 1, d, hour - h));
}

const s = (v: unknown, max = 1000) => (typeof v === "string" ? v.trim().slice(0, max) : "");

export function registerTeamHubBookingRoute(app: Express) {
  app.post("/api/team-hub/book-visit", async (req: Request, res: Response) => {
    if (!secretOk(req)) return res.status(401).json({ error: "unauthorized" });
    const b = req.body ?? {};
    const requestId = Number(b.request_id);
    const date = s(b.confirmed_date, 10), hour = Number(b.confirmed_hour);
    const phone = s(b.phone, 50), name = s(b.label, 255) || "Client";
    if (!(requestId > 0) || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !(hour >= 0 && hour < 24) || phone.replace(/\D/g, "").length < 10) {
      return res.status(400).json({ error: "request_id, confirmed date/hour and a client phone are required" });
    }
    const dbi = await getDb();
    if (!dbi) return res.status(503).json({ error: "Database not available" });
    const marker = `[Daily Hub visit request #${requestId}]`;
    const [existing] = await dbi.select({ id: appointments.id }).from(appointments).where(like(appointments.notes, `%${marker}%`)).limit(1);
    if (existing) return res.json({ ok: true, appointmentId: existing.id, already: true });

    let customerId: number | null = null;
    const crmId = Number(b.crm_id);
    if (b.crm_type === "customer" && crmId > 0) customerId = crmId;
    if (b.crm_type === "lead" && crmId > 0) {
      const [cap] = await dbi.select({ customerId: leadCaptures.customerId }).from(leadCaptures).where(eq(leadCaptures.id, crmId)).limit(1);
      customerId = cap?.customerId ?? null;
    }
    const service = b.kind === "service";
    const jhon = await getTeamMemberByEmail(JHON).catch(() => null);
    const sales = await getTeamMemberByEmail(SALES).catch(() => null);
    const email = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s(b.email, 320)) ? s(b.email, 320) : null;
    const reviewer = s(b.reviewer, 40) || (service ? "Ana" : "Jhon"), caller = s(b.caller, 60) || "the caller";
    const system = [s(b.system, 200), s(b.system_age, 100)].filter(Boolean).join(", ");

    const attendees = [
      { email: SALES, name: "Mechanical Enterprise", role: "team_member" as const, teamMemberId: sales?.id ?? null },
      ...(service ? [] : [{ email: JHON, name: jhon?.name ?? "Jhon", role: "team_member" as const, teamMemberId: jhon?.id ?? null }]),
    ];
    try {
      const { appRouter } = await import("../routers");
      const { createCallerFactory } = await import("../_core/trpc");
      const caller$ = createCallerFactory(appRouter)({
        req: {} as any, res: {} as any,
        user: { id: 0, openId: "daily-hub", name: `${caller} (Daily Hub)`, email: SALES, role: "admin", teamRole: "admin" } as any,
      });
      const out = await caller$.appointments.create({
        fullName: name, phone, email,
        propertyAddress: s(b.address, 1000) || null,
        propertyType: "residential",
        appointmentType: service ? "service_call" : "estimate",
        jobType: service ? "service_call" : "estimate",
        priority: "normal",
        source: "phone",
        scheduledAt: nyWallClockToDate(date, hour).toISOString(),
        durationMinutes: 60,
        assignedToId: service ? null : jhon?.id ?? null,
        customerId,
        issueDescription: s(b.scope, 2000) || null,
        notes: `${marker} Booked by ${caller} in the Daily Hub; time confirmed by ${reviewer}.${system ? ` System: ${system}.` : ""}${b.zip ? ` ZIP ${s(b.zip, 5)}${b.miles != null ? ` (${b.miles} mi)` : ""}.` : ""}`,
        sendConfirmation: true,
        attendees,
        includeCustomer: !!email,
        sendInvites: true,
      });
      return res.json({ ok: true, appointmentId: out.id, smsSent: out.smsSent, invitesSent: out.invitesSent });
    } catch (e) {
      console.error("[teamHub] book-visit failed", e);
      return res.status(500).json({ error: e instanceof Error ? e.message : "booking failed" });
    }
  });
}
