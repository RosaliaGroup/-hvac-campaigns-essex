import { useEffect, useState } from "react";
import DashboardLayout from "@/components/DashboardLayout";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { trpc } from "@/lib/trpc";
import { useToast } from "@/hooks/use-toast";
import { PropertyView } from "@/components/clientWorkspace/PropertyView";

/**
 * Client workspaces, team side (Ana, Dec 2026). Set up a client's properties,
 * access, site contacts and documents, and preview exactly what the client will
 * see in the portal. Nothing here sends anything: the client sees it only after
 * "Visible to client" is on AND they have been invited to the portal.
 */
const csv = (a: string[]) => a.join(", ");
const list = (s: string) => s.split(",").map((x) => x.trim()).filter(Boolean);
const readB64 = (f: File) =>
  new Promise<string>((res, rej) => {
    const r = new FileReader();
    r.onload = () => { const s = String(r.result ?? ""); res(s.slice(s.indexOf(",") + 1)); };
    r.onerror = () => rej(new Error("Could not read the file."));
    r.readAsDataURL(f);
  });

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

  const saveAccount = trpc.clientWorkspaces.saveAccount.useMutation();
  const setVisible = trpc.clientWorkspaces.setClientVisible.useMutation();
  const saveProperty = trpc.clientWorkspaces.saveProperty.useMutation();
  const saveContact = trpc.clientWorkspaces.saveContact.useMutation();
  const deleteContact = trpc.clientWorkspaces.deleteContact.useMutation();
  const upload = trpc.clientWorkspaces.uploadDocument.useMutation();
  const deleteDoc = trpc.clientWorkspaces.deleteDocument.useMutation();
  const search = trpc.clientWorkspaces.search.useMutation();
  const docUrl = trpc.clientWorkspaces.documentUrl.useMutation();
  const preview = trpc.clientWorkspaces.property.useQuery(
    { accountId: acct?.id ?? 0, propertyId: prop?.id ?? 0 },
    { enabled: !!acct && !!prop },
  );

  // Account form
  const [aName, setAName] = useState(""); const [aDomains, setADomains] = useState(""); const [aCust, setACust] = useState("");
  useEffect(() => { setAName(acct?.name ?? ""); setADomains(csv(acct?.domains ?? [])); setACust(csv((acct?.customerIds ?? []).map(String))); }, [acct?.id]);
  // Property form
  const [p, setP] = useState({ name: "", address: "", accessInstructions: "", notes: "", matchTerms: "" });
  useEffect(() => {
    setP({ name: prop?.name ?? "", address: prop?.address ?? "", accessInstructions: prop?.accessInstructions ?? "", notes: prop?.notes ?? "", matchTerms: csv(prop?.matchTerms ?? []) });
  }, [prop?.id]);
  const [c, setC] = useState({ name: "", role: "", phone: "", email: "", notes: "" });
  const [docTitle, setDocTitle] = useState(""); const [docCat, setDocCat] = useState("other");

  return (
    <DashboardLayout>
      <div className="space-y-6 p-4 md:p-6">
        <div>
          <h1 className="text-2xl font-semibold">Client workspaces</h1>
          <p className="text-sm text-muted-foreground">
            What a client sees for each of their properties: access, contacts, documents, estimates and every email and text.
            Nothing is sent to the client from here. They only see it once "Visible to client" is on and they've been invited to the portal.
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          {(accounts.data ?? []).map((a) => (
            <Button key={a.id} variant={a.id === acct?.id ? "default" : "outline"} onClick={() => { setAcctId(a.id); setPropId(null); }}>{a.name}</Button>
          ))}
          <Button variant="ghost" onClick={async () => {
            try { const r = await saveAccount.mutateAsync({ name: "New client", domains: [], customerIds: [] }); await refresh(); setAcctId(r.id); } catch (e) { fail(e); }
          }}>+ New client</Button>
        </div>

        {acct ? (
          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-base">Client account</CardTitle></CardHeader>
            <CardContent className="grid gap-3 md:grid-cols-3">
              <div><Label>Name</Label><Input value={aName} onChange={(e) => setAName(e.target.value)} /></div>
              <div><Label>Email domains (their emails show up)</Label><Input value={aDomains} onChange={(e) => setADomains(e.target.value)} placeholder="vizapropertymanagement.com" /></div>
              <div><Label>CRM customer numbers (comma separated)</Label><Input value={aCust} onChange={(e) => setACust(e.target.value)} placeholder="136, 137, 479" /></div>
              <div className="flex items-center gap-3 md:col-span-3">
                <Button onClick={async () => {
                  try { await saveAccount.mutateAsync({ id: acct.id, name: aName, domains: list(aDomains), customerIds: list(aCust).map(Number).filter((n) => n > 0) }); await refresh(); ok("Saved"); } catch (e) { fail(e); }
                }}>Save account</Button>
                <div className="flex items-center gap-2">
                  <Switch checked={acct.clientVisible} onCheckedChange={async (v) => {
                    if (v && !window.confirm(`Make ${acct.name}'s properties visible in their portal? Nothing is emailed; they see it next time they sign in.`)) return;
                    try { await setVisible.mutateAsync({ accountId: acct.id, visible: v }); await refresh(); } catch (e) { fail(e); }
                  }} />
                  <span className="text-sm">{acct.clientVisible ? "Visible to client" : "Hidden from client (team only)"}</span>
                </div>
              </div>
            </CardContent>
          </Card>
        ) : null}

        {acct ? (
          <div className="flex flex-wrap gap-2">
            {acct.properties.map((x) => (
              <Button key={x.id} size="sm" variant={x.id === prop?.id ? "default" : "outline"} onClick={() => setPropId(x.id)}>{x.name}</Button>
            ))}
            <Button size="sm" variant="ghost" onClick={async () => {
              try { const r = await saveProperty.mutateAsync({ accountId: acct.id, name: "New property", matchTerms: [] }); await refresh(); setPropId(r.id); } catch (e) { fail(e); }
            }}>+ Add property</Button>
          </div>
        ) : null}

        {acct && prop ? (
          <div className="grid gap-6 xl:grid-cols-[420px_1fr]">
            <div className="space-y-4">
              <Card>
                <CardHeader className="pb-2"><CardTitle className="text-base">Property</CardTitle></CardHeader>
                <CardContent className="space-y-2">
                  <Label>Name</Label><Input value={p.name} onChange={(e) => setP({ ...p, name: e.target.value })} />
                  <Label>Address</Label><Input value={p.address} onChange={(e) => setP({ ...p, address: e.target.value })} />
                  <Label>Access</Label><Textarea rows={4} value={p.accessInstructions} onChange={(e) => setP({ ...p, accessInstructions: e.target.value })} />
                  <Label>Notes</Label><Textarea rows={3} value={p.notes} onChange={(e) => setP({ ...p, notes: e.target.value })} />
                  <Label>Words that identify it in emails (comma separated)</Label>
                  <Input value={p.matchTerms} onChange={(e) => setP({ ...p, matchTerms: e.target.value })} placeholder="Waldo, 159 2nd" />
                  <Button onClick={async () => {
                    try { await saveProperty.mutateAsync({ id: prop.id, accountId: acct.id, name: p.name, address: p.address || null, accessInstructions: p.accessInstructions || null, notes: p.notes || null, matchTerms: list(p.matchTerms) }); await refresh(); ok("Property saved"); } catch (e) { fail(e); }
                  }}>Save property</Button>
                </CardContent>
              </Card>

              <Card>
                <CardHeader className="pb-2"><CardTitle className="text-base">Contacts</CardTitle></CardHeader>
                <CardContent className="space-y-2">
                  {(preview.data?.contacts ?? []).map((x) => (
                    <div key={x.id} className="flex items-center justify-between text-sm">
                      <span>{x.name}{x.role ? ` · ${x.role}` : ""}{x.phone ? ` · ${x.phone}` : ""}</span>
                      <Button size="sm" variant="ghost" onClick={async () => { try { await deleteContact.mutateAsync({ accountId: acct.id, propertyId: prop.id, id: x.id }); await refresh(); } catch (e) { fail(e); } }}>Remove</Button>
                    </div>
                  ))}
                  <div className="grid grid-cols-2 gap-2">
                    <Input placeholder="Name" value={c.name} onChange={(e) => setC({ ...c, name: e.target.value })} />
                    <Input placeholder="Role (super, PM…)" value={c.role} onChange={(e) => setC({ ...c, role: e.target.value })} />
                    <Input placeholder="Phone" value={c.phone} onChange={(e) => setC({ ...c, phone: e.target.value })} />
                    <Input placeholder="Email" value={c.email} onChange={(e) => setC({ ...c, email: e.target.value })} />
                  </div>
                  <Input placeholder="Note" value={c.notes} onChange={(e) => setC({ ...c, notes: e.target.value })} />
                  <Button size="sm" onClick={async () => {
                    if (!c.name.trim()) return;
                    try { await saveContact.mutateAsync({ accountId: acct.id, propertyId: prop.id, name: c.name, role: c.role || null, phone: c.phone || null, email: c.email || null, notes: c.notes || null }); setC({ name: "", role: "", phone: "", email: "", notes: "" }); await refresh(); } catch (e) { fail(e); }
                  }}>Add contact</Button>
                </CardContent>
              </Card>

              <Card>
                <CardHeader className="pb-2"><CardTitle className="text-base">Documents</CardTitle></CardHeader>
                <CardContent className="space-y-2">
                  {(preview.data?.documents ?? []).filter((d) => d.source === "workspace").map((d) => (
                    <div key={d.id} className="flex items-center justify-between text-sm">
                      <span>{d.title}</span>
                      <Button size="sm" variant="ghost" onClick={async () => { if (!window.confirm(`Remove "${d.title}"?`)) return; try { await deleteDoc.mutateAsync({ accountId: acct.id, propertyId: prop.id, id: d.id }); await refresh(); } catch (e) { fail(e); } }}>Remove</Button>
                    </div>
                  ))}
                  <Input placeholder="Title" value={docTitle} onChange={(e) => setDocTitle(e.target.value)} />
                  <select className="w-full rounded-md border bg-background px-2 py-2 text-sm" value={docCat} onChange={(e) => setDocCat(e.target.value)}>
                    {["proposal", "estimate", "invoice", "permit", "report", "contract", "photo", "notice", "insurance", "other"].map((x) => <option key={x} value={x}>{x}</option>)}
                  </select>
                  <Input type="file" onChange={async (e) => {
                    const f = e.target.files?.[0]; if (!f) return;
                    try {
                      await upload.mutateAsync({ accountId: acct.id, propertyId: prop.id, title: docTitle || f.name, category: docCat as never, fileName: f.name, mimeType: f.type || undefined, dataBase64: await readB64(f) });
                      setDocTitle(""); e.target.value = ""; await refresh(); ok("Uploaded");
                    } catch (er) { fail(er); }
                  }} />
                </CardContent>
              </Card>
            </div>

            <div>
              <p className="mb-2 text-xs uppercase tracking-wide text-muted-foreground">What the client sees</p>
              {preview.data ? (
                <PropertyView
                  data={preview.data}
                  onSearch={(q) => search.mutateAsync({ accountId: acct.id, q, propertyId: prop.id })}
                  onOpenDocument={async (d) => {
                    try { const r = await docUrl.mutateAsync({ accountId: acct.id, propertyId: prop.id, docId: d.id, source: d.source }); window.open(r.url, "_blank", "noopener,noreferrer"); } catch (e) { fail(e); }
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
