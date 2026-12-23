import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { auditLogs, authorizeManagerOverride, getInvoiceDetailByNo, requireSharedDb } from "@hkharp/db";
import { requireAuthenticatedSession } from "@/lib/session";

export const runtime = "nodejs";

const MAX_FILE_BYTES = 10 * 1024 * 1024; // 10 MB

const ALLOWED_MIME: Readonly<Record<string, string>> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/webp": ".webp",
  "image/gif": ".gif",
  "application/pdf": ".pdf",
};

function matchesMagicBytes(buf: Buffer, mime: string): boolean {
  if (buf.length < 8) return false;
  if (mime === "image/png") {
    return buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  }
  if (mime === "image/jpeg") {
    return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  }
  if (mime === "image/gif") {
    const head = buf.subarray(0, 6).toString("ascii");
    return head === "GIF87a" || head === "GIF89a";
  }
  if (mime === "image/webp") {
    return buf.subarray(0, 4).toString("ascii") === "RIFF" && buf.subarray(8, 12).toString("ascii") === "WEBP";
  }
  if (mime === "application/pdf") {
    return buf.subarray(0, 5).toString("ascii") === "%PDF-";
  }
  return false;
}

const metaLocks = new Map<string, Promise<unknown>>();
async function withMetaLock<T>(dir: string, fn: () => Promise<T>): Promise<T> {
  const prev = metaLocks.get(dir) ?? Promise.resolve();
  const run = prev.then(fn, fn);
  metaLocks.set(dir, run.catch(() => {}));
  return run;
}

interface AttachmentMeta {
  id: string;
  originalName: string;
  storedName: string;
  mimeType: string;
  sizeBytes: number;
  caption: string;
  uploadedBy: string;
  uploadedAtIso: string;
}

function getStorageBaseDir(): string {
  // Resolve repo root even when cwd is apps/web
  const cwd = process.cwd();
  const root = path.basename(cwd).toLowerCase() === "web" ? path.resolve(cwd, "..", "..") : cwd;
  return path.join(root, "storage", "bill-attachments");
}

function sanitizeInvoiceDir(invoiceNo: string): string | null {
  const clean = invoiceNo.trim();
  if (!clean || clean.length > 64 || !/^[A-Za-z0-9._-]+$/.test(clean)) return null;
  return clean;
}

async function readMetaList(dir: string): Promise<AttachmentMeta[]> {
  try {
    const raw = await fs.readFile(path.join(dir, "meta.json"), "utf8");
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as AttachmentMeta[]) : [];
  } catch {
    return [];
  }
}

async function writeMetaList(dir: string, list: AttachmentMeta[]): Promise<void> {
  await fs.mkdir(dir, { recursive: true });
  const tmpPath = path.join(dir, `meta.${crypto.randomBytes(4).toString("hex")}.tmp`);
  await fs.writeFile(tmpPath, JSON.stringify(list, null, 2), "utf8");
  await fs.rename(tmpPath, path.join(dir, "meta.json"));
}

export async function GET(
  request: Request,
  context: { params: Promise<{ invoiceNo: string }> },
) {
  const auth = await requireAuthenticatedSession(1);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const { invoiceNo: rawInv } = await context.params;
  const invoiceNo = decodeURIComponent(rawInv);
  const safeDir = sanitizeInvoiceDir(invoiceNo);
  if (!safeDir) {
    return NextResponse.json({ error: "無效的單號格式" }, { status: 400 });
  }

  const detail = await getInvoiceDetailByNo(invoiceNo);
  if (detail && auth.session.shopId && detail.bill.shopId && detail.bill.shopId !== auth.session.shopId) {
    return NextResponse.json({ error: "不能跨分店查閱單據附件" }, { status: 403 });
  }

  const baseDir = getStorageBaseDir();
  const billDir = path.join(baseDir, safeDir);
  const items = await readMetaList(billDir);

  const fileId = new URL(request.url).searchParams.get("file");
  if (fileId) {
    const entry = items.find((i) => i.id === fileId);
    if (!entry) {
      return NextResponse.json({ error: "找不到附件檔案" }, { status: 404 });
    }
    const safeStored = path.basename(entry.storedName);
    const fullPath = path.join(billDir, safeStored);
    try {
      const buf = await fs.readFile(fullPath);
      const isPdf = entry.mimeType === "application/pdf";
      return new NextResponse(buf, {
        status: 200,
        headers: {
          "Content-Type": entry.mimeType || "application/octet-stream",
          "Content-Disposition": `${isPdf ? "attachment" : "inline"}; filename="${encodeURIComponent(entry.originalName)}"`,
          "Content-Security-Policy": "sandbox; default-src 'none'; img-src 'self' data:;",
          "X-Content-Type-Options": "nosniff",
          "Cache-Control": "private, max-age=300",
        },
      });
    } catch {
      return NextResponse.json({ error: "磁碟上找不到附件檔案" }, { status: 404 });
    }
  }

  return NextResponse.json({
    invoiceNo,
    attachments: items.map((item) => ({
      ...item,
      url: `/api/bills/${encodeURIComponent(invoiceNo)}/attachments?file=${encodeURIComponent(item.id)}`,
    })),
  });
}

