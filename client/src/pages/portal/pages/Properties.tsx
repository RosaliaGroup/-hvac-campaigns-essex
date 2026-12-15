import { useEffect, useState } from "react";
import { Building2 } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { trpc } from "@/lib/trpc";
import { useToast } from "@/hooks/use-toast";
import { PortalPageHeader, LoadingState, EmptyState } from "../components/common";
import { ProjectHub } from "@/components/clientWorkspace/ProjectHub";
import { openPdfInNewTab } from "@/components/clientWorkspace/openPdf";

const readB64 = (f: File) =>
  new Promise<string>((res, rej) => {
    const r = new FileReader();
    r.onload = () => { const s = String(r.result ?? ""); res(s.slice(s.indexOf(",") + 1)); };
    r.onerror = () => rej(new Error("Could not read the file."));
    r.readAsDataURL(f);
  });

/** Client project hub: each property as a project (home, directory, open items, visits, punch list, documents, photos, correspondence, proposals). */
export default function PortalProperties() {
  useEffect(() => { document.title = "Your projects | Mechanical Enterprise"; }, []);
  const list = trpc.portal.workspace.properties.useQuery(undefined, { retry: false });
  const [selected, setSelected] = useState<number | null>(null);
  const props = list.data?.properties ?? [];
  const current = selected ?? props[0]?.id ?? null;
  const detail = trpc.portal.workspace.property.useQuery({ id: current ?? 0 }, { enabled: !!current, retry: false });
  const utils = trpc.useUtils();
  const search = trpc.portal.workspace.search.useMutation();
  const docUrl = trpc.portal.workspace.documentUrl.useMutation();
  const upload = trpc.portal.workspace.uploadDocument.useMutation();
  const estPdf = trpc.portal.workspace.estimatePdf.useMutation();
  const { toast } = useToast();

  if (list.isLoading) return <LoadingState label="Loading your projects…" />;
  if (!props.length) {
    return (
      <div className="space-y-4">
        <PortalPageHeader title="Projects" />
        <EmptyState icon={Building2} title="No projects yet" description="Your properties will show here once our team sets them up." />
      </div>
    );
  }
  return (
    <div className="space-y-4">
      <PortalPageHeader title="Projects" description={list.data?.account?.name ?? undefined} />
      {detail.isLoading || !detail.data ? (
        <Card><CardContent className="pt-6"><LoadingState rows={3} /></CardContent></Card>
      ) : (
        <ProjectHub
          projects={props}
          currentId={current!}
          onSelectProject={setSelected}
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
          onOpenEstimate={async (e) => {
            try {
              await openPdfInNewTab(() => estPdf.mutateAsync({ propertyId: current!, estimateId: e.id }));
            } catch (er) {
              toast({ variant: "destructive", title: "PDF unavailable", description: er instanceof Error ? er.message : "" });
            }
          }}
          onUploadDocument={async (f) => {
            if (f.size > 15 * 1024 * 1024) { toast({ variant: "destructive", title: "File too large", description: "Files must be 15 MB or smaller." }); return; }
            try {
              await upload.mutateAsync({ propertyId: current!, title: f.name, fileName: f.name, mimeType: f.type || undefined, dataBase64: await readB64(f) });
              await utils.portal.workspace.property.invalidate();
              toast({ title: "Uploaded", description: f.name });
            } catch (e) {
              toast({ variant: "destructive", title: "Upload failed", description: e instanceof Error ? e.message : "" });
            }
          }}
        />
      )}
    </div>
  );
}
