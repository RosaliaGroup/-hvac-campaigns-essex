/**
 * Owner-approved CRM invites for new callers without an admin browser session
 * (Ana, Dec 9 2026: callers lost a day waiting for invites that needed an admin sign-in).
 *
 * POST /api/team-hub/invite   header x-hub-secret: TEAM_HUB_SECRET
 * body: { firstName, lastName, email, mobilePhone }
 *
 * Narrow on purpose:
 *  - always role "sales" (never admin/member/viewer);
 *  - a new email → invited member + the normal invite email; returns the invite link;
 *  - an existing *invited* sales member → fresh 7-day set-password link (same as Resend invite);
 *  - an existing active member → no link (they already have a password; use "Forgot password");
 *  - suspended members and non-sales roles are never touched;
 *  - every invite notifies the owner with the link.
 * The person always chooses their own password; nobody else ever sees or sets it.
 */
import type { Express, Request, Response } from "express";
import { randomBytes, timingSafeEqual } from "node:crypto";
import * as db from "../db";
import { formatUsPhone } from "@shared/validation";
import { notifyOwner } from "../_core/notification";
import { sendTeamInviteEmail } from "./emailService";

const ORIGIN = "https://mechanicalenterprise.com";
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

function secretOk(req: Request): boolean {
  const want = process.env.TEAM_HUB_SECRET?.trim();
  const got = String(req.headers["x-hub-secret"] ?? "");
  if (!want || want.length < 24 || got.length !== want.length) return false;
  return timingSafeEqual(Buffer.from(got), Buffer.from(want));
}

const token = () => randomBytes(32).toString("hex");
const clean = (v: unknown, max: number) => String(v ?? "").trim().slice(0, max);

export function validateInviteInput(body: any):
  | { ok: { firstName: string; lastName: string; email: string; mobilePhone: string } }
  | { error: string } {
  const firstName = clean(body?.firstName, 120);
  const lastName = clean(body?.lastName, 120);
  const email = clean(body?.email, 320).toLowerCase();
  const rawPhone = clean(body?.mobilePhone, 40);
  if (!firstName || !lastName) return { error: "First and last name are required." };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { error: "A valid email is required." };
  if (!rawPhone) return { error: "Mobile phone is required." };
  const mobilePhone = formatUsPhone(rawPhone);
  if (!mobilePhone) return { error: "Mobile phone is not a valid US number." };
  return { ok: { firstName, lastName, email, mobilePhone } };
}

export function registerTeamHubInviteRoute(app: Express) {
  app.post("/api/team-hub/invite", async (req: Request, res: Response) => {
    if (!secretOk(req)) return res.status(401).json({ error: "unauthorized" });
    const v = validateInviteInput(req.body);
    if ("error" in v) return res.status(400).json({ error: v.error });
    const { firstName, lastName, email, mobilePhone } = v.ok;
    const name = `${firstName} ${lastName}`.trim();

    try {
      const existing = await db.getTeamMemberByEmail(email);
      if (existing) {
        if (existing.role !== "sales") return res.status(409).json({ error: "This email belongs to a non-sales account; change it in Team settings.", status: existing.status, role: existing.role });
        if (existing.status === "suspended") return res.status(409).json({ error: "This login is suspended; only the owner can restore it.", status: "suspended" });
        if (existing.status === "active") return res.json({ ok: true, status: "active", note: "Already has a working login. If they forgot the password, use Forgot password on the sign-in page." });
        const t = token();
        await db.setTeamMemberResetToken(existing.id, t, new Date(Date.now() + WEEK_MS));
        const url = `${ORIGIN}/reset-password?token=${t}`;
        await notifyOwner({ title: `Resent Invite (hub): ${existing.name} (${existing.email})`, content: `New set-password link for ${existing.name} (${existing.email}):\n${url}\n\nExpires in 7 days.` }).catch(() => {});
        return res.json({ ok: true, status: "invited", resent: true, url, name: existing.name });
      }

      const t = token();
      await db.createTeamMember({
        email, name, role: "sales", inviteToken: t, inviteExpiresAt: new Date(Date.now() + WEEK_MS),
        invitedBy: "Team Hub (owner-approved)", firstName, lastName, mobilePhone,
      } as any);
      const url = `${ORIGIN}/accept-invite?token=${t}`;
      const emailed = await sendTeamInviteEmail(email, name, url, "Mechanical Enterprise").catch(() => false);
      await notifyOwner({ title: `Team Invite Sent (hub): ${name} (${email})`, content: `Sales login invite for ${name} (${email}).${emailed ? " Invite email sent." : " Email delivery failed — send the link manually:"}\n\n${url}\n\nExpires in 7 days.` }).catch(() => {});
      return res.json({ ok: true, status: "invited", created: true, emailed: !!emailed, url, name });
    } catch (e) {
      console.error("[team-hub invite]", e);
      return res.status(500).json({ error: "Invite failed." });
    }
  });

  // Fix a Sales member's name only (Dec 9: Christine's login was created with a wrong surname).
  // Never touches email, role, password, status or links.
  app.post("/api/team-hub/member-name", async (req: Request, res: Response) => {
    if (!secretOk(req)) return res.status(401).json({ error: "unauthorized" });
    const email = clean(req.body?.email, 320).toLowerCase();
    const firstName = clean(req.body?.firstName, 120);
    const lastName = clean(req.body?.lastName, 120);
    if (!email || !firstName || !lastName) return res.status(400).json({ error: "email, firstName and lastName are required." });
    try {
      const m = await db.getTeamMemberByEmail(email);
      if (!m) return res.status(404).json({ error: "No login with that email." });
      if (m.role !== "sales") return res.status(409).json({ error: "Only Sales logins can be renamed here." });
      const name = `${firstName} ${lastName}`;
      await db.updateTeamMember(m.id, { name, firstName, lastName } as any);
      await notifyOwner({ title: `Team member renamed (hub): ${m.name} → ${name}`, content: `${m.email}: name changed from "${m.name}" to "${name}". Nothing else changed.` }).catch(() => {});
      return res.json({ ok: true, from: m.name, to: name, status: m.status });
    } catch (e) {
      console.error("[team-hub member-name]", e);
      return res.status(500).json({ error: "Rename failed." });
    }
  });
}
