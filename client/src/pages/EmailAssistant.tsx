import { useState } from "react";
import { Link } from "wouter";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Bot, CalendarClock, CheckCircle2, ExternalLink, Mail, RefreshCw, Sparkles } from "lucide-react";

type Status = "open" | "done" | "cancelled" | "all";
type Tab = "tasks" | "emails";

const fmt = (d: unknown) =>
  d ? new Date(String(d)).toLocaleString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) + " ET" : "";

const CATEGORY_LABEL: Record<string, string> = {
  new_bid: "New bid", bid_followup: "Bid follow-up", customer_request: "Customer request",
  service_request: "Service request", scheduling: "Scheduling", invoice_payment: "Invoice / payment",
  insurance_compliance: "Insurance / COI", vendor: "Vendor", internal: "Internal",
  bid_invitation: "Generic bid invite", marketing_spam: "Marketing / spam", automated: "Automated", other: "Other",
};
const CATEGORY_TONE: Record<string, string> = {
  new_bid: "bg-orange-100 text-orange-900", bid_followup: "bg-amber-100 text-amber-900",
  customer_request: "bg-blue-100 text-blue-900", service_request: "bg-red-100 text-red-900",
  scheduling: "bg-violet-100 text-violet-900", invoice_payment: "bg-green-100 text-green-900",
};

