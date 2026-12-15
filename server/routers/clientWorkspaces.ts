/**
 * Team side of client workspaces (server/services/clientWorkspace.ts): set up a
 * client account (e.g. Viza Property Management), its properties, site
 * contacts, access and documents, and preview exactly what the client will see.
 * Nothing here emails or texts anyone; inviting the client to the portal and
 * turning the account on for them are separate, deliberate steps.
 */
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { protectedProcedure, adminProcedure, router } from "../_core/trpc";
import { getDb } from "../db";
import * as ws from "../services/clientWorkspace";

async function db() {
  const d = await getDb();
  if (!d) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
  return d;
}
async function account(id: number) {
  const a = await ws.getAccount(await db(), id);
  if (!a) throw new TRPCError({ code: "NOT_FOUND", message: "Client account not found." });
  return a;
}
async function propertyOf(accountId: number, propertyId: number) {
  const p = (await ws.listProperties(await db(), accountId)).find((x) => x.id === propertyId);
  if (!p) throw new TRPCError({ code: "NOT_FOUND", message: "Property not found." });
  return p;
}
const id = z.number().int().positive();
const nullStr = (n: number) => z.string().max(n).nullable().optional();

export const clientWorkspacesRouter = router({
  list: protectedProcedure.query(async () => {
    const d = await db();
    const accts = await ws.listAccounts(d);
    return Promise.all(accts.map(async (a) => ({ ...a, properties: await ws.listProperties(d, a.id) })));
  }),
  saveAccount: adminProcedure
    .input(z.object({ id: id.optional(), name: z.string().trim().min(1).max(255), domains: z.array(z.string().max(120)).max(10), customerIds: z.array(id).max(50) }))
    .mutation(async ({ input }) => {
      const d = await db();
      const existing = input.id ? await account(input.id) : null;
      const newId = await ws.upsertAccount(d, { ...input, clientVisible: existing?.clientVisible ?? false });
      return { id: newId };
    }),
  /** Turn the account on or off for the client. Sends nothing; the client still needs a portal invite. */
  setClientVisible: adminProcedure.input(z.object({ accountId: id, visible: z.boolean() })).mutation(async ({ input }) => {
    await account(input.accountId);
    await ws.setClientVisible(await db(), input.accountId, input.visible);
    return { ok: true };
  }),
  saveProperty: protectedProcedure
    .input(z.object({ id: id.optional(), accountId: id, name: z.string().trim().min(1).max(255), address: nullStr(500), accessInstructions: nullStr(5000), notes: nullStr(5000), matchTerms: z.array(z.string().max(80)).max(20) }))
    .mutation(async ({ input }) => {
      await account(input.accountId);
      if (input.id) await propertyOf(input.accountId, input.id);
      return { id: await ws.upsertProperty(await db(), input) };
    }),
  saveContact: protectedProcedure
    .input(z.object({ accountId: id, propertyId: id, id: id.optional(), name: z.string().trim().min(1).max(255), company: nullStr(255), role: nullStr(255), phone: nullStr(50), email: nullStr(320), notes: nullStr(2000) }))
    .mutation(async ({ input }) => {
      await propertyOf(input.accountId, input.propertyId);
      await ws.upsertContact(await db(), input);
      return { ok: true };
    }),
  deleteContact: protectedProcedure.input(z.object({ accountId: id, propertyId: id, id })).mutation(async ({ input }) => {
    await propertyOf(input.accountId, input.propertyId);
    await ws.deleteContact(await db(), input.propertyId, input.id);
    return { ok: true };
  }),
  uploadDocument: protectedProcedure
    .input(z.object({
      accountId: id, propertyId: id, title: z.string().trim().min(1).max(255),
      category: z.string().trim().min(1).max(40).default("other"),
      fileName: z.string().min(1).max(255), mimeType: z.string().max(127).optional(), dataBase64: z.string().min(1),
    }))
    .mutation(async ({ input }) => {
      await propertyOf(input.accountId, input.propertyId);
      try {
        await ws.addDocument(await db(), { ...input, uploadedBy: "staff" });
      } catch (e) {
        throw new TRPCError({ code: "BAD_REQUEST", message: e instanceof Error ? e.message : "Upload failed." });
      }
      return { ok: true };
    }),
  deleteDocument: protectedProcedure.input(z.object({ accountId: id, propertyId: id, id })).mutation(async ({ input }) => {
    await propertyOf(input.accountId, input.propertyId);
    await ws.deleteDocument(await db(), input.propertyId, input.id);
    return { ok: true };
  }),
  saveItem: protectedProcedure
    .input(z.object({ accountId: id, propertyId: id, id: id.optional(), title: z.string().trim().min(1).max(255), description: nullStr(5000), ballInCourt: nullStr(255), status: z.enum(["open", "waiting", "urgent", "done"]), matchTerms: z.array(z.string().max(80)).max(20) }))
    .mutation(async ({ input }) => {
      await propertyOf(input.accountId, input.propertyId);
      return { id: await ws.saveItem(await db(), input) };
    }),
  deleteItem: protectedProcedure.input(z.object({ accountId: id, propertyId: id, id })).mutation(async ({ input }) => {
    await propertyOf(input.accountId, input.propertyId);
    await ws.deleteItem(await db(), input.propertyId, input.id);
    return { ok: true };
  }),
  saveVisit: protectedProcedure
    .input(z.object({ accountId: id, propertyId: id, id: id.optional(), visitDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), title: z.string().trim().min(1).max(255), notes: nullStr(10000), people: nullStr(500) }))
    .mutation(async ({ input }) => {
      await propertyOf(input.accountId, input.propertyId);
      return { id: await ws.saveVisit(await db(), input) };
    }),
  deleteVisit: protectedProcedure.input(z.object({ accountId: id, propertyId: id, id })).mutation(async ({ input }) => {
    await propertyOf(input.accountId, input.propertyId);
    await ws.deleteVisit(await db(), input.propertyId, input.id);
    return { ok: true };
  }),
  uploadPhoto: protectedProcedure
    .input(z.object({ accountId: id, propertyId: id, visitId: id.nullable().optional(), itemId: id.nullable().optional(), caption: nullStr(500), fileName: z.string().min(1).max(255), mimeType: z.string().max(127).optional(), dataBase64: z.string().min(1) }))
    .mutation(async ({ input }) => {
      await propertyOf(input.accountId, input.propertyId);
      try {
        await ws.addPhoto(await db(), input);
      } catch (e) {
        throw new TRPCError({ code: "BAD_REQUEST", message: e instanceof Error ? e.message : "Upload failed." });
      }
      return { ok: true };
    }),
  deletePhoto: protectedProcedure.input(z.object({ accountId: id, propertyId: id, id })).mutation(async ({ input }) => {
    await propertyOf(input.accountId, input.propertyId);
    await ws.deletePhoto(await db(), input.propertyId, input.id);
    return { ok: true };
  }),
  photoUrl: protectedProcedure.input(z.object({ accountId: id, propertyId: id, id })).mutation(async ({ input }) => {
    await propertyOf(input.accountId, input.propertyId);
    const url = await ws.photoUrl(await db(), input.propertyId, input.id);
    if (!url) throw new TRPCError({ code: "NOT_FOUND", message: "Photo not found." });
    return { url };
  }),
  savePunch: protectedProcedure
    .input(z.object({ accountId: id, propertyId: id, id: id.optional(), title: z.string().trim().min(1).max(255), location: nullStr(255), status: z.enum(["open", "done"]), notes: nullStr(2000) }))
    .mutation(async ({ input }) => {
      await propertyOf(input.accountId, input.propertyId);
      await ws.savePunch(await db(), input);
      return { ok: true };
    }),
  deletePunch: protectedProcedure.input(z.object({ accountId: id, propertyId: id, id })).mutation(async ({ input }) => {
    await propertyOf(input.accountId, input.propertyId);
    await ws.deletePunch(await db(), input.propertyId, input.id);
    return { ok: true };
  }),
  /** Exactly what the client sees for a property (team preview). */
  property: protectedProcedure.input(z.object({ accountId: id, propertyId: id })).query(async ({ input }) => {
    const d = await ws.propertyDetail(await db(), await account(input.accountId), input.propertyId);
    if (!d) throw new TRPCError({ code: "NOT_FOUND", message: "Property not found." });
    return d;
  }),
  documentUrl: protectedProcedure
    .input(z.object({ accountId: id, propertyId: id, docId: id, source: z.enum(["workspace", "crm"]) }))
    .mutation(async ({ input }) => {
      const a = await account(input.accountId);
      await propertyOf(a.id, input.propertyId);
      const url = await ws.documentUrl(await db(), input.propertyId, input.docId, input.source, a.customerIds);
      if (!url) throw new TRPCError({ code: "NOT_FOUND", message: "This document is not available." });
      return { url };
    }),
  estimatePdf: protectedProcedure.input(z.object({ accountId: id, propertyId: id, estimateId: id })).mutation(async ({ input }) => {
    const r = await ws.estimatePdf(await db(), await account(input.accountId), input.propertyId, input.estimateId).catch(() => null);
    if (!r) throw new TRPCError({ code: "NOT_FOUND", message: "The PDF isn't available from QuickBooks right now." });
    return r;
  }),
  /** The project manager who reviews this client's projects before the client sees them (admin sets). */
  setProjectManager: adminProcedure.input(z.object({ accountId: id, userId: id.nullable() })).mutation(async ({ input }) => {
    await account(input.accountId);
    await ws.setProjectManager(await db(), input.accountId, input.userId);
    return { ok: true };
  }),
  /** Approve a record for the client (or take it back), with the project manager's note. Admin or the account's PM. */
  review: protectedProcedure
    .input(z.object({ accountId: id, propertyId: id, kind: z.enum(["item", "visit", "punch"]), id, approve: z.boolean(), note: z.string().max(4000).nullable().optional() }))
    .mutation(async ({ input, ctx }) => {
      const a = await account(input.accountId);
      await propertyOf(a.id, input.propertyId);
      const u = ctx.user as { id?: number; role?: string; teamRole?: string; name?: string | null; email?: string | null } | null;
      // Team-member sessions carry id = -(team member id) (server/_core/sdk.ts).
      const memberId = Number(u?.id) < 0 ? -Number(u?.id) : null;
      if (u?.role !== "admin" && u?.teamRole !== "admin" && (memberId == null || memberId !== a.projectManagerId)) {
        throw new TRPCError({ code: "FORBIDDEN", message: "Only the project manager or an admin can approve records for the client." });
      }
      await ws.reviewRecord(await db(), { kind: input.kind, propertyId: input.propertyId, id: input.id, approve: input.approve, note: input.note, by: String(u?.name || u?.email || "team").slice(0, 120) });
      return { ok: true };
    }),
  /** Email someone on the project from inside it, as the signed-in team member (or sales@). */
  sendEmail: protectedProcedure
    .input(z.object({ accountId: id, propertyId: id, to: z.string().trim().email().max(320), name: nullStr(255), subject: z.string().trim().min(1).max(200), body: z.string().trim().min(1).max(20000) }))
    .mutation(async ({ input, ctx }) => {
      const a = await account(input.accountId);
      await propertyOf(a.id, input.propertyId);
      try {
        return await ws.sendProjectEmail(await db(), a, { ...input, senderEmail: (ctx.user as { email?: string | null } | null)?.email ?? null });
      } catch (e) {
        throw new TRPCError({ code: "BAD_REQUEST", message: e instanceof Error ? e.message : "The email didn't send." });
      }
    }),
  search: protectedProcedure
    .input(z.object({ accountId: id, q: z.string().trim().min(2).max(500), propertyId: id.nullable().optional() }))
    .mutation(async ({ input }) => ws.searchWorkspace(await db(), await account(input.accountId), input.q, input.propertyId ?? null)),
});
