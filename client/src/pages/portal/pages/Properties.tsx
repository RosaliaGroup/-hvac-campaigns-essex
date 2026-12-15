import { useState } from "react";
import { Building2 } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { trpc } from "@/lib/trpc";
import { useToast } from "@/hooks/use-toast";
import { PortalPageHeader, LoadingState, EmptyState } from "../components/common";
import { PropertyView } from "@/components/clientWorkspace/PropertyView";

/** Client workspace: the client's properties with access, contacts, documents and all communication. */
export default function PortalProperties() {
  const list = trpc.portal.workspace.properties.useQuery(undefined, { retry: false });
  const [selected, setSelected] = useState<number | null>(null);
  const props = list.data?.properties ?? [];
  const current = selected ?? props[0]?.id ?? null;
  const detail = trpc.portal.workspace.property.useQuery({ id: current ?? 0 }, { enabled: !!current, retry: false });
  const search = trpc.portal.workspace.search.useMutation();
  const docUrl = trpc.portal.workspace.documentUrl.useMutation();
  const { toast } = useToast();

  if (list.isLoading) return <LoadingState label="Loading your properties…" />;
  if (!props.length) {
    return (
      <div className="space-y-4">
        <PortalPageHeader title="Properties" />
        <EmptyState icon={Building2} title="No properties yet" description="Your properties will show here once our team sets them up." />
      </div>
    );
  }
  return (
    <div className="space-y-4">
      <PortalPageHeader title="Properties" description={list.data?.account?.name ?? undefined} />
      {props.length > 1 ? (
        <div className="flex flex-wrap gap-2">
          {props.map((p) => (
            <button key={p.id} onClick={() => setSelected(p.id)}
              className={`rounded-md border px-3 py-2 text-sm ${p.id === current ? "border-primary bg-primary/5 font-medium" : ""}`}>
              {p.name}
            </button>
          ))}
        </div>
      ) : null}
      {detail.isLoading || !detail.data ? (
        <Card><CardContent className="pt-6"><LoadingState rows={3} /></CardContent></Card>
      ) : (
        <PropertyView
          data={detail.data}
          onSearch={(q) => search.mutateAsync({ q, propertyId: current })}
          onOpenDocument={async (d) => {
            try {
              const r = await docUrl.mutateAsync({ propertyId: current!, docId: d.id, source: d.source });
              window.open(r.url, "_blank", "noopener,noreferrer");
            } catch (e) {
              toast({ variant: "destructive", title: "Download unavailable", description: e instanceof Error ? e.message : "" });
            }
          }}
        />
      )}
    </div>
  );
}
