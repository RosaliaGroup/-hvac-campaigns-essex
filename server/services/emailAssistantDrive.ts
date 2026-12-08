/**
 * Email assistant → Google Drive filing (Ana, 2026-12-03: "create folder on drive",
 * "save relevant docs to projects e.g. COI").
 *
 * For an email tied to a bid, files its drawings and photos in the team's Drive
 * structure and links them on the bid:
 *
 *   Projects 2026 › Commercial|Residential › <Client> › <Job address>
 *       › Drawings › Architectural | Mechanical
 *       › Site Photos
 *
 * Existing client and job folders (often made by Dan the same day) are reused,
 * and a file already in the job folder (same name or same size) is not uploaded
 * again. Shared Dropbox and OneDrive/SharePoint drawing links are downloaded
 * (zipped folders unpacked) and filed the same way (Ana, Dec 8); a link that needs
 * a sign-in, or any other host, is linked on the bid as-is. Needs the Drive scope
 * on the CRM Google connection.
 */
import { eq } from "drizzle-orm";
import { unzipSync } from "fflate";
import { opportunityDocuments } from "../../drizzle/schema";
import { googleCalendarProvider } from "../integrations/google/calendar";
import type { getDb } from "../db";

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

export const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive";
/** "Projects 2026 › Commercial" in the sales@ Drive (owner: Dan). Override with DRIVE_COMMERCIAL_FOLDER_ID. */
const COMMERCIAL_FOLDER_ID = process.env.DRIVE_COMMERCIAL_FOLDER_ID || "1xaEktQI_DAlq2MrtHzLIs1oeQ4zlhgO9";
const FOLDER_MIME = "application/vnd.google-apps.folder";
const MAX_UPLOAD_BYTES = 40 * 1024 * 1024;

export type DriveFile = { id: string; name: string; mimeType: string; size?: string; webViewLink?: string };
export type Attachment = { messageId: string; attachmentId: string; filename: string; mimeType: string; size: number };

// ─── Pure helpers (tested) ──────────────────────────────────────────────────────
const words = (v: string) =>
  v.toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9 ]/g, " ")
    .split(/\s+/).filter(w => w && !["inc", "llc", "corp", "co", "ltd", "the", "services", "service", "group", "company"].includes(w));

/** "Atlantic Construction Services INC" matches the folder "Atlantic Construction". */
export function sameClient(folderName: string, clientName: string) {
  const a = words(folderName), b = words(clientName);
  if (!a.length || !b.length) return false;
  const [shorter, longer] = a.length <= b.length ? [a, b] : [b, a];
  return shorter.every(w => longer.includes(w));
}

