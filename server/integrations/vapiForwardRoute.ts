/**
 * Owner decision (Nov 29, 2026): "send calls to me for now".
 * The public call lines' Vapi phone-number Server URL points here with no
 * assistant assigned. Vapi asks for an assistant ("assistant-request"); we answer
 * with a destination so the call rings the owner's cell directly (no AI).
 * If this route fails for any reason, Vapi uses the number's Fallback
 * Destination, which is the same cell, so calls still ring through.
 * Each forwarded call also emails sales@ so missed calls can be called back.
 */
import type { Express, Request, Response } from "express";
import { sendEmail } from "../services/emailService";

const OWNER_CELL = process.env.CALL_FORWARD_NUMBER || "+18624239396";
const INBOX = "sales@mechanicalenterprise.com";

export function forwardResponse(number = OWNER_CELL) {
  return { destination: { type: "number", number, message: "" } };
}

export function registerVapiForwardRoute(app: Express): void {
  app.post("/api/vapi/forward-owner", async (req: Request, res: Response) => {
    const secret = process.env.VAPI_WEBHOOK_SECRET;
    const header = req.get("authorization") || req.get("x-vapi-secret") || "";
    const provided = header.replace(/^Bearer\s+/i, "").trim();
    // Wrong or missing secret: refuse. Vapi then falls back to the same cell.
    if (!secret || provided !== secret) return res.status(401).json({ error: "Unauthorized" });

    const msg = req.body?.message ?? {};
    if (msg.type !== "assistant-request") return res.status(200).json({ ok: true });

    const from: string = msg.call?.customer?.number || msg.customer?.number || "unknown";
    const to: string = msg.phoneNumber?.number || msg.call?.phoneNumber?.number || "";
    console.log(`[VapiForward] ${from} → ${to} forwarded to owner cell`);
    res.status(200).json(forwardResponse());

    const when = new Date().toLocaleString("en-US", { timeZone: "America/New_York" });
    void sendEmail({
      to: INBOX,
      subject: `📞 Incoming call — ${from} (forwarded to Ana)`,
      html: `<p>Incoming call from <b>${from}</b> to ${to || "the main line"} at ${when} ET was forwarded to Ana's cell.</p><p>If it was missed, call them back.</p>`,
    }).catch((e) => console.error("[VapiForward] email failed", e));
  });
}
