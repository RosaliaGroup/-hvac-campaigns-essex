import { useMemo, useRef, useState, type ReactNode } from "react";
import {
  Home, Users, ListChecks, CalendarCheck, ClipboardCheck, FolderOpen, Camera, MessageSquare, Receipt,
  Search, Phone, Mail, ChevronDown, ChevronUp, Upload,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

/**
 * Client project hub (Ana, Dec 2026: "create it like Procore"). One project per
 * property, a tool menu on the left: Home, Directory, Open items (ball in
 * court), Site visits, Punch list, Documents, Photos, Correspondence, and
 * Proposals & invoices, plus a search that answers from all of it. Shared by the
 * client portal and the team's preview, so the team sees what the client sees.
 */
export interface HubData {
  id: number;
  name: string;
  address: string | null;
  accessInstructions: string | null;
  notes: string | null;
  contacts: { id: number; name: string; company: string | null; role: string | null; phone: string | null; email: string | null; notes: string | null }[];
  documents: { id: number; title: string; category: string; fileName: string | null; createdAt: string; source: "workspace" | "crm" }[];
  estimates: { id: number; docNumber: string | null; docType: string; total: number | null; status: string | null; date: string | null }[];
  messages: { id: number; channel: string; direction: string; from: string | null; to: string | null; subject: string | null; body: string; at: string }[];
  items: { id: number; number: number; title: string; description: string | null; ballInCourt: string | null; status: "open" | "waiting" | "urgent" | "done"; openedAt: string; closedAt: string | null; messageIds: number[] }[];
  visits: { id: number; visitDate: string; title: string; notes: string | null; people: string | null; photos: { id: number; caption: string | null; url: string | null }[] }[];
  photos: { id: number; visitId: number | null; itemId: number | null; caption: string | null; createdAt: string; url: string | null }[];
  punch: { id: number; title: string; location: string | null; status: "open" | "done"; notes: string | null; createdAt: string; closedAt: string | null }[];
  activity: { at: string; kind: string; text: string }[];
}

type Tool = "home" | "directory" | "items" | "visits" | "punch" | "documents" | "photos" | "correspondence" | "finance";
const day = (s: string | null | undefined) => (s ? new Date(s.length === 10 ? `${s}T12:00:00` : s).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "");
const money = (n: number | null) => (n == null ? "" : n.toLocaleString("en-US", { style: "currency", currency: "USD" }));
const who = (s: string | null) => String(s ?? "").replace(/<.*?>/g, "").replace(/"/g, "").trim();
const STATUS: Record<string, { label: string; cls: string }> = {
  open: { label: "Open", cls: "bg-orange-100 text-orange-800 dark:bg-orange-950 dark:text-orange-200" },
  waiting: { label: "Waiting", cls: "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200" },
  urgent: { label: "Urgent", cls: "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-200" },
  done: { label: "Closed", cls: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200" },
};
const Pill = ({ s }: { s: string }) => <span className={`whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold ${(STATUS[s] ?? STATUS.open).cls}`}>{(STATUS[s] ?? STATUS.open).label}</span>;

function Panel({ title, right, children }: { title: ReactNode; right?: ReactNode; children: ReactNode }) {
  return (
    <section className="mb-4 rounded-lg border bg-card">
      <div className="flex items-center justify-between border-b px-4 py-2.5 text-sm font-semibold">{title}<span className="font-normal text-muted-foreground">{right}</span></div>
      <div className="px-4 py-3 text-sm">{children}</div>
    </section>
  );
}
const Empty = ({ children }: { children: ReactNode }) => <p className="text-muted-foreground">{children}</p>;

export function ProjectHub({
  projects,
  currentId,
  onSelectProject,
  data,
  clientName,
  onSearch,
  onOpenDocument,
  onUploadDocument,
  onOpenEstimate,
}: {
  projects: { id: number; name: string; address: string | null }[];
  currentId: number;
  onSelectProject: (id: number) => void;
  data: HubData;
  clientName?: string | null;
  onSearch: (q: string) => Promise<{ answer: string; sources: number[] }>;
  onOpenDocument: (doc: HubData["documents"][number]) => void;
  onUploadDocument?: (file: File) => Promise<void>;
  onOpenEstimate?: (e: HubData["estimates"][number]) => Promise<void>;
}) {
  const [tool, setTool] = useState<Tool>("home");
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<{ answer: string; sources: number[] } | null>(null);
  const [filter, setFilter] = useState("");
  const [onlyIds, setOnlyIds] = useState<number[] | null>(null);
  const [open, setOpen] = useState<Record<number, boolean>>({});
  const fileRef = useRef<HTMLInputElement>(null);

  const openItems = data.items.filter((i) => i.status !== "done");
  const openPunch = data.punch.filter((p) => p.status === "open");
  const lastVisit = data.visits[0]?.visitDate ?? null;
  const proposals = data.estimates.filter((e) => e.docType !== "invoice");
  const [pdfBusy, setPdfBusy] = useState<number | null>(null);
  const openEstimate = async (e: HubData["estimates"][number]) => {
    if (!onOpenEstimate) return;
    setPdfBusy(e.id);
    try { await onOpenEstimate(e); } finally { setPdfBusy(null); }
  };
  const partyName = (raw: string | null) => {
    const addr = String(raw ?? "").toLowerCase();
    const c = data.contacts.find((x) => x.email && addr.includes(x.email.toLowerCase()));
    if (c) return c.name;
    if (/@mechanicalenterprise\.com/.test(addr)) return "Mechanical Enterprise";
    return who(raw).split(",")[0] || "Unknown";
  };

  const ask = async () => {
    if (q.trim().length < 2) return;
    setBusy(true);
    try { setAnswer(await onSearch(q.trim())); } catch (e) { setAnswer({ answer: e instanceof Error ? e.message : "Search failed.", sources: [] }); } finally { setBusy(false); }
  };
  const showMessages = (ids: number[] | null) => { setOnlyIds(ids); setFilter(""); setTool("correspondence"); };

  const msgs = useMemo(() => {
    const f = filter.trim().toLowerCase();
    let list = onlyIds ? data.messages.filter((m) => onlyIds.includes(m.id)) : data.messages;
    if (f) list = list.filter((m) => `${m.subject} ${m.body} ${m.from} ${m.to}`.toLowerCase().includes(f));
    return list;
  }, [data.messages, filter, onlyIds]);

  const TOOLS: { key: Tool; label: string; icon: typeof Home; count?: number; group: string }[] = [
    { key: "home", label: "Home", icon: Home, group: "Project" },
    { key: "directory", label: "Directory", icon: Users, group: "Project" },
    { key: "items", label: "Open items", icon: ListChecks, count: openItems.length, group: "Work" },
    { key: "visits", label: "Site visits", icon: CalendarCheck, count: data.visits.length, group: "Work" },
    { key: "punch", label: "Punch list", icon: ClipboardCheck, count: openPunch.length, group: "Work" },
    { key: "documents", label: "Documents", icon: FolderOpen, count: data.documents.length, group: "Records" },
    { key: "photos", label: "Photos", icon: Camera, count: data.photos.length, group: "Records" },
    { key: "correspondence", label: "Correspondence", icon: MessageSquare, count: data.messages.length, group: "Records" },
    { key: "finance", label: "Proposals & invoices", icon: Receipt, count: data.estimates.length, group: "Records" },
  ];
  const groups = ["Project", "Work", "Records"];

  const docsByFolder = useMemo(() => {
    const m = new Map<string, HubData["documents"]>();
    for (const d of data.documents) { const k = d.category || "other"; m.set(k, [...(m.get(k) ?? []), d]); }
    return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [data.documents]);

  return (
    <div className="overflow-hidden rounded-xl border bg-background">
      <div className="flex flex-wrap items-center gap-3 bg-slate-800 px-4 py-2.5 text-white dark:bg-slate-950">
        <span className="font-semibold">{clientName ? `${clientName} · ` : ""}Projects</span>
        <select
          aria-label="Project"
          className="max-w-full rounded-md bg-slate-700 px-2 py-1.5 text-sm text-white"
          value={currentId}
          onChange={(e) => { onSelectProject(Number(e.target.value)); setTool("home"); setAnswer(null); setOnlyIds(null); }}
        >
          {projects.map((p) => <option key={p.id} value={p.id}>{p.name}{p.address ? ` · ${p.address}` : ""}</option>)}
        </select>
      </div>

      <div className="grid md:grid-cols-[200px_1fr]">
        <nav aria-label="Project tools" className="flex gap-1 overflow-x-auto border-b bg-card p-2 md:block md:border-b-0 md:border-r">
          {groups.map((g) => (
            <div key={g} className="contents md:block">
              <div className="hidden px-2.5 pb-1 pt-3 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground md:block">{g}</div>
              {TOOLS.filter((t) => t.group === g).map((t) => (
                <button
                  key={t.key}
                  onClick={() => { setTool(t.key); if (t.key === "correspondence") setOnlyIds(null); }}
                  className={`flex w-full shrink-0 items-center justify-between gap-2 whitespace-nowrap rounded-md px-2.5 py-1.5 text-left text-sm ${tool === t.key ? "bg-muted font-semibold shadow-[inset_3px_0_0_hsl(var(--primary))]" : "hover:bg-muted/60"}`}
                >
                  <span className="flex items-center gap-2"><t.icon className="h-4 w-4" />{t.label}</span>
                  {t.count ? <span className="text-xs text-muted-foreground">{t.count}</span> : null}
                </button>
              ))}
            </div>
          ))}
        </nav>

        <main className="min-w-0 p-4 md:p-5">
          <div className="mb-4">
            <h2 className="text-xl font-semibold">{data.name}</h2>
            {data.address ? <p className="text-sm text-muted-foreground">{data.address}</p> : null}
          </div>

          {tool === "home" ? (
            <>
              <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
                {[
                  { n: openItems.length, l: "Open items", t: "items" as Tool },
                  { n: proposals.length, l: "Proposals and estimates", t: "finance" as Tool },
                  { n: openPunch.length, l: "Punch list open", t: "punch" as Tool },
                  { n: lastVisit ? day(lastVisit) : "None yet", l: "Last site visit", t: "visits" as Tool },
                ].map((k) => (
                  <button key={k.l} onClick={() => setTool(k.t)} className="rounded-lg border bg-card p-3 text-left hover:bg-muted/50">
                    <div className="text-xl font-bold">{k.n}</div><div className="text-xs text-muted-foreground">{k.l}</div>
                  </button>
                ))}
              </div>
              <Panel title="Ask about this project">
                <div className="flex gap-2">
                  <Input value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === "Enter" && ask()} aria-label="Ask about this project"
                    placeholder="e.g. Who gives us access? What did we quote for the pumps? When was the last visit?" />
                  <Button onClick={ask} disabled={busy}><Search className="mr-1 h-4 w-4" />{busy ? "Searching…" : "Search"}</Button>
                </div>
                {answer ? (
                  <div className="mt-3 whitespace-pre-wrap rounded-md bg-muted p-3">
                    {answer.answer}
                    {answer.sources.length ? <div className="mt-2"><button className="text-xs underline" onClick={() => showMessages(answer.sources)}>See the {answer.sources.length} message{answer.sources.length > 1 ? "s" : ""} it came from</button></div> : null}
                  </div>
                ) : null}
              </Panel>
              <div className="grid gap-4 lg:grid-cols-[1.4fr_1fr]">
                <Panel title="Open items" right={<button className="underline" onClick={() => setTool("items")}>All</button>}>
                  {openItems.length === 0 ? <Empty>No open items.</Empty> : (
                    <table className="w-full"><tbody>
                      {openItems.slice(0, 6).map((i) => (
                        <tr key={i.id} className="border-b last:border-0"><td className="py-1.5 pr-2">#{i.number} {i.title}</td><td className="py-1.5 pr-2 text-muted-foreground">{i.ballInCourt}</td><td className="py-1.5 text-right"><Pill s={i.status} /></td></tr>
                      ))}
                    </tbody></table>
                  )}
                </Panel>
                <div>
                  <Panel title="Access"><div className="whitespace-pre-wrap">{data.accessInstructions || <Empty>No access notes yet.</Empty>}</div></Panel>
                  <Panel title="Key people" right={<button className="underline" onClick={() => setTool("directory")}>Directory</button>}>
                    {data.contacts.length === 0 ? <Empty>No contacts yet.</Empty> : data.contacts.slice(0, 4).map((c) => (
                      <div key={c.id} className="flex items-start justify-between gap-2 border-b py-1.5 last:border-0">
                        <span><b>{c.name}</b><br /><span className="text-muted-foreground">{[c.role, c.company].filter(Boolean).join(", ")}</span></span>
                        {c.phone ? <a className="whitespace-nowrap hover:underline" href={`tel:${c.phone.replace(/[^\d+]/g, "")}`}>{c.phone}</a> : null}
                      </div>
                    ))}
                  </Panel>
                </div>
              </div>
              <Panel title="Latest activity">
                {data.activity.length === 0 ? <Empty>Nothing yet.</Empty> : data.activity.slice(0, 10).map((a, i) => (
                  <div key={i} className="flex gap-3 border-b py-1.5 last:border-0"><span className="w-24 shrink-0 text-muted-foreground">{day(a.at)}</span><span>{a.text}</span></div>
                ))}
              </Panel>
            </>
          ) : null}

          {tool === "directory" ? (
            <Panel title="Everyone on this project">
              {data.contacts.length === 0 ? <Empty>No contacts yet.</Empty> : (
                <div className="overflow-x-auto"><table className="w-full">
                  <thead><tr className="text-left text-xs uppercase text-muted-foreground"><th className="py-1 pr-3">Name</th><th className="pr-3">Company / role</th><th className="pr-3">Phone</th><th>Email</th></tr></thead>
                  <tbody>{data.contacts.map((c) => (
                    <tr key={c.id} className="border-t align-top">
                      <td className="py-2 pr-3 font-medium">{c.name}{c.notes ? <div className="text-xs font-normal text-muted-foreground">{c.notes}</div> : null}</td>
                      <td className="py-2 pr-3">{[c.company, c.role].filter(Boolean).join(" · ")}</td>
                      <td className="py-2 pr-3">{c.phone ? <a className="flex items-center gap-1 hover:underline" href={`tel:${c.phone.replace(/[^\d+]/g, "")}`}><Phone className="h-3 w-3" />{c.phone}</a> : null}</td>
                      <td className="py-2">{c.email ? <a className="flex items-center gap-1 break-all hover:underline" href={`mailto:${c.email}`}><Mail className="h-3 w-3" />{c.email}</a> : null}</td>
                    </tr>
                  ))}</tbody>
                </table></div>
              )}
            </Panel>
          ) : null}

          {tool === "items" ? (
            <Panel title="Open items" right="Who owes the next step, and the emails about each one">
              {data.items.length === 0 ? <Empty>No items yet.</Empty> : (
                <div className="overflow-x-auto"><table className="w-full">
                  <thead><tr className="text-left text-xs uppercase text-muted-foreground"><th className="py-1 pr-2">#</th><th className="pr-2">Item</th><th className="pr-2">Opened</th><th className="pr-2">Ball in court</th><th className="pr-2">Status</th><th></th></tr></thead>
                  <tbody>{data.items.map((i) => (
                    <tr key={i.id} className="border-t align-top">
                      <td className="py-2 pr-2">{i.number}</td>
                      <td className="py-2 pr-2"><div className="font-medium">{i.title}</div>{i.description ? <div className="whitespace-pre-wrap text-muted-foreground">{i.description}</div> : null}</td>
                      <td className="py-2 pr-2 whitespace-nowrap">{day(i.openedAt)}</td>
                      <td className="py-2 pr-2">{i.ballInCourt}</td>
                      <td className="py-2 pr-2"><Pill s={i.status} />{i.closedAt ? <div className="text-xs text-muted-foreground">{day(i.closedAt)}</div> : null}</td>
                      <td className="py-2 text-right">{i.messageIds.length ? <button className="whitespace-nowrap text-xs underline" onClick={() => showMessages(i.messageIds)}>{i.messageIds.length} emails</button> : null}</td>
                    </tr>
                  ))}</tbody>
                </table></div>
              )}
            </Panel>
          ) : null}

          {tool === "visits" ? (
            data.visits.length === 0 ? <Panel title="Site visits"><Empty>No site visits logged yet.</Empty></Panel> : data.visits.map((v) => (
              <Panel key={v.id} title={<span>{day(v.visitDate)} · {v.title}</span>} right={v.people ?? undefined}>
                {v.notes ? <p className="whitespace-pre-wrap">{v.notes}</p> : <Empty>No notes.</Empty>}
                {v.photos.length ? (
                  <div className="mt-3 grid grid-cols-3 gap-2 sm:grid-cols-5">
                    {v.photos.map((p) => p.url ? <a key={p.id} href={p.url} target="_blank" rel="noreferrer"><img src={p.url} alt={p.caption ?? "Site photo"} className="aspect-square w-full rounded object-cover" /></a> : null)}
                  </div>
                ) : null}
              </Panel>
            ))
          ) : null}

          {tool === "punch" ? (
            <Panel title="Punch list" right={`${openPunch.length} open`}>
              {data.punch.length === 0 ? <Empty>The punch list fills in once a job is underway.</Empty> : (
                <table className="w-full"><tbody>{data.punch.map((p) => (
                  <tr key={p.id} className="border-b last:border-0 align-top">
                    <td className="py-2 pr-2"><div className={p.status === "done" ? "text-muted-foreground line-through" : "font-medium"}>{p.title}</div>{p.location ? <div className="text-xs text-muted-foreground">{p.location}</div> : null}{p.notes ? <div className="text-xs text-muted-foreground">{p.notes}</div> : null}</td>
                    <td className="py-2 text-right"><Pill s={p.status === "done" ? "done" : "open"} /></td>
                  </tr>
                ))}</tbody></table>
              )}
            </Panel>
          ) : null}

          {tool === "documents" ? (
            <Panel title="Documents" right={onUploadDocument ? (
              <>
                <input ref={fileRef} type="file" className="hidden" onChange={async (e) => { const f = e.target.files?.[0]; if (f) await onUploadDocument(f); e.target.value = ""; }} />
                <Button size="sm" variant="outline" onClick={() => fileRef.current?.click()}><Upload className="mr-1 h-3 w-3" />Upload</Button>
              </>
            ) : undefined}>
              {proposals.length && onOpenEstimate ? (
                <div className="mb-3">
                  <div className="mb-1 flex items-center gap-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground"><FolderOpen className="h-3 w-3" />estimates (PDF)</div>
                  {proposals.map((e) => (
                    <button key={`est-${e.id}`} onClick={() => openEstimate(e)} className="flex w-full justify-between gap-3 rounded px-2 py-1.5 text-left hover:bg-muted">
                      <span>Estimate #{e.docNumber ?? "-"}</span><span className="whitespace-nowrap text-xs text-muted-foreground">{pdfBusy === e.id ? "Opening…" : day(e.date)}</span>
                    </button>
                  ))}
                </div>
              ) : null}
              {docsByFolder.length === 0 && !proposals.length ? <Empty>No documents yet.</Empty> : docsByFolder.map(([folder, docs]) => (
                <div key={folder} className="mb-3">
                  <div className="mb-1 flex items-center gap-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground"><FolderOpen className="h-3 w-3" />{folder}</div>
                  {docs.map((d: HubData["documents"][number]) => (
                    <button key={`${d.source}-${d.id}`} onClick={() => onOpenDocument(d)} className="flex w-full justify-between gap-3 rounded px-2 py-1.5 text-left hover:bg-muted">
                      <span>{d.title}</span><span className="whitespace-nowrap text-xs text-muted-foreground">{day(d.createdAt)}</span>
                    </button>
                  ))}
                </div>
              ))}
            </Panel>
          ) : null}

          {tool === "photos" ? (
            <Panel title="Photos" right={`${data.photos.length}`}>
              {data.photos.length === 0 ? <Empty>Site photos show here after each visit.</Empty> : (
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  {data.photos.map((p) => p.url ? (
                    <a key={p.id} href={p.url} target="_blank" rel="noreferrer" className="block">
                      <img src={p.url} alt={p.caption ?? "Site photo"} className="aspect-square w-full rounded object-cover" />
                      <div className="mt-1 text-xs text-muted-foreground">{p.caption ?? ""} {day(p.createdAt)}</div>
                    </a>
                  ) : null)}
                </div>
              )}
            </Panel>
          ) : null}

          {tool === "correspondence" ? (
            <Panel title={`Correspondence (${msgs.length}${onlyIds ? ` of ${data.messages.length}` : ""})`} right={onlyIds ? <button className="underline" onClick={() => setOnlyIds(null)}>Show all</button> : undefined}>
              <Input className="mb-3" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Find a word in the emails and texts" aria-label="Filter correspondence" />
              {msgs.length === 0 ? <Empty>No messages found.</Empty> : msgs.map((m) => {
                const isOpen = !!open[m.id];
                return (
                  <div key={m.id} className={`mb-2 rounded-md border ${isOpen ? "border-primary/50 bg-muted/30" : ""}`}>
                    <button className="flex w-full items-start justify-between gap-3 p-3 text-left hover:bg-muted/40" onClick={() => setOpen({ ...open, [m.id]: !isOpen })} aria-expanded={isOpen}>
                      <div className="min-w-0">
                        <div className="font-medium">{m.subject || (m.channel === "sms" ? "Text message" : "(no subject)")}</div>
                        <div className="text-xs text-muted-foreground">{day(m.at)} · {m.channel === "sms" ? "Text" : "Email"} · {partyName(m.from)} to {partyName(m.to)}</div>
                        {!isOpen ? <div className="mt-1 line-clamp-2 text-muted-foreground">{m.body}</div> : null}
                      </div>
                      <span className="flex shrink-0 items-center gap-1 text-xs text-primary">{isOpen ? "Close" : "Read"}{isOpen ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}</span>
                    </button>
                    {isOpen ? (
                      <div className="border-t px-3 pb-3 pt-2">
                        <div className="mb-2 space-y-0.5 text-xs text-muted-foreground">
                          <div><b>From:</b> {who(m.from)}</div>
                          <div><b>To:</b> {who(m.to)}</div>
                          <div><b>Date:</b> {m.at ? new Date(m.at).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" }) : ""}</div>
                        </div>
                        <div className="whitespace-pre-wrap">{m.body || "(no text)"}</div>
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </Panel>
          ) : null}

          {tool === "finance" ? (
            <Panel title="Proposals, estimates and invoices">
              {data.estimates.length === 0 ? <Empty>None yet.</Empty> : (
                <table className="w-full"><tbody>{data.estimates.map((e) => (
                  <tr key={e.id} className="border-b last:border-0">
                    <td className="py-2 pr-2">{e.docType === "invoice" ? "Invoice" : "Estimate"} #{e.docNumber ?? "-"}</td>
                    <td className="py-2 pr-2 text-muted-foreground">{day(e.date)}</td>
                    <td className="py-2 pr-2 text-right font-medium">{money(e.total)}</td>
                    <td className="py-2 text-right">
                      {e.docType !== "invoice" && onOpenEstimate ? (
                        <Button size="sm" variant="outline" disabled={pdfBusy === e.id} onClick={() => openEstimate(e)}>{pdfBusy === e.id ? "Opening…" : "View PDF"}</Button>
                      ) : null}
                    </td>
                  </tr>
                ))}</tbody></table>
              )}
            </Panel>
          ) : null}
        </main>
      </div>
    </div>
  );
}
