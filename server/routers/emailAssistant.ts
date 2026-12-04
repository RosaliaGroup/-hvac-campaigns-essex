/** AI Email Assistant — read the work it prepared, close tasks, run it now. */
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { adminProcedure, protectedProcedure, router } from "../_core/trpc";
import {
  getAssistantSettings,
  gmailThreadLink,
  listAssistantItems,
  listAssistantTasks,
  reassignAssistantTask,
  runEmailAssistant,
  setAssistantSettings,
  setAssistantTaskStatus,
} from "../services/emailAssistant";
import { startJob } from "../services/asyncLaneJob";
import { cleanInboxBacklog, hasInboxAccess } from "../services/emailAssistantInbox";
import { hasDriveAccess } from "../services/emailAssistantDrive";

const teamId = (openId: unknown) =>
  typeof openId === "string" && openId.startsWith("team:") ? Number(openId.slice(5)) || null : null;

export const emailAssistantRouter = router({
  settings: protectedProcedure.query(async () => ({
    ...(await getAssistantSettings()),
    canFileDrive: await hasDriveAccess().catch(() => false),
    canCleanInbox: await hasInboxAccess().catch(() => false),
  })),
  /** Archive the Promotions / Social / Forums backlog (background job). */
  cleanInbox: adminProcedure.mutation(async () => {
    if (!(await hasInboxAccess())) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Reconnect Google in Integrations to let the assistant organize the inbox." });
    return startJob({ kind: "email-assistant-clean", key: "email-assistant-clean", fn: () => cleanInboxBacklog() });
  }),
  updateSettings: adminProcedure
    .input(z.object({ enabled: z.boolean().optional(), autoCreateBids: z.boolean().optional() }))
    .mutation(({ input }) => setAssistantSettings(input)),
  tasks: protectedProcedure
    .input(z.object({ status: z.enum(["open", "done", "cancelled", "all"]).default("open"), mineOnly: z.boolean().default(false) }))
    .query(async ({ input, ctx }) => {
      const rows = await listAssistantTasks({ status: input.status, mine: input.mineOnly ? teamId(ctx.user?.openId) : null });
      return rows.map(r => ({ ...r, gmailLink: r.threadId ? gmailThreadLink(String(r.threadId)) : null }));
    }),
  items: protectedProcedure
    .input(z.object({ limit: z.number().int().min(1).max(200).default(50) }))
    .query(async ({ input }) => {
      const rows = await listAssistantItems(input.limit);
      return rows.map(r => ({ ...r, gmailLink: r.threadId ? gmailThreadLink(String(r.threadId)) : null }));
    }),
  setTaskStatus: protectedProcedure
    .input(z.object({ id: z.number().int().positive(), status: z.enum(["open", "done", "cancelled"]) }))
    .mutation(({ input }) => setAssistantTaskStatus(input.id, input.status)),
  reassignTask: protectedProcedure
    .input(z.object({ id: z.number().int().positive(), teamMemberId: z.number().int().positive() }))
    .mutation(({ input }) => reassignAssistantTask(input.id, input.teamMemberId)),
  /** Runs in the background; the page polls tasks/items. */
  runNow: adminProcedure.mutation(() => {
    const job = startJob({ kind: "email-assistant", key: "email-assistant", fn: () => runEmailAssistant({ force: true }) });
    if (!job.jobId) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Could not start" });
    return job;
  }),
});
