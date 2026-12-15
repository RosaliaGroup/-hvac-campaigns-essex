import { TRPCError } from "@trpc/server";
import { stopCadenceOnReply } from "../services/growth/cadenceEngine";
import { contactProfile } from "../services/contactProfile/store";
import { saveVerifiedProspect } from "../services/saveVerifiedProspect";
import { createSelectedContact, listGmailContactCandidates } from "../services/crmContactIntake";
import { and, desc, eq, inArray, isNotNull, like, or, sql } from "drizzle-orm";
import { composeGmail } from "../services/gmailCompose";
import { sendGmailReply } from "../services/gmailReply";
import { sendAndRecordSms } from "../services/smsOutbound";
import {
  crmExternalContacts,
  crmCommunications,
  customers,
  leads,
  leadCaptures,
} from "../../drizzle/schema";
import { gmailCrmStatus, syncGmailPage, syncGmailBatch } from "../services/gmailCrm";
import { startJob, getJob } from "../services/asyncLaneJob";
import { crmOutreachSuppressions, isOutreachSuppressed, KNOWN_OUTREACH_SUPPRESSIONS, seedKnownOutreachSuppressions } from "../services/outreachSuppression";
import { cancelOpen30DayTasks } from "../services/crm30DayTasks";
import { followupDatabase, followupTasks } from "../services/crmFollowupTasks";
import { z } from "zod";
import { protectedProcedure, router } from "../_core/trpc";
import { getDb } from "../db";
import { isSalesUser } from "@shared/salesAccess";
import { assignedIdsForEmail } from "./teamHub";
import { salesScopeFor } from "../services/salesScope";
import {
  getContactTimeline,
  logCommunication,
  upsertExternalContact,
} from "../services/crmCommunications";

const dbOrThrow = async () => {
  const db = await getDb();
  if (!db) throw new Error("Database unavailable");
  return db;
};

const profileInput = z
  .object({
    contactId: z.number().int().positive().optional(),
    customerId: z.number().int().positive().optional(),
  })
  .refine(
    v => Boolean(v.contactId) !== Boolean(v.customerId),
    "Select one contact"
  );
