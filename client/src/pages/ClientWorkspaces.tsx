import { useEffect, useState, type ReactNode } from "react";
import DashboardLayout from "@/components/DashboardLayout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { trpc } from "@/lib/trpc";
import { useToast } from "@/hooks/use-toast";
import { ProjectHub } from "@/components/clientWorkspace/ProjectHub";
import { openPdfInNewTab } from "@/components/clientWorkspace/openPdf";
import { useAuth } from "@/_core/hooks/useAuth";

/**
 * Client project hubs, team side (Ana, Dec 2026). Set up each client's
 * properties as projects (access, directory, open items, site visits and
 * photos, punch list, documents) and see exactly what the client sees.
 * Nothing here sends anything: the client sees it only after "Visible to
 * client" is on AND they have been invited to the portal.
 */
const csv = (a: string[]) => a.join(", ");
const list = (s: string) => s.split(",").map((x) => x.trim()).filter(Boolean);
const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
const readB64 = (f: File) =>
  new Promise<string>((res, rej) => {
    const r = new FileReader();
    r.onload = () => { const s = String(r.result ?? ""); res(s.slice(s.indexOf(",") + 1)); };
    r.onerror = () => rej(new Error("Could not read the file."));
    r.readAsDataURL(f);
  });

function Section({ title, children, defaultOpen = false }: { title: string; children: ReactNode; defaultOpen?: boolean }) {
  return (
    <details open={defaultOpen} className="rounded-lg border bg-card">
      <summary className="cursor-pointer px-4 py-2.5 text-sm font-semibold">{title}</summary>
      <div className="space-y-2 border-t px-4 py-3 text-sm">{children}</div>
    </details>
  );
}
const Row = ({ children, onRemove }: { children: ReactNode; onRemove: () => void }) => (
  <div className="flex items-start justify-between gap-2 border-b pb-1.5 last:border-0">
    <div className="min-w-0">{children}</div>
    <Button size="sm" variant="ghost" onClick={onRemove}>Remove</Button>
  </div>
);
const Select = (p: { value: string; onChange: (v: string) => void; options: [string, string][] }) => (
  <select className="w-full rounded-md border bg-background px-2 py-2 text-sm" value={p.value} onChange={(e) => p.onChange(e.target.value)}>
    {p.options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
  </select>
);

// Only what the team approved reaches the client (same rule as the server's clientView).
type Reviewable = { approvedAt: string | null };
function clientSide<T extends { items: Reviewable[]; visits: (Reviewable & { id: number })[]; punch: Reviewable[]; photos: { visitId: number | null }[]; activity: { kind: string }[] }>(d: T): T {
  const visits = d.visits.filter((v) => v.approvedAt);
  const ok = new Set(visits.map((v) => v.id));
  return { ...d, items: d.items.filter((i) => i.approvedAt), visits, punch: d.punch.filter((p) => p.approvedAt),
    photos: d.photos.filter((p) => p.visitId != null && ok.has(p.visitId)), activity: d.activity.filter((a) => a.kind !== "item" && a.kind !== "visit") };
}

/** One record waiting for (or past) the project manager's review. */
function ReviewRow({ label, approvedAt, approvedBy, pmNote, canReview, onReview }: {
  label: ReactNode; approvedAt: string | null; approvedBy: string | null; pmNote: string | null; canReview: boolean;
  onReview: (approve: boolean, note: string | null) => Promise<unknown>;
}) {
  const [note, setNote] = useState(pmNote ?? "");
  useEffect(() => setNote(pmNote ?? ""), [pmNote]);
  return (
    <div className="space-y-1.5 border-b pb-2 last:border-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">{label}</div>
        {approvedAt
          ? <span className="text-xs text-emerald-700 dark:text-emerald-300">Client can see it · approved by {approvedBy ?? "team"}</span>
          : <span className="text-xs text-amber-700 dark:text-amber-300">Waiting for review · client can't see it</span>}
      </div>
      <Textarea rows={2} placeholder="Project manager's note (team only)" value={note} disabled={!canReview} onChange={(e) => setNote(e.target.value)} />
      {canReview ? (
        <div className="flex flex-wrap gap-2">
          {approvedAt
            ? <Button size="sm" variant="outline" onClick={() => onReview(false, note || null)}>Hide from client</Button>
            : <Button size="sm" onClick={() => onReview(true, note || null)}>Approve for client</Button>}
          <Button size="sm" variant="ghost" onClick={() => onReview(!!approvedAt, note || null)}>Save note</Button>
        </div>
      ) : null}
    </div>
  );
}

export default function ClientWorkspaces() {
  useEffect(() => { document.title = "Client projects | Mechanical Enterprise"; }, []);
  const { user } = useAuth();
  const utils = trpc.useUtils();
  const { toast } = useToast();
  const accounts = trpc.clientWorkspaces.list.useQuery();
  const [acctId, setAcctId] = useState<number | null>(null);
  const [propId, setPropId] = useState<number | null>(null);
  const acct = accounts.data?.find((a) => a.id === acctId) ?? accounts.data?.[0] ?? null;
  const prop = acct?.properties.find((p) => p.id === propId) ?? acct?.properties[0] ?? null;

  const ok = (m: string) => toast({ title: m });
  const fail = (e: unknown) => toast({ variant: "destructive", title: "Didn't save", description: e instanceof Error ? e.message : String(e) });
  const refresh = async () => { await utils.clientWorkspaces.list.invalidate(); await utils.clientWorkspaces.property.invalidate(); };
  const run = async (fn: () => Promise<unknown>, msg?: string) => { try { await fn(); await refresh(); if (msg) ok(msg); return true; } catch (e) { fail(e); return false; } };

  const m = {
    saveAccount: trpc.clientWorkspaces.saveAccount.useMutation(),
    setVisible: trpc.clientWorkspaces.setClientVisible.useMutation(),
    saveProperty: trpc.clientWorkspaces.saveProperty.useMutation(),
    saveContact: trpc.clientWorkspaces.saveContact.useMutation(),
    deleteContact: trpc.clientWorkspaces.deleteContact.useMutation(),
    upload: trpc.clientWorkspaces.uploadDocument.useMutation(),
    deleteDoc: trpc.clientWorkspaces.deleteDocument.useMutation(),
    saveItem: trpc.clientWorkspaces.saveItem.useMutation(),
    deleteItem: trpc.clientWorkspaces.deleteItem.useMutation(),
    saveVisit: trpc.clientWorkspaces.saveVisit.useMutation(),
    deleteVisit: trpc.clientWorkspaces.deleteVisit.useMutation(),
    uploadPhoto: trpc.clientWorkspaces.uploadPhoto.useMutation(),
    deletePhoto: trpc.clientWorkspaces.deletePhoto.useMutation(),
    savePunch: trpc.clientWorkspaces.savePunch.useMutation(),
    deletePunch: trpc.clientWorkspaces.deletePunch.useMutation(),
    search: trpc.clientWorkspaces.search.useMutation(),
    docUrl: trpc.clientWorkspaces.documentUrl.useMutation(),
    estPdf: trpc.clientWorkspaces.estimatePdf.useMutation(),
    setPm: trpc.clientWorkspaces.setProjectManager.useMutation(),
    review: trpc.clientWorkspaces.review.useMutation(),
    sendEmail: trpc.clientWorkspaces.sendEmail.useMutation(),
  };
  const team = trpc.teamAuth.list.useQuery(undefined, { staleTime: 300_000 });
  const me = user as { id?: number; role?: string; teamRole?: string; name?: string | null; email?: string | null } | null;
  const isAdmin = me?.role === "admin" || me?.teamRole === "admin";
  const myMemberId = Number(me?.id) < 0 ? -Number(me?.id) : null; // team sessions: id = -(team member id)
  const preview = trpc.clientWorkspaces.property.useQuery({ accountId: acct?.id ?? 0, propertyId: prop?.id ?? 0 }, { enabled: !!acct && !!prop });
  const d = preview.data;
  const A = acct?.id ?? 0, P = prop?.id ?? 0;

  const [a, setA] = useState({ name: "", domains: "", customers: "" });
  useEffect(() => { setA({ name: acct?.name ?? "", domains: csv(acct?.domains ?? []), customers: csv((acct?.customerIds ?? []).map(String)) }); }, [acct?.id]);
  const [p, setP] = useState({ name: "", address: "", accessInstructions: "", notes: "", matchTerms: "" });
  useEffect(() => { setP({ name: prop?.name ?? "", address: prop?.address ?? "", accessInstructions: prop?.accessInstructions ?? "", notes: prop?.notes ?? "", matchTerms: csv(prop?.matchTerms ?? []) }); }, [prop?.id]);
  const blankC = { name: "", company: "", role: "", phone: "", email: "", notes: "" };
  const [c, setC] = useState(blankC);
  const blankI = { id: 0, title: "", description: "", ballInCourt: "", status: "open", matchTerms: "" };
  const [it, setIt] = useState(blankI);
  const blankV = { visitDate: today(), title: "", notes: "", people: "" };
  const [v, setV] = useState(blankV);
  const [photoVisit, setPhotoVisit] = useState(""); const [photoCaption, setPhotoCaption] = useState("");
  const [pu, setPu] = useState({ title: "", location: "", notes: "" });
  const [docTitle, setDocTitle] = useState(""); const [docCat, setDocCat] = useState("proposals");
  const canReview = isAdmin || (!!acct && acct.projectManagerId != null && myMemberId === acct.projectManagerId);
  const pmName = (team.data ?? []).find((u) => u.id === acct?.projectManagerId);
  const review = (kind: "item" | "visit" | "punch", id: number) => (approve: boolean, note: string | null) =>
    run(() => m.review.mutateAsync({ accountId: A, propertyId: P, kind, id, approve, note }), approve ? "Saved. The client can see it." : "Saved. Hidden from the client.");
  const [em, setEm] = useState({ to: "", subject: "", body: "" });
  const [site, setSite] = useState({ notes: "", busy: false });
  const onSite = async (files: File[]) => {
    if (!files.length && !site.notes.trim()) return;
    setSite({ ...site, busy: true });
    const ok1 = await run(async () => {
      const visitId = (await m.saveVisit.mutateAsync({ accountId: A, propertyId: P, visitDate: today(), title: "Site visit", notes: site.notes || null, people: me?.name ?? null })).id;
      for (const f of files) {
        await m.uploadPhoto.mutateAsync({ accountId: A, propertyId: P, visitId, caption: null, fileName: f.name || "photo.jpg", mimeType: f.type || undefined, dataBase64: await readB64(f) });
      }
    }, `Saved${files.length ? ` with ${files.length} photo${files.length > 1 ? "s" : ""}` : ""}. The project manager reviews it before the client sees it.`);
    setSite({ notes: ok1 ? "" : site.notes, busy: false });
  };

  return (
    <DashboardLayout>
      <div className="space-y-5 p-4 md:p-6">
        <div>
          <h1 className="text-2xl font-semibold">Client project hubs</h1>
          <p className="text-sm text-muted-foreground">
            Each client property as a project their team can follow: access, people, open items, site visits and photos, punch list, documents, every email and text, and proposals.
            Nothing is sent to the client from here. They only see it once "Visible to client" is on and they've been invited to the portal.
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          {(accounts.data ?? []).map((x) => <Button key={x.id} variant={x.id === acct?.id ? "default" : "outline"} onClick={() => { setAcctId(x.id); setPropId(null); }}>{x.name}</Button>)}
          <Button variant="ghost" onClick={() => run(async () => { const r = await m.saveAccount.mutateAsync({ name: "New client", domains: [], customerIds: [] }); setAcctId(r.id); })}>+ New client</Button>
        </div>

        {acct ? (
          <div className="grid gap-3 rounded-lg border bg-card p-4 md:grid-cols-3">
            <div><Label>Client name</Label><Input value={a.name} onChange={(e) => setA({ ...a, name: e.target.value })} /></div>
            <div><Label>Their email domains (pulls in their emails)</Label><Input value={a.domains} onChange={(e) => setA({ ...a, domains: e.target.value })} placeholder="vizapropertymanagement.com" /></div>
            <div><Label>CRM customer numbers</Label><Input value={a.customers} onChange={(e) => setA({ ...a, customers: e.target.value })} placeholder="136, 137, 479" /></div>
            <div className="flex flex-wrap items-center gap-4 md:col-span-3">
              <Button onClick={() => run(() => m.saveAccount.mutateAsync({ id: A, name: a.name, domains: list(a.domains), customerIds: list(a.customers).map(Number).filter((n) => n > 0) }), "Saved")}>Save client</Button>
              <label className="flex items-center gap-2 text-sm">
                <Switch checked={acct.clientVisible} onCheckedChange={(on) => {
                  if (on && !window.confirm(`Show ${acct.name}'s projects in their portal? Nothing is emailed; they see it next time they sign in.`)) return;
                  run(() => m.setVisible.mutateAsync({ accountId: A, visible: on }));
                }} />
                {acct.clientVisible ? "Visible to client" : "Hidden from client (team only)"}
              </label>
              <label className="flex items-center gap-2 text-sm">
                Project manager
                <select className="rounded-md border bg-background px-2 py-1.5 text-sm" disabled={!isAdmin} value={acct.projectManagerId ?? ""}
                  onChange={(e) => run(() => m.setPm.mutateAsync({ accountId: A, userId: e.target.value ? Number(e.target.value) : null }), "Project manager saved")}>
                  <option value="">None</option>
                  {(team.data ?? []).filter((u) => u.role !== "sales").map((u) => <option key={u.id} value={u.id}>{u.name}{u.status === "invited" ? " (invite not accepted)" : ""}</option>)}
                </select>
              </label>
              <span className="text-xs text-muted-foreground">Nothing reaches the client until {pmName?.name ?? "the project manager"} approves it below.</span>
            </div>
          </div>
        ) : null}

        {acct ? (
          <div className="flex flex-wrap gap-2">
            {acct.properties.map((x) => <Button key={x.id} size="sm" variant={x.id === prop?.id ? "default" : "outline"} onClick={() => setPropId(x.id)}>{x.name}</Button>)}
            <Button size="sm" variant="ghost" onClick={() => run(async () => { const r = await m.saveProperty.mutateAsync({ accountId: A, name: "New property", matchTerms: [] }); setPropId(r.id); })}>+ Add property</Button>
          </div>
        ) : null}

        {acct && prop ? (
          <div className="grid gap-5 2xl:grid-cols-[440px_1fr]">
            <div className="space-y-3">
              <Section title="On site now: photos and notes (works on your phone)" defaultOpen>
                <p className="text-xs text-muted-foreground">Logs today's visit at {prop.name} under your name. The project manager reviews it before the client sees it.</p>
                <Textarea rows={3} placeholder="What you found / did" value={site.notes} onChange={(e) => setSite({ ...site, notes: e.target.value })} />
                <div className="flex flex-wrap gap-2">
                  <label className="inline-flex cursor-pointer items-center rounded-md bg-primary px-3 py-2 text-sm font-medium text-primary-foreground">
                    {site.busy ? "Saving…" : "Take or add photos"}
                    <input type="file" accept="image/*" capture="environment" multiple className="hidden" disabled={site.busy}
                      onChange={async (e) => { const files = [...(e.target.files ?? [])]; e.target.value = ""; await onSite(files); }} />
                  </label>
                  <Button variant="outline" disabled={site.busy || !site.notes.trim()} onClick={() => onSite([])}>Save notes only</Button>
                </div>
              </Section>

              <Section title={`Review for the client (${[...(d?.items ?? []), ...(d?.visits ?? []), ...(d?.punch ?? [])].filter((x) => !x.approvedAt).length} waiting)`} defaultOpen={canReview}>
                {!canReview ? <p className="text-xs text-muted-foreground">Only {pmName?.name ?? "the project manager"} or an admin can approve. You can see what's waiting.</p> : null}
                {(d?.items ?? []).map((x) => <ReviewRow key={`i${x.id}`} label={<span><b>Open item #{x.number}</b> {x.title}</span>} approvedAt={x.approvedAt} approvedBy={x.approvedBy} pmNote={x.pmNote} canReview={canReview} onReview={review("item", x.id)} />)}
                {(d?.visits ?? []).map((x) => <ReviewRow key={`v${x.id}`} label={<span><b>Site visit</b> {x.visitDate} · {x.title} <span className="text-muted-foreground">({x.photos.length} photos)</span></span>} approvedAt={x.approvedAt} approvedBy={x.approvedBy} pmNote={x.pmNote} canReview={canReview} onReview={review("visit", x.id)} />)}
                {(d?.punch ?? []).map((x) => <ReviewRow key={`p${x.id}`} label={<span><b>Punch</b> {x.title}</span>} approvedAt={x.approvedAt} approvedBy={x.approvedBy} pmNote={x.pmNote} canReview={canReview} onReview={review("punch", x.id)} />)}
                {!(d?.items.length || d?.visits.length || d?.punch.length) ? <p className="text-muted-foreground">Nothing to review yet.</p> : null}
              </Section>

              <Section title="Email from this project">
                <p className="text-xs text-muted-foreground">Goes out from {me?.email && /@mechanicalenterprise\.com$/i.test(me.email) ? `${me.email} if it's set up as a "Send mail as" address on sales@, otherwise from sales@` : "sales@"}, with the signature. It and the replies show under Correspondence.</p>
                <Select value={em.to} onChange={(v2) => setEm({ ...em, to: v2 })} options={[["", "Pick someone…"], ...(d?.contacts ?? []).filter((x) => x.email).map((x) => [x.email!, `${x.name}${x.role ? ` (${x.role})` : ""} · ${x.email}`] as [string, string])]} />
                <Input placeholder="Or type an email address" value={em.to} onChange={(e) => setEm({ ...em, to: e.target.value })} />
                <Input placeholder="Subject" value={em.subject} onChange={(e) => setEm({ ...em, subject: e.target.value })} />
                <Textarea rows={5} placeholder="Message (the signature is added for you)" value={em.body} onChange={(e) => setEm({ ...em, body: e.target.value })} />
                <Button size="sm" disabled={m.sendEmail.isPending || !em.to.trim() || !em.subject.trim() || !em.body.trim()} onClick={() => {
                  if (!window.confirm(`Send this email to ${em.to}?`)) return;
                  const c2 = d?.contacts.find((x) => x.email?.toLowerCase() === em.to.trim().toLowerCase());
                  run(async () => { await m.sendEmail.mutateAsync({ accountId: A, propertyId: P, to: em.to.trim(), name: c2?.name ?? null, subject: em.subject, body: em.body }); setEm({ to: "", subject: "", body: "" }); }, "Email sent");
                }}>{m.sendEmail.isPending ? "Sending…" : "Send email"}</Button>
              </Section>

              <Section title="Project details and access">
                <Label>Name</Label><Input value={p.name} onChange={(e) => setP({ ...p, name: e.target.value })} />
                <Label>Address</Label><Input value={p.address} onChange={(e) => setP({ ...p, address: e.target.value })} />
                <Label>Access</Label><Textarea rows={4} value={p.accessInstructions} onChange={(e) => setP({ ...p, accessInstructions: e.target.value })} />
                <Label>Notes</Label><Textarea rows={2} value={p.notes} onChange={(e) => setP({ ...p, notes: e.target.value })} />
                <Label>Words that identify it in emails (comma separated)</Label>
                <Input value={p.matchTerms} onChange={(e) => setP({ ...p, matchTerms: e.target.value })} placeholder="Waldo, 159 2nd" />
                <Button onClick={() => run(() => m.saveProperty.mutateAsync({ id: P, accountId: A, name: p.name, address: p.address || null, accessInstructions: p.accessInstructions || null, notes: p.notes || null, matchTerms: list(p.matchTerms) }), "Project saved")}>Save</Button>
              </Section>

              <Section title={`Directory (${d?.contacts.length ?? 0})`}>
                {(d?.contacts ?? []).map((x) => (
                  <Row key={x.id} onRemove={() => run(() => m.deleteContact.mutateAsync({ accountId: A, propertyId: P, id: x.id }))}>
                    <b>{x.name}</b> <span className="text-muted-foreground">{[x.role, x.company, x.phone].filter(Boolean).join(" · ")}</span>
                  </Row>
                ))}
                <div className="grid grid-cols-2 gap-2">
                  <Input placeholder="Name" value={c.name} onChange={(e) => setC({ ...c, name: e.target.value })} />
                  <Input placeholder="Company" value={c.company} onChange={(e) => setC({ ...c, company: e.target.value })} />
                  <Input placeholder="Role (super, PM…)" value={c.role} onChange={(e) => setC({ ...c, role: e.target.value })} />
                  <Input placeholder="Phone" value={c.phone} onChange={(e) => setC({ ...c, phone: e.target.value })} />
                  <Input placeholder="Email" value={c.email} onChange={(e) => setC({ ...c, email: e.target.value })} />
                  <Input placeholder="Note" value={c.notes} onChange={(e) => setC({ ...c, notes: e.target.value })} />
                </div>
                <Button size="sm" onClick={() => c.name.trim() && run(async () => { await m.saveContact.mutateAsync({ accountId: A, propertyId: P, name: c.name, company: c.company || null, role: c.role || null, phone: c.phone || null, email: c.email || null, notes: c.notes || null }); setC(blankC); })}>Add person</Button>
              </Section>

              <Section title={`Open items (${d?.items.filter((x) => x.status !== "done").length ?? 0} open)`}>
                {(d?.items ?? []).map((x) => (
                  <Row key={x.id} onRemove={() => window.confirm(`Remove item #${x.number}?`) && run(() => m.deleteItem.mutateAsync({ accountId: A, propertyId: P, id: x.id }))}>
                    <button className="text-left hover:underline" onClick={() => setIt({ id: x.id, title: x.title, description: x.description ?? "", ballInCourt: x.ballInCourt ?? "", status: x.status, matchTerms: "" })}>
                      #{x.number} {x.title}
                    </button> <span className="text-muted-foreground">· {x.status}{x.ballInCourt ? ` · ${x.ballInCourt}` : ""}</span>
                  </Row>
                ))}
                <Input placeholder="Item (e.g. Cooling tower pump #2, no flow)" value={it.title} onChange={(e) => setIt({ ...it, title: e.target.value })} />
                <Textarea rows={2} placeholder="Details" value={it.description} onChange={(e) => setIt({ ...it, description: e.target.value })} />
                <div className="grid grid-cols-2 gap-2">
                  <Input placeholder="Ball in court (who owes the next step)" value={it.ballInCourt} onChange={(e) => setIt({ ...it, ballInCourt: e.target.value })} />
                  <Select value={it.status} onChange={(s) => setIt({ ...it, status: s })} options={[["open", "Open"], ["waiting", "Waiting"], ["urgent", "Urgent"], ["done", "Closed"]]} />
                </div>
                <Input placeholder="Words that link its emails (e.g. pump #2, cooling tower)" value={it.matchTerms} onChange={(e) => setIt({ ...it, matchTerms: e.target.value })} />
                <div className="flex gap-2">
                  <Button size="sm" onClick={() => it.title.trim() && run(async () => {
                    await m.saveItem.mutateAsync({ accountId: A, propertyId: P, id: it.id || undefined, title: it.title, description: it.description || null, ballInCourt: it.ballInCourt || null, status: it.status as "open", matchTerms: list(it.matchTerms) });
                    setIt(blankI);
                  }, it.id ? "Item updated" : "Item added")}>{it.id ? "Save item" : "Add item"}</Button>
                  {it.id ? <Button size="sm" variant="ghost" onClick={() => setIt(blankI)}>Cancel</Button> : null}
                </div>
                {it.id ? <p className="text-xs text-muted-foreground">Editing replaces the item's email words; leave blank to keep none.</p> : null}
              </Section>

              <Section title={`Site visits and photos (${d?.visits.length ?? 0})`}>
                {(d?.visits ?? []).map((x) => (
                  <Row key={x.id} onRemove={() => window.confirm("Remove this visit? Its photos stay under Photos.") && run(() => m.deleteVisit.mutateAsync({ accountId: A, propertyId: P, id: x.id }))}>
                    {x.visitDate} · {x.title} <span className="text-muted-foreground">({x.photos.length} photos)</span>
                  </Row>
                ))}
                <div className="grid grid-cols-2 gap-2">
                  <Input type="date" value={v.visitDate} onChange={(e) => setV({ ...v, visitDate: e.target.value })} />
                  <Input placeholder="Who went" value={v.people} onChange={(e) => setV({ ...v, people: e.target.value })} />
                </div>
                <Input placeholder="Visit (e.g. Stairwell pressurization test)" value={v.title} onChange={(e) => setV({ ...v, title: e.target.value })} />
                <Textarea rows={3} placeholder="What we found / did" value={v.notes} onChange={(e) => setV({ ...v, notes: e.target.value })} />
                <Button size="sm" onClick={() => v.title.trim() && run(async () => { await m.saveVisit.mutateAsync({ accountId: A, propertyId: P, visitDate: v.visitDate, title: v.title, notes: v.notes || null, people: v.people || null }); setV(blankV); }, "Visit logged")}>Log visit</Button>
                <div className="mt-2 border-t pt-2">
                  <Label>Add photos (from your phone or computer)</Label>
                  <Select value={photoVisit} onChange={setPhotoVisit} options={[["", "Not tied to a visit"], ...(d?.visits ?? []).map((x) => [String(x.id), `${x.visitDate} · ${x.title}`] as [string, string])]} />
                  <Input className="mt-2" placeholder="Caption (optional)" value={photoCaption} onChange={(e) => setPhotoCaption(e.target.value)} />
                  <Input className="mt-2" type="file" accept="image/*" multiple onChange={async (e) => {
                    const files = [...(e.target.files ?? [])];
                    for (const f of files) {
                      await run(async () => m.uploadPhoto.mutateAsync({ accountId: A, propertyId: P, visitId: photoVisit ? Number(photoVisit) : null, caption: photoCaption || null, fileName: f.name, mimeType: f.type || undefined, dataBase64: await readB64(f) }));
                    }
                    if (files.length) ok(`${files.length} photo${files.length > 1 ? "s" : ""} added`);
                    e.target.value = ""; setPhotoCaption("");
                  }} />
                  {(d?.photos ?? []).length ? (
                    <div className="mt-2 grid grid-cols-4 gap-2">
                      {d!.photos.map((ph) => (
                        <div key={ph.id} className="relative">
                          {ph.url ? <img src={ph.url} alt={ph.caption ?? ""} className="aspect-square w-full rounded object-cover" /> : null}
                          <button className="absolute right-1 top-1 rounded bg-black/60 px-1 text-xs text-white" onClick={() => window.confirm("Remove this photo?") && run(() => m.deletePhoto.mutateAsync({ accountId: A, propertyId: P, id: ph.id }))}>×</button>
                        </div>
                      ))}
                    </div>
                  ) : null}
                </div>
              </Section>

              <Section title={`Punch list (${d?.punch.filter((x) => x.status === "open").length ?? 0} open)`}>
                {(d?.punch ?? []).map((x) => (
                  <Row key={x.id} onRemove={() => run(() => m.deletePunch.mutateAsync({ accountId: A, propertyId: P, id: x.id }))}>
                    <label className="flex items-center gap-2">
                      <input type="checkbox" checked={x.status === "done"} onChange={(e) => run(() => m.savePunch.mutateAsync({ accountId: A, propertyId: P, id: x.id, title: x.title, location: x.location, notes: x.notes, status: e.target.checked ? "done" : "open" }))} />
                      <span className={x.status === "done" ? "line-through text-muted-foreground" : ""}>{x.title}{x.location ? ` · ${x.location}` : ""}</span>
                    </label>
                  </Row>
                ))}
                <div className="grid grid-cols-2 gap-2">
                  <Input placeholder="Punch item" value={pu.title} onChange={(e) => setPu({ ...pu, title: e.target.value })} />
                  <Input placeholder="Location (e.g. boiler room)" value={pu.location} onChange={(e) => setPu({ ...pu, location: e.target.value })} />
                </div>
                <Button size="sm" onClick={() => pu.title.trim() && run(async () => { await m.savePunch.mutateAsync({ accountId: A, propertyId: P, title: pu.title, location: pu.location || null, notes: pu.notes || null, status: "open" }); setPu({ title: "", location: "", notes: "" }); })}>Add to punch list</Button>
              </Section>

              <Section title={`Documents (${d?.documents.length ?? 0})`}>
                {(d?.documents ?? []).filter((x) => x.source === "workspace").map((x) => (
                  <Row key={x.id} onRemove={() => window.confirm(`Remove "${x.title}"?`) && run(() => m.deleteDoc.mutateAsync({ accountId: A, propertyId: P, id: x.id }))}>
                    {x.title} <span className="text-muted-foreground">· {x.category}</span>
                  </Row>
                ))}
                <Input placeholder="Title" value={docTitle} onChange={(e) => setDocTitle(e.target.value)} />
                <Select value={docCat} onChange={setDocCat} options={["proposals", "estimates", "invoices", "reports", "permits", "notices", "insurance", "contracts", "drawings", "vendor forms", "other"].map((x) => [x, x] as [string, string])} />
                <Input type="file" onChange={async (e) => {
                  const f = e.target.files?.[0]; if (!f) return;
                  await run(async () => m.upload.mutateAsync({ accountId: A, propertyId: P, title: docTitle || f.name, category: docCat, fileName: f.name, mimeType: f.type || undefined, dataBase64: await readB64(f) }), "Uploaded");
                  setDocTitle(""); e.target.value = "";
                }} />
              </Section>
            </div>

            <div className="min-w-0">
              <p className="mb-2 text-xs uppercase tracking-wide text-muted-foreground">What the client sees (approved records only)</p>
              {d ? (
                <ProjectHub
                  projects={acct.properties}
                  currentId={P}
                  onSelectProject={setPropId}
                  data={clientSide(d)}
                  clientName={acct.name}
                  onSearch={(q) => m.search.mutateAsync({ accountId: A, q, propertyId: P })}
                  onOpenEstimate={async (e) => {
                    try { await openPdfInNewTab(() => m.estPdf.mutateAsync({ accountId: A, propertyId: P, estimateId: e.id })); } catch (er) { fail(er); }
                  }}
                  onOpenDocument={async (doc) => {
                    try { const r = await m.docUrl.mutateAsync({ accountId: A, propertyId: P, docId: doc.id, source: doc.source }); window.open(r.url, "_blank", "noopener,noreferrer"); } catch (e) { fail(e); }
                  }}
                />
              ) : <p className="text-sm text-muted-foreground">Loading…</p>}
            </div>
          </div>
        ) : null}
      </div>
    </DashboardLayout>
  );
}