export default function EmailAssistant() {
  const [tab, setTab] = useState<Tab>("tasks");
  const [status, setStatus] = useState<Status>("open");
  const [mineOnly, setMineOnly] = useState(false);
  const [notice, setNotice] = useState("");
  const utils = trpc.useUtils();
  const settings = trpc.emailAssistant.settings.useQuery();
  const tasks = trpc.emailAssistant.tasks.useQuery({ status, mineOnly }, { enabled: tab === "tasks", refetchInterval: 60_000 });
  const items = trpc.emailAssistant.items.useQuery({ limit: 100 }, { enabled: tab === "emails", refetchInterval: 60_000 });
  const team = trpc.teamAuth.list.useQuery(undefined, { staleTime: 300_000 });
  const refresh = () => { void utils.emailAssistant.tasks.invalidate(); void utils.emailAssistant.items.invalidate(); void utils.emailAssistant.settings.invalidate(); };
  const setTaskStatus = trpc.emailAssistant.setTaskStatus.useMutation({ onSuccess: refresh, onError: e => setNotice(e.message) });
  const reassign = trpc.emailAssistant.reassignTask.useMutation({ onSuccess: () => { setNotice("Task reassigned."); refresh(); }, onError: e => setNotice(e.message) });
  const update = trpc.emailAssistant.updateSettings.useMutation({ onSuccess: refresh, onError: e => setNotice(e.message) });
  const cleanInbox = trpc.emailAssistant.cleanInbox.useMutation({
    onSuccess: () => setNotice("Cleaning the inbox… promotions, social and forum mail are being archived (labeled AI/Archived). Nothing is deleted."),
    onError: e => setNotice(e.message),
  });
  const runNow = trpc.emailAssistant.runNow.useMutation({
    onSuccess: () => { setNotice("Reading new email now… results appear here in a minute or two."); setTimeout(refresh, 45_000); setTimeout(refresh, 120_000); },
    onError: e => setNotice(e.message),
  });

  const s = settings.data;
  return (
    <div className="mx-auto max-w-7xl p-0 sm:p-4 md:p-6 space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold flex items-center gap-2"><Bot className="h-6 w-6" />AI Email Assistant</h1>
          <p className="text-sm text-slate-600">
            Reads new mail in sales@ every 10 minutes: saves reply drafts in Gmail with a task to review them, creates tasks for the team, puts new bids on the Bid Board, files drawings in Drive and cleans the inbox. It never sends or deletes email.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" disabled={cleanInbox.isPending || !settings.data?.canCleanInbox}
            onClick={() => { if (window.confirm("Archive everything in the Promotions, Social and Forums tabs of the sales@ inbox? Starred and important mail stays. Nothing is deleted.")) cleanInbox.mutate(); }}>
            Clean inbox now
          </Button>
          <Button variant="outline" disabled={runNow.isPending} onClick={() => runNow.mutate()}>
            <RefreshCw className="h-4 w-4 mr-2" />Check email now
          </Button>
        </div>
      </div>

      {s && (
        <section className="rounded-lg border bg-white p-4 flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
          <span className={`font-medium ${s.enabled ? "text-green-700" : "text-slate-500"}`}>
            {s.enabled ? "● Running" : "○ Paused"}
          </span>
          <span className="text-slate-600">Last check: {s.lastRunAt ? fmt(s.lastRunAt) : "not yet"}</span>
          {s.lastError && <span className="text-red-700">Last problem: {s.lastError}</span>}
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={s.enabled} onChange={e => update.mutate({ enabled: e.target.checked })} />
            Assistant on
          </label>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={s.autoCreateBids} onChange={e => update.mutate({ autoCreateBids: e.target.checked })} />
            Create new bids automatically
          </label>
        </section>
      )}

      {s && (!s.canFileDrive || !s.canCleanInbox) && (
        <section role="alert" className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950">
          <p className="font-semibold">One step left: reconnect Google</p>
          <p>
            To save drawings in Drive{!s.canCleanInbox ? " and clean the inbox" : ""}, open{" "}
            <Link href="/settings/integrations" className="underline font-medium">Settings → Integrations</Link>, disconnect Google and connect it again as {""}
            <strong>sales@mechanicalenterprise.com</strong>, and approve the new Drive and Gmail permissions. Drafts and tasks keep working meanwhile.
          </p>
        </section>
      )}

      <div className="flex gap-2 overflow-x-auto border-b pb-2" role="tablist">
        {([["tasks", "Tasks"], ["emails", "Emails read"]] as const).map(([id, label]) => (
          <button key={id} role="tab" aria-selected={tab === id} onClick={() => setTab(id)}
            className={`shrink-0 rounded-lg px-4 py-2 text-sm font-medium ${tab === id ? "bg-blue-100 text-blue-900" : "hover:bg-slate-100 text-slate-600"}`}>{label}</button>
        ))}
      </div>
      {notice && <p role="status" className="bg-slate-100 rounded-md p-3 text-sm">{notice}</p>}

      {tab === "tasks" && (
        <>
          <div className="flex flex-wrap items-end gap-3">
            <label className="text-xs font-medium">Status
              <select className="mt-1 block h-10 border rounded-md px-3 bg-white" value={status} onChange={e => setStatus(e.target.value as Status)}>
                <option value="open">Open</option><option value="done">Done</option><option value="cancelled">Dismissed</option><option value="all">All</option>
              </select>
            </label>
            <label className="flex items-center gap-2 text-sm pb-2">
              <input type="checkbox" checked={mineOnly} onChange={e => setMineOnly(e.target.checked)} />Only mine
            </label>
          </div>
          <section className="rounded-xl border bg-white overflow-hidden">
            {tasks.isLoading && <p className="p-5 text-sm">Loading…</p>}
            {tasks.error && <p role="alert" className="p-5 text-sm text-red-700">{tasks.error.message}</p>}
            {tasks.data?.length === 0 && <p className="p-5 text-sm text-slate-500">No tasks here. New ones appear as email comes in.</p>}
            {tasks.data?.map(t => {
              const overdue = t.status === "open" && new Date(String(t.dueAt)) < new Date();
              return (
                <div key={String(t.id)} className="border-b last:border-b-0 p-3 sm:p-4 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      {t.priority === "high" && <span className="text-xs rounded px-2 py-0.5 bg-red-100 text-red-900">High</span>}
                      <strong className={t.status !== "open" ? "line-through text-slate-500" : ""}>{String(t.title)}</strong>
                      {t.category ? <span className={`text-xs rounded px-2 py-0.5 ${CATEGORY_TONE[String(t.category)] ?? "bg-slate-100"}`}>{CATEGORY_LABEL[String(t.category)] ?? String(t.category)}</span> : null}
                    </div>
                    {t.details ? <p className="text-sm text-slate-700 whitespace-pre-line">{String(t.details)}</p> : null}
                    <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600">
                      <span className={overdue ? "text-red-700 font-semibold" : ""}><CalendarClock className="h-3 w-3 inline mr-1" />Due {fmt(t.dueAt)}</span>
                      <span>From: {String(t.fromAddress ?? "")}</span>
                      <span className="truncate max-w-[28rem]">Email: {String(t.subject ?? "")}</span>
                      {t.opportunityId ? (
                        <Link href={`/opportunities/${String(t.opportunityId)}`} className="text-blue-700 hover:underline">
                          {String(t.opportunityNumber ?? "Bid")}
                        </Link>
                      ) : null}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <select aria-label="Assigned to" className="h-9 border rounded-md px-2 bg-white text-sm"
                      value={t.assigneeId ? String(t.assigneeId) : ""}
                      onChange={e => e.target.value && reassign.mutate({ id: Number(t.id), teamMemberId: Number(e.target.value) })}>
                      {!t.assigneeId && <option value="">Unassigned</option>}
                      {(team.data ?? []).filter(m => m.status !== "suspended").map(m => <option key={m.id} value={String(m.id)}>{m.name}</option>)}
                    </select>
                    {t.gmailLink ? (
                      <a href={String(t.gmailLink)} target="_blank" rel="noreferrer" className="inline-flex items-center h-9 rounded-md border px-3 text-sm hover:bg-slate-50">
                        <Mail className="h-4 w-4 mr-1" />{t.draftId ? "Open email + draft" : "Open email"}
                      </a>
                    ) : null}
                    {t.status === "open" ? (
                      <>
                        <Button size="sm" disabled={setTaskStatus.isPending} onClick={() => setTaskStatus.mutate({ id: Number(t.id), status: "done" })}>
                          <CheckCircle2 className="h-4 w-4 mr-1" />Done
                        </Button>
                        <Button size="sm" variant="ghost" disabled={setTaskStatus.isPending} onClick={() => setTaskStatus.mutate({ id: Number(t.id), status: "cancelled" })}>Dismiss</Button>
                      </>
                    ) : (
                      <Button size="sm" variant="outline" onClick={() => setTaskStatus.mutate({ id: Number(t.id), status: "open" })}>Reopen</Button>
                    )}
                  </div>
                </div>
              );
            })}
          </section>
        </>
      )}

      {tab === "emails" && (
        <section className="rounded-xl border bg-white overflow-hidden">
          {items.isLoading && <p className="p-5 text-sm">Loading…</p>}
          {items.error && <p role="alert" className="p-5 text-sm text-red-700">{items.error.message}</p>}
          {items.data?.length === 0 && <p className="p-5 text-sm text-slate-500">No email read yet. The first check runs a minute or two after the server starts.</p>}
          {items.data?.map(i => (
            <div key={String(i.id)} className="border-b last:border-b-0 p-3 sm:p-4 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                {i.category ? <span className={`text-xs rounded px-2 py-0.5 ${CATEGORY_TONE[String(i.category)] ?? "bg-slate-100"}`}>{CATEGORY_LABEL[String(i.category)] ?? String(i.category)}</span> : null}
                <strong className="truncate max-w-full">{String(i.subject ?? "(no subject)")}</strong>
                <span className="text-xs text-slate-500">{String(i.fromAddress ?? "")} · {fmt(i.receivedAt)}</span>
              </div>
              {i.summary ? <p className="text-sm text-slate-700">{String(i.summary)}</p> : null}
              <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600 items-center">
                {i.draftId ? <span className="text-green-700 inline-flex items-center"><Sparkles className="h-3 w-3 mr-1" />Reply draft saved in Gmail</span> : i.needsReply ? <span className="text-amber-700">Needs reply (no draft)</span> : <span>No reply needed</span>}
                <span>{Number(i.taskCount ?? 0)} task(s)</span>
                {i.archived ? <span>Archived (out of the inbox)</span> : null}
                {i.driveFolderUrl ? <a href={String(i.driveFolderUrl)} target="_blank" rel="noreferrer" className="text-blue-700 hover:underline inline-flex items-center">Drive folder<ExternalLink className="h-3 w-3 ml-1" /></a> : null}
                {i.opportunityId ? (
                  <Link href={`/opportunities/${String(i.opportunityId)}`} className="text-blue-700 hover:underline">
                    {i.bidCreated ? "Bid created: " : "Bid: "}{String(i.opportunityNumber ?? i.opportunityId)}
                  </Link>
                ) : null}
                {i.status === "skipped" || i.status === "failed" || i.status === "partial" ? <span className={i.status === "skipped" ? "" : "text-red-700"}>{String(i.status)}{i.error ? `: ${String(i.error)}` : ""}</span> : null}
                {i.gmailLink ? <a href={String(i.gmailLink)} target="_blank" rel="noreferrer" className="text-blue-700 hover:underline inline-flex items-center">Open in Gmail<ExternalLink className="h-3 w-3 ml-1" /></a> : null}
              </div>
            </div>
          ))}
        </section>
      )}
    </div>
  );
}
