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

export default function ClientWorkspaces() {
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
  };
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
              <Section title="Project details and access" defaultOpen>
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
              <p className="mb-2 text-xs uppercase tracking-wide text-muted-foreground">What the client sees</p>
              {d ? (
                <ProjectHub
                  projects={acct.properties}
                  currentId={P}
                  onSelectProject={setPropId}
                  data={d}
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