/** Folder "255 E 77th St New York, NY 10075" matches job address "255 East 77th St, New York". */
export function sameAddress(folderName: string, address: string) {
  const strip = (v: string) => v.toLowerCase().replace(/[.,#]/g, " ").split(/\s+/)
    .filter(t => t && !["e", "w", "n", "s", "east", "west", "north", "south"].includes(t));
  const f = strip(folderName), a = strip(address);
  const number = a.find(t => /^\d+[a-z]?$/.test(t));
  if (!number || !f.includes(number)) return false;
  const street = a[a.indexOf(number) + 1];
  return !street || f.includes(street);
}

export function folderSafe(name: string) {
  return name.replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 120);
}
export const clientFolderName = (name: string) =>
  folderSafe(name.replace(/\b(inc|llc|corp|ltd)\.?$/i, "").trim()) || "Client";

export type Destination =
  | "mechanical" | "architectural" | "photos" | "insurance" | "contracts" | "estimates"
  | "invoices" | "submittals" | "documents" | "skip";

/** Subfolder path inside the job (or client) folder, and the bid document category. */
export const DESTINATIONS: Record<Exclude<Destination, "skip">, { path: string[]; docCategory: string | null }> = {
  mechanical: { path: ["Drawings", "Mechanical"], docCategory: "drawings" },
  architectural: { path: ["Drawings", "Architectural"], docCategory: "plans" },
  photos: { path: ["Site Photos"], docCategory: null },
  insurance: { path: ["Insurance & COI"], docCategory: "miscellaneous" },
  contracts: { path: ["Contracts"], docCategory: "contract" },
  estimates: { path: ["Estimates"], docCategory: "estimate" },
  invoices: { path: ["Invoices"], docCategory: "miscellaneous" },
  submittals: { path: ["Submittals"], docCategory: "submittals" },
  documents: { path: ["Documents"], docCategory: "miscellaneous" },
};

/**
 * Where an attachment goes, from its name, type and the email's category.
 * Tiny inline images (logos, signatures) and calendar invites are skipped.
 */
export function destinationFor(a: { filename: string; mimeType: string; size: number }, emailCategory = ""): Destination {
  const name = a.filename.toLowerCase();
  if (a.mimeType.startsWith("image/")) {
    if (a.size < 60_000 || /^(image0{2,}\d|outlook|logo|signature)/.test(name)) return "skip";
    return "photos";
  }
  const isDoc = /\.(pdf|dwg|dxf|zip|rvt|xlsx?|docx?|csv)$/.test(name) || a.mimeType === "application/pdf";
  if (!isDoc) return "skip";
  if (/\bcoi\b|\bcert\b|certificate|acord|insurance|\bw-?9\b|workers?.?comp|indemn|endorsement|additional insured/.test(name)) return "insurance";
  if (/contract|agreement|subcontract|purchase.?order|\bpo[ #-]?\d|change.?order|\bco[ #-]?\d/.test(name)) return "contracts";
  if (/invoice|receipt|payment|statement/.test(name)) return "invoices";
  if (/estimate|proposal|quote|quotation|bid.?form/.test(name)) return "estimates";
  if (/submittal|cut.?sheet|spec(ification)?s?\b|data.?sheet|brochure/.test(name)) return "submittals";
  if (/\bmep\b|mech|hvac|(^|[^a-z])m-?\d|mechanical/.test(name)) return "mechanical";
  if (emailCategory === "insurance_compliance") return "insurance";
  if (emailCategory === "invoice_payment") return "invoices";
  if (/\.(dwg|dxf|rvt)$/.test(name) || /drawing|plan|bid.?set|arch|sheet|^a-?\d|permit.?set|layout/.test(name)) return "architectural";
  if (emailCategory === "new_bid") return "architectural";
  return "documents";
}

const LINK_HOSTS = /^(?:[\w-]+\.)*(?:1drv\.ms|onedrive\.live\.com|sharepoint\.com|dropbox\.com|wetransfer\.com|we\.tl|box\.com|drive\.google\.com|docs\.google\.com|procore\.com|buildingconnected\.com|smartsheet\.com)$/i;
/** Drawing links in an email body (shared files we link, never download). */
export function drawingLinks(body: string) {
  const out = new Set<string>();
  for (const match of Array.from(body.matchAll(/https?:\/\/[^\s<>"')\]]+/g))) {
    try {
      const url = new URL(match[0].replace(/[.,;]+$/, ""));
      if (LINK_HOSTS.test(url.hostname)) out.add(url.toString());
    } catch { /* ignore */ }
  }
  return Array.from(out).slice(0, 10);
}

// ─── Drive API ─────────────────────────────────────────────────────────────────
async function token() {
  return (await googleCalendarProvider.getValidAccessToken()).accessToken;
}
async function drive(path: string, init: RequestInit = {}) {
  const res = await fetch(`https://www.googleapis.com/drive/v3/${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${await token()}`, "Content-Type": "application/json", ...(init.headers ?? {}) },
    signal: AbortSignal.timeout(30000),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(`Drive ${path.split("?")[0]} failed (${res.status}) ${detail.slice(0, 200)}`);
  }
  return res.json();
}
const q = (v: string) => v.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
const ALL = "supportsAllDrives=true&includeItemsFromAllDrives=true";

async function children(parentId: string, foldersOnly = false): Promise<DriveFile[]> {
  const query = `'${q(parentId)}' in parents and trashed = false${foldersOnly ? ` and mimeType = '${FOLDER_MIME}'` : ""}`;
  const out: DriveFile[] = [];
  let pageToken = "";
  do {
    const r = await drive(`files?q=${encodeURIComponent(query)}&fields=${encodeURIComponent("nextPageToken,files(id,name,mimeType,size,webViewLink)")}&pageSize=200&${ALL}${pageToken ? `&pageToken=${pageToken}` : ""}`);
    out.push(...(r.files ?? []));
    pageToken = r.nextPageToken ?? "";
  } while (pageToken && out.length < 2000);
  return out;
}
async function createFolder(parentId: string, name: string): Promise<DriveFile> {
  return drive(`files?${ALL}&fields=id,name,mimeType,webViewLink`, {
    method: "POST",
    body: JSON.stringify({ name: folderSafe(name), mimeType: FOLDER_MIME, parents: [parentId] }),
  });
}
async function ensureFolder(parentId: string, name: string, match?: (f: DriveFile) => boolean) {
  const kids = await children(parentId, true);
  const found = kids.find(match ?? (f => f.name.trim().toLowerCase() === name.trim().toLowerCase()));
  return found ? { folder: found, created: false } : { folder: await createFolder(parentId, name), created: true };
}
async function allFilesUnder(folderId: string, depth = 0): Promise<DriveFile[]> {
  const kids = await children(folderId);
  const files = kids.filter(k => k.mimeType !== FOLDER_MIME);
  if (depth < 3) for (const f of kids.filter(k => k.mimeType === FOLDER_MIME)) files.push(...(await allFilesUnder(f.id, depth + 1)));
  return files;
}

async function uploadFile(parentId: string, name: string, mimeType: string, data: Buffer): Promise<DriveFile> {
  const start = await fetch(`https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&${ALL}&fields=id,name,mimeType,size,webViewLink`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${await token()}`,
      "Content-Type": "application/json; charset=UTF-8",
      "X-Upload-Content-Type": mimeType,
      "X-Upload-Content-Length": String(data.length),
    },
    body: JSON.stringify({ name: folderSafe(name) || "attachment", parents: [parentId] }),
    signal: AbortSignal.timeout(30000),
  });
  const location = start.headers.get("location");
  if (!start.ok || !location) throw new Error(`Drive upload start failed (${start.status})`);
  const put = await fetch(location, {
    method: "PUT",
    headers: { "Content-Type": mimeType, "Content-Length": String(data.length) },
    body: new Uint8Array(data),
    signal: AbortSignal.timeout(180000),
  });
  if (!put.ok) throw new Error(`Drive upload failed (${put.status})`);
  return put.json();
}

// ─── Gmail attachments ──────────────────────────────────────────────────────────
type Part = { filename?: string; mimeType?: string; body?: { attachmentId?: string; size?: number }; parts?: Part[] };
async function gmail(path: string) {
  const res = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/${path}`, {
    headers: { Authorization: `Bearer ${await token()}` },
    signal: AbortSignal.timeout(60000),
  });
  if (!res.ok) throw new Error(`Gmail ${path.split("?")[0]} failed (${res.status})`);
  return res.json();
}
export async function messageAttachments(messageId: string): Promise<Attachment[]> {
  const msg = await gmail(`messages/${encodeURIComponent(messageId)}?format=full`);
  const out: Attachment[] = [];
  const walk = (p?: Part) => {
    if (!p) return;
    if (p.filename && p.body?.attachmentId)
      out.push({ messageId, attachmentId: p.body.attachmentId, filename: p.filename, mimeType: p.mimeType ?? "application/octet-stream", size: p.body.size ?? 0 });
    (p.parts ?? []).forEach(walk);
  };
  walk(msg.payload);
  return out;
}
async function attachmentBytes(a: Attachment) {
  const r = await gmail(`messages/${encodeURIComponent(a.messageId)}/attachments/${encodeURIComponent(a.attachmentId)}`);
  return Buffer.from(String(r.data ?? ""), "base64url");
}


// ─── Shared-link downloads (Dropbox, OneDrive/SharePoint) ─────────────────────────
const MAX_LINK_BYTES = 100 * 1024 * 1024;
const DRAWING_EXT = /\.(pdf|dwg|dxf|rvt|zip|xlsx?|docx?|png|jpe?g)$/i;
export type DownloadedFile = { filename: string; mimeType: string; size: number; data: Buffer; source: string };

/** Direct-download URL for a shared link, or null when we can't fetch that host. */
export function directDownloadUrl(raw: string): string | null {
  let url: URL;
  try { url = new URL(raw); } catch { return null; }
  const host = url.hostname.toLowerCase();
  if (host.endsWith("dropbox.com")) {
    url.searchParams.set("dl", "1");
    return url.toString();
  }
  if (host.endsWith("sharepoint.com")) {
    url.searchParams.set("download", "1");
    return url.toString();
  }
  if (host === "1drv.ms" || host.endsWith("onedrive.live.com")) {
    const id = "u!" + Buffer.from(raw).toString("base64").replace(/=+$/, "").replace(/\//g, "_").replace(/\+/g, "-");
    return `https://api.onedrive.com/v1.0/shares/${id}/root/content`;
  }
  return null;
}

const mimeFor = (name: string) => {
  const ext = name.toLowerCase().split(".").pop() ?? "";
  return ({ pdf: "application/pdf", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", zip: "application/zip",
    dwg: "application/acad", dxf: "application/dxf", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    xls: "application/vnd.ms-excel", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    doc: "application/msword" } as Record<string, string>)[ext] ?? "application/octet-stream";
};

/** Unpack a zip (a Dropbox folder download) into its drawing files. */
export function unzipDrawings(data: Uint8Array, source: string): DownloadedFile[] {
  const entries = unzipSync(data, { filter: f => !f.name.endsWith("/") && !/(^|\/)(__MACOSX|\.)/.test(f.name) && DRAWING_EXT.test(f.name) && !/\.zip$/i.test(f.name) });
  return Object.entries(entries).map(([path, bytes]) => {
    const filename = path.split("/").pop() || path;
    return { filename, mimeType: mimeFor(filename), size: bytes.length, data: Buffer.from(bytes), source };
  });
}

const filenameFrom = (disposition: string | null, url: string) => {
  const star = disposition?.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
  const plain = disposition?.match(/filename="?([^";]+)"?/i)?.[1];
  const name = star ? decodeURIComponent(star) : plain;
  if (name) return name.trim();
  try { return decodeURIComponent(new URL(url).pathname.split("/").filter(Boolean).pop() ?? "drawings"); } catch { return "drawings"; }
};

/**
 * Download one shared link. Returns [] when the host isn't supported or the link
 * answers with a web page (sign-in wall, expired link) instead of a file.
 */
export async function downloadSharedLink(raw: string): Promise<DownloadedFile[]> {
  const direct = directDownloadUrl(raw);
  if (!direct) return [];
  const res = await fetch(direct, { redirect: "follow", signal: AbortSignal.timeout(180000) });
  if (!res.ok) return [];
  const type = (res.headers.get("content-type") ?? "").toLowerCase();
  if (type.includes("text/html")) return [];
  const length = Number(res.headers.get("content-length") ?? 0);
  if (length > MAX_LINK_BYTES) throw new Error(`shared folder is too large to copy (${Math.round(length / 1048576)} MB)`);
  const data = Buffer.from(await res.arrayBuffer());
  if (data.length > MAX_LINK_BYTES) throw new Error(`shared folder is too large to copy (${Math.round(data.length / 1048576)} MB)`);
  const name = filenameFrom(res.headers.get("content-disposition"), raw);
  const isZip = type.includes("zip") || /\.zip$/i.test(name) || (data[0] === 0x50 && data[1] === 0x4b);
  if (isZip) return unzipDrawings(data, raw);
  return [{ filename: name, mimeType: type.split(";")[0] || mimeFor(name), size: data.length, data, source: raw }];
}

// ─── Main entry ─────────────────────────────────────────────────────────────────
export type FilingResult = {
  folderUrl: string | null;
  createdFolders: string[];
  uploaded: string[];
  alreadyThere: string[];
  linked: number;
  skipped: string[];
};

export async function hasDriveAccess() {
  const conn = await googleCalendarProvider.getConnection();
  return Boolean(conn?.scope?.split(" ").includes(DRIVE_SCOPE));
}

export async function fileBidDocuments(input: {
  db: Db;
  /** Null = no job: file at the client level (e.g. a general COI for a GC). */
  opportunityId: number | null;
  recordType: "commercial" | "residential";
  clientName: string;
  jobAddress: string | null;
  emailCategory: string;
  messageIds: string[];
  bodies: string[];
  linkDocument: (doc: { category: string; url: string; fileName: string; mimeType?: string | null; sizeBytes?: number | null; notes?: string }) => Promise<unknown>;
}): Promise<FilingResult> {
  const result: FilingResult = { folderUrl: null, createdFolders: [], uploaded: [], alreadyThere: [], linked: 0, skipped: [] };

  // Gather attachments first: no Drive folders for an email with nothing to file.
  const attachments: Attachment[] = [];
  for (const id of input.messageIds) attachments.push(...(await messageAttachments(id)));
  const wanted = attachments
    .map(a => ({ a, dest: destinationFor(a, input.emailCategory) }))
    .filter((x): x is { a: Attachment; dest: Exclude<Destination, "skip"> } => {
      if (x.dest === "skip") { result.skipped.push(x.a.filename); return false; }
      if (x.a.size > MAX_UPLOAD_BYTES) { result.skipped.push(`${x.a.filename} (too large)`); return false; }
      return true;
    });

  const linkedUrls = new Set<string>();
  if (input.opportunityId) {
    const existingDocs = await input.db
      .select({ url: opportunityDocuments.url })
      .from(opportunityDocuments)
      .where(eq(opportunityDocuments.opportunityId, input.opportunityId));
    existingDocs.forEach(d => linkedUrls.add(d.url ?? ""));
  }
  const link = async (doc: Parameters<typeof input.linkDocument>[0]) => {
    if (!input.opportunityId || !doc.url || linkedUrls.has(doc.url)) return;
    linkedUrls.add(doc.url);
    await input.linkDocument(doc);
    result.linked++;
  };

  // Shared drawing links: linked on the bid, and Dropbox/OneDrive ones are also
  // downloaded so the drawings land in the job's Drive folder (Ana, Dec 8).
  const downloaded: Array<{ file: DownloadedFile; dest: Exclude<Destination, "skip"> }> = [];
  if (input.opportunityId && ["new_bid", "bid_followup"].includes(input.emailCategory)) {
    for (const url of Array.from(new Set(input.bodies.flatMap(drawingLinks)))) {
      await link({ category: "drawings", url, fileName: `Drawing link from email (${new URL(url).hostname})`, notes: "Shared link from the client's email — open to view or download." });
      if (!input.jobAddress) continue;
      try {
        for (const file of await downloadSharedLink(url)) {
          const dest = destinationFor(file, "new_bid");
          if (dest === "skip") result.skipped.push(file.filename);
          else downloaded.push({ file, dest });
        }
      } catch (e) {
        result.skipped.push(`${new URL(url).hostname} link (${e instanceof Error ? e.message : String(e)})`);
      }
    }
  }
  if (!wanted.length && !downloaded.length) return result;

  // Folder tree: Projects 2026 › Commercial|Residential › Client › [Job].
  let typeFolderId = COMMERCIAL_FOLDER_ID;
  if (input.recordType === "residential") {
    const meta = await drive(`files/${COMMERCIAL_FOLDER_ID}?fields=parents&${ALL}`);
    const projectsId = meta.parents?.[0];
    if (!projectsId) throw new Error("Could not find the Projects 2026 folder");
    typeFolderId = (await ensureFolder(projectsId, "Residential")).folder.id;
  }
  const client = await ensureFolder(typeFolderId, clientFolderName(input.clientName), f => sameClient(f.name, input.clientName));
  if (client.created) result.createdFolders.push(client.folder.name);
  let base = client.folder;
  if (input.jobAddress) {
    const job = await ensureFolder(client.folder.id, input.jobAddress, f => sameAddress(f.name, input.jobAddress!));
    if (job.created) result.createdFolders.push(job.folder.name);
    base = job.folder;
  }
  result.folderUrl = `https://drive.google.com/drive/folders/${base.id}`;

  // Duplicate check over the job folder (Dan often files the same day). For a
  // client-level filing, only the destination subfolders are checked.
  const already = input.jobAddress ? await allFilesUnder(base.id) : [];
  const subfolders = new Map<string, string>();
  const folderFor = async (dest: Exclude<Destination, "skip">) => {
    const key = DESTINATIONS[dest].path.join("/");
    if (subfolders.has(key)) return subfolders.get(key)!;
    let parent = base.id;
    for (const part of DESTINATIONS[dest].path) {
      const match = part === "Site Photos" ? (f: DriveFile) => /photo/i.test(f.name)
        : part === "Insurance & COI" ? (f: DriveFile) => /insurance|coi/i.test(f.name)
        : undefined;
      parent = (await ensureFolder(parent, part, match)).folder.id;
    }
    if (!input.jobAddress) already.push(...(await children(parent)).filter(f => f.mimeType !== FOLDER_MIME));
    subfolders.set(key, parent);
    return parent;
  };

  for (const { a, dest } of wanted) {
    const target = await folderFor(dest);
    const twin = already.find(f => f.name.toLowerCase() === a.filename.toLowerCase() || (a.size > 0 && f.size === String(a.size)));
    const category = DESTINATIONS[dest].docCategory;
    if (twin) {
      result.alreadyThere.push(a.filename);
      if (category) await link({ category, url: `https://drive.google.com/file/d/${twin.id}/view`, fileName: twin.name, mimeType: twin.mimeType, sizeBytes: Number(twin.size) || null });
      continue;
    }
    const saved = await uploadFile(target, a.filename, a.mimeType, await attachmentBytes(a));
    result.uploaded.push(`${a.filename} → ${DESTINATIONS[dest].path.join(" › ")}`);
    already.push({ id: saved.id, name: a.filename, mimeType: a.mimeType, size: String(a.size) });
    if (category) await link({ category, url: `https://drive.google.com/file/d/${saved.id}/view`, fileName: saved.name, mimeType: a.mimeType, sizeBytes: a.size || null });
  }
  for (const { file, dest } of downloaded) {
    const target = await folderFor(dest);
    const twin = already.find(f => f.name.toLowerCase() === file.filename.toLowerCase() || (file.size > 0 && f.size === String(file.size)));
    const category = DESTINATIONS[dest].docCategory;
    if (twin) {
      result.alreadyThere.push(file.filename);
      continue;
    }
    const saved = await uploadFile(target, file.filename, file.mimeType, file.data);
    result.uploaded.push(`${file.filename} → ${DESTINATIONS[dest].path.join(" › ")}`);
    already.push({ id: saved.id, name: file.filename, mimeType: file.mimeType, size: String(file.size) });
    if (category && downloaded.length <= 15)
      await link({ category, url: `https://drive.google.com/file/d/${saved.id}/view`, fileName: saved.name, mimeType: file.mimeType, sizeBytes: file.size || null });
  }
  const photosId = subfolders.get("Site Photos");
  if (photosId) await link({ category: "photos", url: `https://drive.google.com/drive/folders/${photosId}`, fileName: "Site photos (Drive folder)" });
  if (input.jobAddress) await link({ category: "miscellaneous", url: result.folderUrl, fileName: `Project Drive folder - ${base.name}` });
  return result;
}