export const crmCommunicationsRouter = router({
  profile: protectedProcedure
    .input(profileInput)
    .query(({ input }) => contactProfile(input)),
  enrichProfile: protectedProcedure.input(profileInput).mutation(({ input }) =>
    startJob({
      kind: "crm-profile",
      key: `crm-profile:${input.contactId ? "contact:" + input.contactId : "customer:" + input.customerId}`,
      fn: () => contactProfile(input, true),
    })
  ),
  profileJob: protectedProcedure
    .input(z.object({ jobId: z.string() }))
    .query(({ input }) => {
      const job = getJob(input.jobId);
      return job?.kind === "crm-profile" ? job : null;
    }),
  saveVerifiedProspect: protectedProcedure
    .input(
      z.object({
        name: z.string().min(1).max(255),
        title: z.string().min(1).max(255),
        company: z.string().min(1).max(255),
        email: z.string().email().max(320),
        verificationUrl: z.string().url().max(2000),
        phone: z.string().max(50).optional(),
        propertyName: z.string().max(255).optional(),
      })
    )
    .mutation(({ input }) => saveVerifiedProspect(input)),

  contactCard: protectedProcedure
    .input(z.object({ id: z.number().int() }))
    .query(async ({ input }) => {
      const db = await dbOrThrow();
      const [contact] = await db
        .select()
        .from(crmExternalContacts)
        .where(eq(crmExternalContacts.id, input.id))
        .limit(1);
      if (!contact) throw new Error("Contact not found");
      const [customer] = await db
        .select()
        .from(customers)
        .where(
          or(
            contact.customerId
              ? eq(customers.id, contact.customerId)
              : undefined,
            contact.email ? eq(customers.email, contact.email) : undefined,
            contact.phone ? eq(customers.phone, contact.phone) : undefined
          ) ?? sql`false`
        )
        .limit(1);
      const [lead] = await db
        .select()
        .from(leads)
        .where(
          or(
            contact.leadId ? eq(leads.id, contact.leadId) : undefined,
            contact.email
              ? and(
                  eq(leads.contactType, "email"),
                  eq(leads.contact, contact.email)
                )
              : undefined,
            contact.phone
              ? and(
                  eq(leads.contactType, "phone"),
                  eq(leads.contact, contact.phone)
                )
              : undefined
          ) ?? sql`false`
        )
        .limit(1);
      const [capture] = await db
        .select()
        .from(leadCaptures)
        .where(
          or(
            contact.leadCaptureId
              ? eq(leadCaptures.id, contact.leadCaptureId)
              : undefined,
            contact.email ? eq(leadCaptures.email, contact.email) : undefined
          ) ?? sql`false`
        )
        .limit(1);
      return {
        ...contact,
        name:
          customer?.displayName ?? lead?.name ?? capture?.name ?? contact.name,
        phone:
          contact.phone ??
          customer?.phone ??
          (lead?.contactType === "phone" ? lead.contact : null) ??
          capture?.phone,
        company: contact.company ?? customer?.companyName,
        customerId: contact.customerId ?? customer?.id,
        leadId: contact.leadId ?? lead?.id,
      };
    }),
  saveContactCard: protectedProcedure
    .input(
      z.object({
        id: z.number().int(),
        name: z.string().trim().min(1).max(255),
        phone: z
          .string()
          .trim()
          .min(7)
          .max(50)
          .refine(
            value =>
              /^[+\d\s().-]+$/.test(value) &&
              value.replace(/\D/g, "").length >= 10,
            "Enter a valid phone number with area code."
          )
          .optional(),
        email: z.string().trim().email("Enter a valid email address.").max(320).optional(),
        company: z.string().trim().max(255).optional(),
      })
    )
    .mutation(async ({ input }) => {
      const db = await dbOrThrow();
      const [current] = await db
        .select({ email: crmExternalContacts.email })
        .from(crmExternalContacts)
        .where(eq(crmExternalContacts.id, input.id))
        .limit(1);
      if (!current) throw new TRPCError({ code: "NOT_FOUND", message: "Contact not found" });
      // An email can be added to a contact that has none. Changing an existing
      // address would detach its Gmail history, so that stays with the office.
      if (input.email && current.email && current.email.toLowerCase() !== input.email.toLowerCase()) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "This contact already has an email. Ask the office to change it." });
      }
      await db
        .update(crmExternalContacts)
        .set({
          name: input.name,
          ...(input.phone
            ? { phone: input.phone.replace(/[^0-9+]/g, "") }
            : {}),
          ...(input.email && !current.email ? { email: input.email.toLowerCase() } : {}),
          ...(input.company !== undefined ? { company: input.company || null } : {}),
        })
        .where(eq(crmExternalContacts.id, input.id));
      return { saved: true };
    }),
  openCustomerContact: protectedProcedure
    .input(z.object({ customerId: z.number().int().positive() }))
    .mutation(async ({ input }) => {
      const db = await dbOrThrow();
      const [customer] = await db
        .select()
        .from(customers)
        .where(eq(customers.id, input.customerId))
        .limit(1);
      if (!customer) throw new Error("Contact not found");
      const [linked] = await db
        .select()
        .from(crmExternalContacts)
        .where(eq(crmExternalContacts.customerId, customer.id))
        .limit(1);
      if (linked) return linked;
      return upsertExternalContact(db, {
        customerId: customer.id,
        name: customer.displayName,
        email: customer.email,
        phone: customer.phone,
        company: customer.companyName,
        source: "crm",
      });
    }),
  leadOptions: protectedProcedure
    .input(z.object({ search: z.string().max(255).optional() }))
    .query(async ({ input, ctx }) => {
      const db = await dbOrThrow();
      const term = `%${input.search ?? ""}%`;
      const [manual, captures] = await Promise.all([
        db
          .select()
          .from(leads)
          .where(or(like(leads.name, term), like(leads.contact, term)))
          .orderBy(desc(leads.updatedAt))
          .limit(100),
        db
          .select()
          .from(leadCaptures)
          .where(
            or(
              like(leadCaptures.name, term),
              like(leadCaptures.firstName, term),
              like(leadCaptures.lastName, term),
              like(leadCaptures.email, term),
              like(leadCaptures.phone, term)
            )
          )
          .orderBy(desc(leadCaptures.createdAt))
          .limit(100),
      ]);
      // Setters pick only from the leads assigned to them.
      const scope = await salesScopeFor(ctx.user);
      if (scope) {
        manual.length = 0;
        captures.splice(0, captures.length, ...captures.filter(c => scope.leads.has(c.id)));
      }
      return [
        ...manual.map(l => ({
          id: l.id,
          kind: "lead" as const,
          name: l.name,
          email: l.contactType === "email" ? l.contact : null,
          phone: l.contactType === "phone" ? l.contact : null,
        })),
        ...captures.map(l => ({
          id: l.id,
          kind: "capture" as const,
          name:
            l.name ||
            [l.firstName, l.lastName].filter(Boolean).join(" ") ||
            l.email ||
            l.phone ||
            "Lead",
          email: l.email,
          phone: l.phone,
        })),
      ];
    }),
  openLeadContact: protectedProcedure
    .input(
      z.object({
        id: z.number().int().positive(),
        kind: z.enum(["lead", "capture"]),
      })
    )
    .mutation(async ({ input }) => {
      const db = await dbOrThrow();
      const [linked] = await db
        .select()
        .from(crmExternalContacts)
        .where(
          input.kind === "lead"
            ? eq(crmExternalContacts.leadId, input.id)
            : eq(crmExternalContacts.leadCaptureId, input.id)
        )
        .limit(1);
      if (linked) return linked;
      if (input.kind === "lead") {
        const [lead] = await db
          .select()
          .from(leads)
          .where(eq(leads.id, input.id))
          .limit(1);
        if (!lead) throw new Error("Lead not found");
        return upsertExternalContact(db, {
          name: lead.name,
          email: lead.contactType === "email" ? lead.contact : null,
          phone: lead.contactType === "phone" ? lead.contact : null,
          leadId: lead.id,
          source: "crm",
        });
      }
      const [lead] = await db
        .select()
        .from(leadCaptures)
        .where(eq(leadCaptures.id, input.id))
        .limit(1);
      if (!lead) throw new Error("Lead not found");
      return upsertExternalContact(db, {
        name:
          lead.name ||
          [lead.firstName, lead.lastName].filter(Boolean).join(" ") ||
          lead.email ||
          lead.phone ||
          "Lead",
        email: lead.email,
        phone: lead.phone,
        leadCaptureId: lead.id,
        source: "crm",
      });
    }),
  composeEmail: protectedProcedure
    .input(
      z.object({
        externalContactId: z.number().int().positive(),
        subject: z
          .string()
          .trim()
          .min(1)
          .max(500)
          .refine(v => !/[\r\n]/.test(v), "Invalid subject"),
        body: z.string().trim().min(1).max(20000),
        action: z.enum(["draft", "send"]),
        requestId: z.string().uuid(),
        /** Optional files (base64), up to 5 and 20 MB total. */
        attachments: z.array(z.object({ fileName: z.string().min(1).max(200), mimeType: z.string().max(127).nullish(), dataBase64: z.string().min(1).max(28_000_000) })).max(5).optional(),
        /** Append the sales@ Gmail signature. */
        withMailboxSignature: z.boolean().optional(),
      })
    )
    .mutation(({ input, ctx }) =>
      startJob({
        kind: "crm-compose",
        key: `crm-compose:${input.requestId}`,
        fn: () => composeGmail({ ...input, senderEmail: ctx.user?.email }),
      })
    ),
  replyEmail: protectedProcedure
    .input(
      z.object({
        externalContactId: z.number().int(),
        messageId: z.number().int(),
        body: z.string().trim().min(1).max(20000),
        requestId: z.string().uuid(),
      })
    )
    .mutation(({ input, ctx }) =>
      startJob({
        kind: "crm-reply",
        key: `crm-reply:${input.requestId}`,
        fn: () => sendGmailReply({ ...input, senderEmail: ctx.user?.email }),
      })
    ),
  sendText: protectedProcedure
    .input(
      z.object({
        externalContactId: z.number().int(),
        body: z.string().trim().min(1).max(1600),
        requestId: z.string().uuid(),
      })
    )
    .mutation(({ input, ctx }) =>
      startJob({
        kind: "crm-text",
        key: `crm-text:${input.requestId}`,
        fn: async () => {
          const db = await dbOrThrow();
          const [contact] = await db
            .select()
            .from(crmExternalContacts)
            .where(eq(crmExternalContacts.id, input.externalContactId))
            .limit(1);
          if (!contact?.phone)
            throw new Error(
              "Save the contact phone number before sending a text."
            );
          const result = await sendAndRecordSms(db, {
            phone: contact.phone,
            message: input.body,
            source: "inbox_reply",
            customerId: contact.customerId,
            leadId: contact.leadId,
            sentByName: (ctx.user as { name?: string | null } | null)?.name ?? null,
          });
          if (!result.success)
            throw new Error(result.error ?? "Text message could not be sent.");
          // A person on the team is handling this lead now: stop the automatic follow-up.
          await stopCadenceOnReply(db as never, contact.phone).catch(() => 0);
          // Associate the carrier's mirrored row with the card the operator used,
          // including when an older phone-only contact exists for the same number.
          if (result.messageId) {
            try {
              await db
                .update(crmCommunications)
                .set({ externalContactId: contact.id })
                .where(
                  and(
                    eq(crmCommunications.provider, "telnyx"),
                    eq(crmCommunications.providerMessageId, result.messageId)
                  )
                );
            } catch {
              /* The carrier accepted the SMS; never report this as a send failure. */
            }
          }
          return { sent: true };
        },
      })
    ),
  sendJob: protectedProcedure
    .input(z.object({ jobId: z.string() }))
    .query(({ input }) => {
      const job = getJob(input.jobId);
      return job && ["crm-reply", "crm-text", "crm-compose"].includes(job.kind)
        ? job
        : null;
    }),
  gmailContactCandidates: protectedProcedure
    .input(z.object({search:z.string().max(120).default("")}))
    .query(({input})=>listGmailContactCandidates(input.search)),
  addSelectedContact: protectedProcedure
    .input(z.object({
      from:z.enum(["manual","gmail"]),
      name:z.string().trim().min(2).max(255),
      email:z.string().trim().email().max(320),
      phone:z.string().trim().min(10).max(50),
      company:z.string().trim().max(255).optional(),
      title:z.string().trim().max(255).optional(),
      propertyName:z.string().trim().max(255).optional(),
    }))
    .mutation(({input})=>createSelectedContact(input,input.from)),
  contacts: protectedProcedure
    .input(z.object({ search: z.string().max(255).optional() }))
    .query(async ({ input, ctx }) => {
      // Setters see only contacts linked to a customer or lead assigned to them.
      const scope = await salesScopeFor(ctx.user);
      const scoped = scope
        ? or(
            scope.customers.size ? inArray(crmExternalContacts.customerId, Array.from(scope.customers)) : sql`FALSE`,
            scope.leads.size ? inArray(crmExternalContacts.leadCaptureId, Array.from(scope.leads)) : sql`FALSE`,
          )
        : undefined;
      const db = await dbOrThrow();
      const term = `%${input.search ?? ""}%`;
      return db
        .select()
        .from(crmExternalContacts)
        .where(
          and(
            scoped,
            // Only TASK-generated, explicitly selected Gmail, or manual
            // contacts belong in Contacts. Never promote generic Gmail sync.
            sql`(
              ${crmExternalContacts.source} IN
                ('gmail-prospecting','verified-hvac-prospect','gmail-selected','crm-manual','crm')
              OR (${crmExternalContacts.source} IS NULL AND
                  ${crmExternalContacts.customerId} IS NOT NULL)
            )`,
            // Incomplete imported contacts remain in Contact Enrichment,
            // not the completed Contacts list. Linked customer phones count.
            sql`${crmExternalContacts.email} LIKE '%@%.%'`,
            sql`(
              CHAR_LENGTH(REGEXP_REPLACE(
                COALESCE(
                  NULLIF(TRIM(${crmExternalContacts.phone}), ''),
                  (SELECT NULLIF(TRIM(c.phone),'') FROM customers c
                   WHERE c.id = ${crmExternalContacts.customerId} LIMIT 1)
                ), '[^0-9]', ''
              )) BETWEEN 10 AND 15
            )`,
            or(
              like(crmExternalContacts.name, term),
              like(crmExternalContacts.email, term),
              like(crmExternalContacts.phone, term),
              like(crmExternalContacts.company, term),
              like(crmExternalContacts.title, term)
            )
          )
        )
        .orderBy(desc(crmExternalContacts.updatedAt))
        .limit(100);
    }),
  enrichmentStatus: protectedProcedure
    .input(z.object({contactId:z.number().int().positive()}))
    .query(async ({input})=>{
      const {contactEnrichmentStatus}=await import("../services/automaticContactEnrichment");
      return contactEnrichmentStatus(input.contactId);
    }),
  outreachSuppression: protectedProcedure
    .input(z.object({ email: z.string().email().max(320) }))
    .query(async ({ input }) => {
      const db = await dbOrThrow();
      const email = input.email.trim().toLowerCase();
      const suppressed = await isOutreachSuppressed(db, email);
      const [record] = await db.select().from(crmOutreachSuppressions)
        .where(eq(crmOutreachSuppressions.email, email)).limit(1);
      return { email, suppressed, persisted: Boolean(record), reason: record?.reason ?? null };
    }),
  syncOutreachSuppressions: protectedProcedure.mutation(async () => {
    const db = await dbOrThrow();
    await seedKnownOutreachSuppressions(db);
    await followupDatabase();
    let cancelled = 0;
    for (const entry of KNOWN_OUTREACH_SUPPRESSIONS) {
      cancelled += await cancelOpen30DayTasks(entry.email, "Do not contact / delivery failure.");
      const result = await db.update(followupTasks)
        .set({ status: "cancelled", note: "Do not contact / delivery failure." })
        .where(and(eq(followupTasks.recipientEmail, entry.email), eq(followupTasks.status, "open")));
      cancelled += Number((result as any)?.[0]?.affectedRows ?? 0);
    }
    const records = await db.select().from(crmOutreachSuppressions);
    const confirmed = KNOWN_OUTREACH_SUPPRESSIONS.filter(entry =>
      records.some(row => row.email === entry.email &&
        (entry.reason !== "opt_out" || row.reason === "opt_out")));
    if (confirmed.length !== KNOWN_OUTREACH_SUPPRESSIONS.length)
      throw new Error("CRM suppression readback incomplete");
    return { verified: confirmed.length, cancelled, persisted: true };
  }),
  gmailStatus: protectedProcedure.query(() => gmailCrmStatus()),
  syncGmail: protectedProcedure
    .input(z.object({ pageToken: z.string().max(2048).optional() }))
    .mutation(({ input }) =>
      startJob({
        kind: "crm-gmail",
        key: "crm-gmail:manual",
        fn: () => syncGmailBatch(input),
      })
    ),
  reconcileSentOutreach: protectedProcedure
    .input(z.object({ pageToken: z.string().max(2048).optional() }))
    .mutation(({ input }) =>
      startJob({
        kind: "crm-gmail",
        key: "crm-gmail:reconcile",
        fn: () => syncGmailPage({ ...input, lookbackDays: 2, importOutboundContacts: true }),
      })
    ),
  gmailSyncJob: protectedProcedure
    .input(z.object({ jobId: z.string() }))
    .query(({ input }) => {
      const job = getJob(input.jobId);
      return job?.kind === "crm-gmail" ? job : null;
    }),
  upsertContact: protectedProcedure
    .input(
      z.object({
        name: z.string().min(1).max(255),
        company: z.string().max(255).nullish(),
        title: z.string().max(255).nullish(),
        email: z.string().email().max(320).nullish(),
        phone: z.string().max(50).nullish(),
        propertyName: z.string().max(255).nullish(),
        source: z.string().max(100).nullish(),
        notes: z.string().nullish(),
        customerId: z.number().int().nullish(),
        leadId: z.number().int().nullish(),
        leadCaptureId: z.number().int().nullish(),
      })
    )
    .mutation(async ({ input }) => {
      const db=await dbOrThrow();
      const email=input.email?.trim().toLowerCase();
      if(!email)throw new TRPCError({code:"BAD_REQUEST",
        message:"An email address is required for CRM contacts."});
      const [existing]=await db.select().from(crmExternalContacts)
        .where(sql`lower(trim(${crmExternalContacts.email})) = ${email}`).limit(1);
      if(!existing)throw new TRPCError({code:"BAD_REQUEST",
        message:"Use Add Contact to create a new record with both email and phone."});
      // Existing task-stage identities may be corrected before enrichment;
      // they remain staged until both email and phone are verified.
      return upsertExternalContact(db,{...input,source:existing.source});
    }),

  log: protectedProcedure
    .input(
      z.object({
        externalContactId: z.number().int().nullish(),
        customerId: z.number().int().nullish(),
        leadId: z.number().int().nullish(),
        channel: z.enum(["email", "sms", "call"]),
        direction: z.enum(["inbound", "outbound"]),
        provider: z.string().min(1).max(30),
        providerMessageId: z.string().max(255).nullish(),
        providerThreadId: z.string().max(255).nullish(),
        fromAddress: z.string().max(320).nullish(),
        toAddress: z.string().max(320).nullish(),
        subject: z.string().max(500).nullish(),
        body: z.string().nullish(),
        status: z.string().max(50).nullish(),
        occurredAt: z.coerce.date().optional(),
      })
    )
    .mutation(async ({ input }) => logCommunication(await dbOrThrow(), input)),

  contactForCustomer: protectedProcedure
    .input(z.object({ customerId: z.number().int().positive() }))
    .query(async ({ input }) => {
      const db = await dbOrThrow();
      const [contact] = await db
        .select()
        .from(crmExternalContacts)
        .where(eq(crmExternalContacts.customerId, input.customerId))
        .limit(1);
      return contact ?? null;
    }),

  /**
   * Recent emails to and from CRM contacts, newest first, across all contacts.
   * Only contacts that belong in Contacts (same sources as `contacts`), never
   * generic Gmail-sync senders. Bodies are cut to a short snippet.
   */
  recent: protectedProcedure
    .input(
      z.object({
        folder: z.enum(["all", "inbox", "sent"]).default("all"),
        search: z.string().max(255).optional(),
        limit: z.number().int().min(1).max(200).default(100),
      })
    )
    .query(async ({ input, ctx }) => {
      const db = await dbOrThrow();
      const term = `%${input.search ?? ""}%`;
      // Setters see only emails with the contacts and leads assigned to them.
      let own: { customers: Set<number>; leads: Set<number> } | null = null;
      if (isSalesUser(ctx.user as { teamRole?: string } | null)) {
        own = await assignedIdsForEmail(String(ctx.user?.email ?? "")).catch(() => null);
        if (!own || (own.customers.size === 0 && own.leads.size === 0)) return [];
      }
      const rows = await db
        .select({
          id: crmCommunications.id,
          externalContactId: crmCommunications.externalContactId,
          direction: crmCommunications.direction,
          subject: crmCommunications.subject,
          body: sql<string>`LEFT(${crmCommunications.body}, 400)`,
          fromAddress: crmCommunications.fromAddress,
          toAddress: crmCommunications.toAddress,
          occurredAt: crmCommunications.occurredAt,
          contactName: crmExternalContacts.name,
          contactEmail: crmExternalContacts.email,
          contactCompany: crmExternalContacts.company,
        })
        .from(crmCommunications)
        .innerJoin(
          crmExternalContacts,
          eq(crmExternalContacts.id, crmCommunications.externalContactId)
        )
        .where(
          and(
            eq(crmCommunications.channel, "email"),
            input.folder === "all"
              ? undefined
              : eq(
                  crmCommunications.direction,
                  input.folder === "inbox" ? "inbound" : "outbound"
                ),
            sql`(
              ${crmExternalContacts.source} IN
                ('gmail-prospecting','verified-hvac-prospect','gmail-selected','crm-manual','crm')
              OR (${crmExternalContacts.source} IS NULL AND
                  ${crmExternalContacts.customerId} IS NOT NULL)
            )`,
            input.search
              ? or(
                  like(crmExternalContacts.name, term),
                  like(crmExternalContacts.email, term),
                  like(crmExternalContacts.company, term),
                  like(crmCommunications.subject, term)
                )
              : undefined,
            own
              ? or(
                  own.customers.size
                    ? inArray(crmExternalContacts.customerId, Array.from(own.customers))
                    : undefined,
                  own.leads.size
                    ? inArray(crmExternalContacts.leadCaptureId, Array.from(own.leads))
                    : undefined
                )
              : undefined
          )
        )
        .orderBy(desc(crmCommunications.occurredAt))
        .limit(input.limit);
      return rows.map(r => ({
        ...r,
        snippet: (r.body ?? "").replace(/\s+/g, " ").trim().slice(0, 160),
        body: undefined,
      }));
    }),
  timeline: protectedProcedure
    .input(z.object({ externalContactId: z.number().int() }))
    .query(async ({ input }) =>
      getContactTimeline(await dbOrThrow(), input.externalContactId)
    ),
});
