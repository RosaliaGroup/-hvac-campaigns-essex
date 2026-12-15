import { useMemo, useState } from "react";
import { Search, KeyRound, Phone, Mail, FileText, MessageSquare, Receipt, User, ChevronDown, ChevronUp } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";

/**
 * One property of a client workspace (Ana, Dec 2026): access, site contacts,
 * documents, estimates and every email/text about the property, plus a search
 * box that answers questions from those records. Used by the client portal and
 * by the team's preview, so the team sees exactly what the client sees.
 */
export interface PropertyViewData {
  id: number;
  name: string;
  address: string | null;
  accessInstructions: string | null;
  notes: string | null;
  contacts: { id: number; name: string; role: string | null; phone: string | null; email: string | null; notes: string | null }[];
  documents: { id: number; title: string; category: string; fileName: string | null; createdAt: string; source: "workspace" | "crm" }[];
  estimates: { id: number; docNumber: string | null; docType: string; total: number | null; status: string | null; date: string | null }[];
  messages: { id: number; channel: string; direction: string; from: string | null; to: string | null; subject: string | null; body: string; at: string }[];
}

const day = (s: string | null) => (s ? new Date(s).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "");
const money = (n: number | null) => (n == null ? "" : n.toLocaleString("en-US", { style: "currency", currency: "USD" }));
const who = (s: string | null) => String(s ?? "").replace(/<.*?>/g, "").replace(/"/g, "").trim();

export function PropertyView({
  data,
  ourSide = "Mechanical Enterprise",
  onSearch,
  onOpenDocument,
}: {
  data: PropertyViewData;
  ourSide?: string;
  onSearch: (q: string) => Promise<{ answer: string; sources: number[] }>;
  onOpenDocument: (doc: PropertyViewData["documents"][number]) => void;
}) {
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ answer: string; sources: number[] } | null>(null);
  const [filter, setFilter] = useState("");
  const [open, setOpen] = useState<Record<number, boolean>>({});

  const ask = async () => {
    if (q.trim().length < 2) return;
    setBusy(true);
    try {
      setResult(await onSearch(q.trim()));
    } catch (e) {
      setResult({ answer: e instanceof Error ? e.message : "Search failed.", sources: [] });
    } finally {
      setBusy(false);
    }
  };

  const shown = useMemo(() => {
    const f = filter.trim().toLowerCase();
    const base = result?.sources.length ? data.messages.filter((m) => result.sources.includes(m.id)) : data.messages;
    return f ? data.messages.filter((m) => `${m.subject} ${m.body} ${m.from} ${m.to}`.toLowerCase().includes(f)) : base;
  }, [data.messages, filter, result]);

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-xl font-semibold">{data.name}</h2>
        {data.address ? <p className="text-sm text-muted-foreground">{data.address}</p> : null}
      </div>

      <Card>
        <CardContent className="pt-5">
          <div className="flex gap-2">
            <Input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && ask()}
              placeholder="Ask anything about this property, e.g. who gives access, what was quoted, the pump issue"
              aria-label="Search this property"
            />
            <Button onClick={ask} disabled={busy}>
              <Search className="mr-1 h-4 w-4" /> {busy ? "Searching…" : "Search"}
            </Button>
          </div>
          {result ? (
            <div className="mt-3 rounded-md bg-muted p-3 text-sm whitespace-pre-wrap">
              {result.answer}
              {result.sources.length ? (
                <div className="mt-2 text-xs text-muted-foreground">
                  The messages it used are listed under Communications below.{" "}
                  <button className="underline" onClick={() => setResult(null)}>Show all messages</button>
                </div>
              ) : null}
            </div>
          ) : null}
        </CardContent>
      </Card>

      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader className="pb-2"><CardTitle className="flex items-center gap-2 text-base"><KeyRound className="h-4 w-4" /> Access</CardTitle></CardHeader>
          <CardContent className="text-sm whitespace-pre-wrap">
            {data.accessInstructions || <span className="text-muted-foreground">No access notes yet.</span>}
            {data.notes ? <p className="mt-3 text-muted-foreground">{data.notes}</p> : null}
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2"><CardTitle className="flex items-center gap-2 text-base"><User className="h-4 w-4" /> Contacts</CardTitle></CardHeader>
          <CardContent className="space-y-3 text-sm">
            {data.contacts.length === 0 ? <span className="text-muted-foreground">No contacts yet.</span> : null}
            {data.contacts.map((c) => (
              <div key={c.id}>
                <div className="font-medium">{c.name}{c.role ? <span className="font-normal text-muted-foreground"> · {c.role}</span> : null}</div>
                <div className="flex flex-wrap gap-x-4 text-muted-foreground">
                  {c.phone ? <a className="flex items-center gap-1 hover:underline" href={`tel:${c.phone.replace(/[^\d+]/g, "")}`}><Phone className="h-3 w-3" />{c.phone}</a> : null}
                  {c.email ? <a className="flex items-center gap-1 hover:underline" href={`mailto:${c.email}`}><Mail className="h-3 w-3" />{c.email}</a> : null}
                </div>
                {c.notes ? <div className="text-xs text-muted-foreground">{c.notes}</div> : null}
              </div>
            ))}
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader className="pb-2"><CardTitle className="flex items-center gap-2 text-base"><FileText className="h-4 w-4" /> Documents</CardTitle></CardHeader>
          <CardContent className="space-y-2 text-sm">
            {data.documents.length === 0 ? <span className="text-muted-foreground">No documents yet.</span> : null}
            {data.documents.map((d) => (
              <button key={`${d.source}-${d.id}`} className="flex w-full items-center justify-between rounded px-2 py-1 text-left hover:bg-muted" onClick={() => onOpenDocument(d)}>
                <span>{d.title}</span>
                <span className="text-xs text-muted-foreground">{d.category} · {day(d.createdAt)}</span>
              </button>
            ))}
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2"><CardTitle className="flex items-center gap-2 text-base"><Receipt className="h-4 w-4" /> Estimates and proposals</CardTitle></CardHeader>
          <CardContent className="space-y-2 text-sm">
            {data.estimates.length === 0 ? <span className="text-muted-foreground">None yet.</span> : null}
            {data.estimates.map((e) => (
              <div key={e.id} className="flex items-center justify-between">
                <span>{e.docType === "invoice" ? "Invoice" : "Estimate"} #{e.docNumber ?? "-"}</span>
                <span className="text-muted-foreground">{money(e.total)} {e.status ? <Badge variant="outline" className="ml-1">{e.status}</Badge> : null} {day(e.date)}</span>
              </div>
            ))}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="flex items-center gap-2 text-base"><MessageSquare className="h-4 w-4" /> Communications ({data.messages.length})</CardTitle>
          <Input className="mt-2" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Find a word in the emails and texts" aria-label="Filter communications" />
        </CardHeader>
        <CardContent className="space-y-2">
          {shown.length === 0 ? <p className="text-sm text-muted-foreground">No messages found.</p> : null}
          {shown.map((m) => {
            const isOpen = !!open[m.id];
            return (
              <div key={m.id} className="rounded-md border p-3 text-sm">
                <button className="flex w-full items-start justify-between gap-3 text-left" onClick={() => setOpen({ ...open, [m.id]: !isOpen })}>
                  <div>
                    <div className="font-medium">{m.subject || (m.channel === "sms" ? "Text message" : "(no subject)")}</div>
                    <div className="text-xs text-muted-foreground">
                      {day(m.at)} · {m.channel === "sms" ? "Text" : "Email"} · {m.direction === "outbound" ? `${ourSide} to ${who(m.to)}` : `${who(m.from)} to ${ourSide}`}
                    </div>
                  </div>
                  {isOpen ? <ChevronUp className="h-4 w-4 shrink-0" /> : <ChevronDown className="h-4 w-4 shrink-0" />}
                </button>
                <div className={`mt-2 whitespace-pre-wrap text-muted-foreground ${isOpen ? "" : "line-clamp-2"}`}>{m.body}</div>
              </div>
            );
          })}
        </CardContent>
      </Card>
    </div>
  );
}