export async function POST(
  request: Request,
  context: { params: Promise<{ invoiceNo: string }> },
) {
  const auth = await requireAuthenticatedSession(1);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const contentLength = Number(request.headers.get("content-length") ?? "0");
  if (contentLength > MAX_FILE_BYTES + 256 * 1024) {
    return NextResponse.json({ error: "上載內容超過 10 MB 上限" }, { status: 413 });
  }

  const { invoiceNo: rawInv } = await context.params;
  const invoiceNo = decodeURIComponent(rawInv);
  const safeDir = sanitizeInvoiceDir(invoiceNo);
  if (!safeDir) {
    return NextResponse.json({ error: "無效的單號格式" }, { status: 400 });
  }

  const detail = await getInvoiceDetailByNo(invoiceNo);
  if (!detail) {
    return NextResponse.json({ error: `找不到單據：${invoiceNo}` }, { status: 404 });
  }
  if (auth.session.shopId && detail.bill.shopId && detail.bill.shopId !== auth.session.shopId) {
    return NextResponse.json({ error: "不能跨分店上載單據附件" }, { status: 403 });
  }

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return NextResponse.json({ error: "請以 multipart/form-data 格式上載檔案" }, { status: 400 });
  }
  const file = form.get("file");
  const caption = String(form.get("caption") ?? "").trim().slice(0, 200);

  if (!(file instanceof File)) {
    return NextResponse.json({ error: "請選擇上載圖片或 PDF 檔案" }, { status: 400 });
  }
  if (file.size <= 0 || file.size > MAX_FILE_BYTES) {
    return NextResponse.json({ error: "檔案大小須介於 1 Byte 至 10 MB 之間" }, { status: 400 });
  }

  const ext = ALLOWED_MIME[file.type];
  if (!ext) {
    return NextResponse.json({ error: "僅支援 PNG、JPG、WebP、GIF 或 PDF 檔案" }, { status: 400 });
  }

  const bytes = Buffer.from(await file.arrayBuffer());
  if (!matchesMagicBytes(bytes, file.type)) {
    return NextResponse.json({ error: "檔案內容與宣告格式不符（僅支援真實 PNG、JPG、WebP、GIF 或 PDF）" }, { status: 400 });
  }

  const id = crypto.randomBytes(8).toString("hex");
  const storedName = `${id}${ext}`;
  const billDir = path.join(getStorageBaseDir(), safeDir);
  await fs.mkdir(billDir, { recursive: true });
  await fs.writeFile(path.join(billDir, storedName), bytes);

  const entry: AttachmentMeta = {
    id,
    originalName: path.basename(file.name || `attachment${ext}`).slice(0, 120),
    storedName,
    mimeType: file.type,
    sizeBytes: bytes.length,
    caption,
    uploadedBy: auth.session.displayName,
    uploadedAtIso: new Date().toISOString(),
  };
  await withMetaLock(billDir, async () => {
    const items = await readMetaList(billDir);
    await writeMetaList(billDir, [entry, ...items]);
  });

  const conn = requireSharedDb();
  await conn.db.insert(auditLogs).values({
    shopId: auth.session.shopId,
    staffId: auth.session.staffId,
    action: "UPLOAD_BILL_ATTACHMENT",
    entityType: "bills",
    entityId: invoiceNo,
    details: { id, originalName: entry.originalName, sizeBytes: entry.sizeBytes, caption },
  });

  return NextResponse.json({
    ok: true,
    attachment: {
      ...entry,
      url: `/api/bills/${encodeURIComponent(invoiceNo)}/attachments?file=${encodeURIComponent(entry.id)}`,
    },
  });
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ invoiceNo: string }> },
) {
  const auth = await requireAuthenticatedSession(1);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const url = new URL(request.url);
  let actorStaffId = auth.session.staffId;
  if (auth.session.roleLevel < 4) {
    const pin = url.searchParams.get("managerPin") ?? "";
    const sup = pin ? await authorizeManagerOverride(pin, 4) : null;
    if (!sup) {
      return NextResponse.json({ error: "刪除附件需要 L4+ 權限或經理 PIN 覆核" }, { status: 403 });
    }
    actorStaffId = sup.staffId;
  }

  const { invoiceNo: rawInv } = await context.params;
  const invoiceNo = decodeURIComponent(rawInv);
  const safeDir = sanitizeInvoiceDir(invoiceNo);
  const fileId = url.searchParams.get("file");
  if (!safeDir || !fileId) {
    return NextResponse.json({ error: "缺少單號或附件編號" }, { status: 400 });
  }

  const detail = await getInvoiceDetailByNo(invoiceNo);
  if (detail && auth.session.shopId && detail.bill.shopId && detail.bill.shopId !== auth.session.shopId) {
    return NextResponse.json({ error: "不能跨分店刪除單據附件" }, { status: 403 });
  }

  const billDir = path.join(getStorageBaseDir(), safeDir);
  const target = await withMetaLock(billDir, async () => {
    const items = await readMetaList(billDir);
    const hit = items.find((i) => i.id === fileId);
    if (!hit) return null;
    await fs.unlink(path.join(billDir, path.basename(hit.storedName))).catch(() => {});
    await writeMetaList(billDir, items.filter((i) => i.id !== fileId));
    return hit;
  });
  if (!target) {
    return NextResponse.json({ error: "找不到指定附件" }, { status: 404 });
  }

  const conn = requireSharedDb();
  await conn.db.insert(auditLogs).values({
    shopId: auth.session.shopId,
    staffId: actorStaffId,
    action: "DELETE_BILL_ATTACHMENT",
    entityType: "bills",
    entityId: invoiceNo,
    details: { id: fileId, originalName: target.originalName },
  });

  return NextResponse.json({ ok: true, id: fileId });
}
