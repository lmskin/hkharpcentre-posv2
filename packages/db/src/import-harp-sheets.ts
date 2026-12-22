import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { inflateRawSync } from "node:zlib";
import mysql, { type Connection } from "mysql2/promise";
import { validateDatabaseUrl } from "./client";
import { inferHarpBrand } from "./harps-and-pricing";

const RENTAL_CANDIDATES = [
  "C:\\Users\\User\\Downloads\\Harp Rental Record-2025-2.xlsx",
  "H:\\BackUp 20.6.23\\Document\\Rental Contract\\Harp Rental Record-2025-2.xlsx",
];

const HARPLIST_CANDIDATES = [
  "C:\\Users\\User\\Downloads\\Harp List_google.xlsx",
  "C:\\Users\\User\\OneDrive\\Desktop\\Harp List_google.xlsx",
];

function ensureLocalDatabaseUrlFromDotEnv(currentDir: string) {
  const existing = process.env.DATABASE_URL;
  if (existing && !existing.includes("schooltracs") && !existing.includes(":3307")) {
    return;
  }
  const envPath = path.resolve(currentDir, "../../../.env");
  if (!fs.existsSync(envPath)) return;
  for (const rawLine of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    if (key !== "DATABASE_URL") continue;
    let val = trimmed.slice(eqIdx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    process.env.DATABASE_URL = val;
    break;
  }
}

function readZipEntries(filePath: string): Map<string, Buffer> {
  const buf = fs.readFileSync(filePath);
  const out = new Map<string, Buffer>();

  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65558); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) throw new Error(`Invalid ZIP archive: ${filePath}`);

  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  let pos = buf.readUInt32LE(eocdOffset + 16);

  for (let idx = 0; idx < totalEntries; idx++) {
    if (buf.readUInt32LE(pos) !== 0x02014b50) break;
    const method = buf.readUInt16LE(pos + 10);
    const compSize = buf.readUInt32LE(pos + 20);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const localOffset = buf.readUInt32LE(pos + 42);
    const name = buf.subarray(pos + 46, pos + 46 + nameLen).toString("utf8");

    const lNameLen = buf.readUInt16LE(localOffset + 26);
    const lExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
    const rawSlice = buf.subarray(dataStart, dataStart + compSize);
    const data = method === 8 ? inflateRawSync(rawSlice) : rawSlice;
    out.set(name, data);

    pos += 46 + nameLen + extraLen + commentLen;
  }

  return out;
}

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&amp;/g, "&");
}

function stripTags(xml: string): string {
  return decodeXmlEntities(xml.replace(/<[^>]+>/g, ""));
}

function parseAttr(attrText: string, name: string): string {
  const re = new RegExp(`\\b${name}="([^"]*)"`);
  return re.exec(attrText)?.[1] ?? "";
}

function parseSharedStrings(xml: string | undefined): string[] {
  if (!xml) return [];
  const res: string[] = [];
  const siRe = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
  let m: RegExpExecArray | null;
  while ((m = siRe.exec(xml)) !== null) {
    const inner = m[1]!;
    const texts: string[] = [];
    const tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
    let tm: RegExpExecArray | null;
    while ((tm = tRe.exec(inner)) !== null) {
      texts.push(decodeXmlEntities(tm[1]!));
    }
    res.push(texts.length > 0 ? texts.join("") : stripTags(inner));
  }
  return res;
}

interface ParsedStyle {
  fontRgb: string;
  fontTheme: string;
  fillRgb: string;
}

function parseStyles(xml: string | undefined): ParsedStyle[] {
  if (!xml) return [];
  const fontsBlock = /<fonts\b[^>]*>([\s\S]*?)<\/fonts>/.exec(xml)?.[1] ?? "";
  const fillsBlock = /<fills\b[^>]*>([\s\S]*?)<\/fills>/.exec(xml)?.[1] ?? "";
  const cellXfsBlock = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(xml)?.[1] ?? "";

  const fonts: Array<{ rgb: string; theme: string }> = [];
  const fRe = /<font(?:\s+[^>]*)?(?:\/>|>([\s\S]*?)<\/font>)/g;
  let fm: RegExpExecArray | null;
  while ((fm = fRe.exec(fontsBlock)) !== null) {
    const inner = fm[1] ?? "";
    const colorTag = /<color\b([^/]*)\/>/.exec(inner)?.[1] ?? "";
    fonts.push({
      rgb: parseAttr(colorTag, "rgb").toUpperCase(),
      theme: parseAttr(colorTag, "theme"),
    });
  }

  const fills: string[] = [];
  const flRe = /<fill(?:\s+[^>]*)?(?:\/>|>([\s\S]*?)<\/fill>)/g;
  let flm: RegExpExecArray | null;
  while ((flm = flRe.exec(fillsBlock)) !== null) {
    const inner = flm[1] ?? "";
    const fgTag = /<fgColor\b([^/]*)\/>/.exec(inner)?.[1] ?? "";
    fills.push(parseAttr(fgTag, "rgb").toUpperCase());
  }

  const xfs: ParsedStyle[] = [];
  const xfRe = /<xf\b([^>]*?)(?:\/>|>[\s\S]*?<\/xf>)/g;
  let xm: RegExpExecArray | null;
  while ((xm = xfRe.exec(cellXfsBlock)) !== null) {
    const attrs = xm[1]!;
    const fId = Number(parseAttr(attrs, "fontId") || "0");
    const flId = Number(parseAttr(attrs, "fillId") || "0");
    const font = fonts[fId] ?? { rgb: "", theme: "" };
    const fillRgb = fills[flId] ?? "";
    xfs.push({ fontRgb: font.rgb, fontTheme: font.theme, fillRgb });
  }
  return xfs;
}

interface SheetCell {
  col: string;
  value: string;
  style?: ParsedStyle;
}

function parseWorksheetRows(
  xml: string,
  sharedStrings: string[],
  styles: ParsedStyle[],
): Array<{ rowNum: number; cells: Map<string, SheetCell> }> {
  const rows: Array<{ rowNum: number; cells: Map<string, SheetCell> }> = [];
  const rowRe = /<row\b([^>]*)>([\s\S]*?)<\/row>/g;
  let rm: RegExpExecArray | null;
  while ((rm = rowRe.exec(xml)) !== null) {
    const rowNum = Number(parseAttr(rm[1]!, "r") || "0");
    const cells = new Map<string, SheetCell>();
    const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
    let cm: RegExpExecArray | null;
    while ((cm = cellRe.exec(rm[2]!)) !== null) {
      const attrs = cm[1]!;
      const body = cm[2] ?? "";
      const ref = parseAttr(attrs, "r");
      const col = ref.replace(/\d+$/, "");
      const t = parseAttr(attrs, "t");
      const sIdx = parseAttr(attrs, "s");
      let val = "";
      if (t === "s") {
        const idx = Number(/<v>([^<]*)<\/v>/.exec(body)?.[1] ?? "-1");
        val = sharedStrings[idx] ?? "";
      } else if (t === "inlineStr") {
        val = stripTags(/<is>([\s\S]*?)<\/is>/.exec(body)?.[1] ?? "");
      } else {
        const vMatch = /<v>([^<]*)<\/v>/.exec(body)?.[1] ?? "";
        val = decodeXmlEntities(vMatch);
      }
      const style = sIdx !== "" ? styles[Number(sIdx)] : undefined;
      if (col) cells.set(col, { col, value: val.trim(), style });
    }
    if (cells.size > 0) rows.push({ rowNum, cells });
  }
  return rows;
}

function cleanExcelCodeNumber(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (/^\d+\.0+$/.test(trimmed)) return trimmed.replace(/\.0+$/, "");
  if (/^\d+(?:\.\d+)?E\+\d+$/i.test(trimmed) || /^\d+(?:\.\d+)?E\d+$/i.test(trimmed)) {
    const num = Number(trimmed);
    if (Number.isFinite(num)) return String(Math.round(num));
  }
  return trimmed;
}

function excelSerialToIsoAndDisplay(raw: string): { iso: string | null; display: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { iso: null, display: "" };
  if (/^\d{5}(?:\.0+)?$/.test(trimmed)) {
    const serial = Math.floor(Number(trimmed));
    if (serial > 30000 && serial < 70000) {
      const d = new Date(Date.UTC(1899, 11, 30) + serial * 86_400_000);
      const y = d.getUTCFullYear();
      const m = d.getUTCMonth() + 1;
      const day = d.getUTCDate();
      const iso = `${y}-${String(m).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
      return { iso, display: `${day}/${m}/${y}` };
    }
  }
  return { iso: null, display: trimmed };
}

function rgbTuple(argb: string): [number, number, number] | null {
  const clean = argb.replace(/^#/, "").trim();
  const hex = clean.length === 8 ? clean.slice(2) : clean.length === 6 ? clean : "";
  if (!/^[0-9A-F]{6}$/i.test(hex)) return null;
  return [
    parseInt(hex.slice(0, 2), 16),
    parseInt(hex.slice(2, 4), 16),
    parseInt(hex.slice(4, 6), 16),
  ];
}

function isGreenFill(style?: ParsedStyle): boolean {
  if (!style?.fillRgb) return false;
  if (["FFA8D08D", "FFB6D7A8", "FFE2EFDA", "FFC6E0B4", "FF93C47D"].includes(style.fillRgb)) return true;
  const rgb = rgbTuple(style.fillRgb);
  if (!rgb) return false;
  const [r, g, b] = rgb;
  return g > r + 15 && g > b + 15;
}

function isRedFont(style?: ParsedStyle): boolean {
  if (!style?.fontRgb) return false;
  if (["FFFF0000", "FFC00000", "FFCC0000", "FFE06666"].includes(style.fontRgb)) return true;
  const rgb = rgbTuple(style.fontRgb);
  if (!rgb) return false;
  const [r, g, b] = rgb;
  return r >= 170 && g <= 90 && b <= 90;
}

function isBlueFont(style?: ParsedStyle): boolean {
  if (!style) return false;
  if (style.fontTheme === "4") return true;
  if (["FF4A86E8", "FF4472C4", "FF0000FF", "FF1155CC", "FF2F5597"].includes(style.fontRgb)) return true;
  const rgb = rgbTuple(style.fontRgb);
  if (!rgb) return false;
  const [r, g, b] = rgb;
  return b >= 140 && b > r + 40;
}

function isOrangeFont(style?: ParsedStyle): boolean {
  if (!style) return false;
  if (style.fontTheme === "7") return true;
  if (["FFFF9900", "FFED7D31", "FFFF6600", "FFE69138", "FFF6B26B", "FFFFC000"].includes(style.fontRgb)) return true;
  const rgb = rgbTuple(style.fontRgb);
  if (!rgb) return false;
  const [r, g, b] = rgb;
  return r >= 180 && g >= 90 && g <= 215 && b < 110;
}

function classifyHarplistStatus(cells: Map<string, SheetCell>): {
  status: string;
  location: string;
} {
  const sampleStyles = [cells.get("E")?.style, cells.get("D")?.style, cells.get("B")?.style].filter(Boolean);
  const green = sampleStyles.some((s) => isGreenFill(s));
  const blue = sampleStyles.some((s) => isBlueFont(s));
  const red = sampleStyles.some((s) => isRedFont(s));
  const orange = sampleStyles.some((s) => isOrangeFont(s));

  if (green) {
    if (blue) return { status: "PREORDER_IN_TRANSIT", location: "未到港 (客人已訂)" };
    if (red) return { status: "IN_TRANSIT_UNRESERVED", location: "未到港 (未有客訂)" };
    return { status: "IN_TRANSIT_UNRESERVED", location: "未到港" };
  }
  if (orange) return { status: "SOLD_PENDING_DELIVERY", location: "待送貨" };
  if (red) return { status: "IN_STOCK", location: "Centre / Warehouse" };

  const shipping = (cells.get("W")?.value ?? "").toLowerCase();
  const customer = (cells.get("B")?.value ?? "").trim();
  if (!customer && !cells.get("J")?.value) {
    return { status: "IN_STOCK", location: "Centre / Warehouse" };
  }
  if (shipping.includes("shipped")) return { status: "COMPLETED", location: "Completed" };
  return { status: "COMPLETED", location: "Completed" };
}

function normalizeModelKey(raw: string | null | undefined): string {
  return (raw ?? "")
    .toLowerCase()
    .replace(/\(.*?second\s*hand.*?\)/gi, "")
    .replace(/\(.*?biocarbon.*?\)/gi, "")
    .replace(/\(.*?lever\s*gut.*?\)/gi, "")
    .replace(/\([^)]*\)/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function findExistingFile(candidates: string[]): string | null {
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

async function importHarpData(conn: Connection) {
  const [prodRows] = await conn.query(
    "SELECT id, barcode, ubc, name_zh, name_en, color_name, sell_price FROM products WHERE legacy_c1 = 3",
  );
  const harpProducts = prodRows as Array<{
    id: number;
    barcode: string;
    ubc: string;
    name_zh: string;
    name_en: string;
    color_name: string;
    sell_price: string;
  }>;

  const findMatchingProduct = (model: string, color: string) => {
    const isSh = /second\s*hand|二手/i.test(model);
    const normModel = normalizeModelKey(model);
    if (!normModel) return null;
    const normColor = color.trim().toLowerCase();

    const candidates = harpProducts.filter((p) => {
      const pName = p.name_en || p.name_zh || "";
      const pIsSh = /second\s*hand|二手/i.test(pName);
      if (pIsSh !== isSh) return false;
      const pNorm = normalizeModelKey(pName);
      return pNorm === normModel || (normModel.length >= 3 && pNorm.startsWith(`${normModel} `));
    });
    if (candidates.length === 0) return null;
    if (normColor) {
      const colorHit = candidates.find((c) => c.color_name.trim().toLowerCase() === normColor);
      if (colorHit) return colorHit;
    }
    return candidates[0]!;
  };

  // 1. Import Harp Rental Record-2025-2.xlsx if harp_rentals is empty
  const [[rentalCntRow]] = (await conn.query("SELECT COUNT(*) AS cnt FROM harp_rentals")) as unknown as [
    [{ cnt: number }],
    unknown,
  ];
  let rentalInserted = 0;
  const rentalPath = findExistingFile(RENTAL_CANDIDATES);

  if (Number(rentalCntRow?.cnt ?? 0) === 0 && rentalPath) {
    const entries = readZipEntries(rentalPath);
    const ss = parseSharedStrings(entries.get("xl/sharedStrings.xml")?.toString("utf8"));
    const styles = parseStyles(entries.get("xl/styles.xml")?.toString("utf8"));
    const sheet1 = entries.get("xl/worksheets/sheet1.xml")?.toString("utf8") ?? "";
    const parsedRows = parseWorksheetRows(sheet1, ss, styles);

    let section: "ON_RENTAL" | "WAREHOUSE" | "CENTRE" | "SOLD_SELLING" | "WAITING_LIST" = "ON_RENTAL";
    const batchValues: unknown[][] = [];

    for (const r of parsedRows) {
      const colA = r.cells.get("A")?.value ?? "";
      const colB = r.cells.get("B")?.value ?? "";
      const colC = cleanExcelCodeNumber(r.cells.get("C")?.value ?? "");
      const colD = r.cells.get("D")?.value ?? "";
      const colE = r.cells.get("E")?.value ?? "";
      const colF = r.cells.get("F")?.value ?? "";
      const rawG = r.cells.get("G")?.value ?? "";
      const colH = r.cells.get("H")?.value ?? "";

      if (/Harps are on Rental/i.test(colA)) { section = "ON_RENTAL"; continue; }
      if (/Harps are in Warehouse/i.test(colA)) { section = "WAREHOUSE"; continue; }
      if (/Harps are in Centre/i.test(colA)) { section = "CENTRE"; continue; }
      if (/SOLD\/Selling/i.test(colA)) { section = "SOLD_SELLING"; continue; }
      if (/Waiting List/i.test(colA)) { section = "WAITING_LIST"; continue; }
      if (colA === "Model" && colB === "Type") continue;
      if (colE === "Owner" && rawG === "Buyer") continue;
      if (colF === "mover" && !colA) continue;
      if (!colA && !colC && !colE && !colH) continue;

      const parsedDate = excelSerialToIsoAndDisplay(rawG);
      const dueCellStyle = r.cells.get("G")?.style;
      const remarkStyle = r.cells.get("H")?.style;
      const hasYellow = [dueCellStyle, remarkStyle].some(
        (st) => st?.fillRgb === "FFFFFF00" || st?.fillRgb === "FFFFFF99",
      );
      const modelLabel = (colA || colE || "(備註/押金項)").slice(0, 160);
      const matched = findMatchingProduct(colA, colD);

      batchValues.push([
        section,
        matched?.id ?? null,
        matched?.barcode ?? "",
        modelLabel,
        (colB || (section === "WAITING_LIST" ? rawG : "Lever")).slice(0, 40),
        colC.slice(0, 80),
        colD.slice(0, 80),
        null,
        colE.slice(0, 200),
        colF.slice(0, 120),
        parsedDate.display.slice(0, 120),
        parsedDate.iso,
        hasYellow ? "yellow" : "",
        colH.slice(0, 500),
      ]);
    }

    if (batchValues.length > 0) {
      const ph = batchValues.map(() => "(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").join(", ");
      await conn.query(
        `INSERT INTO harp_rentals
          (location_status, product_id, sku, model, harp_type, serial_no, color, customer_id, customer_name, contact, due_date_text, due_date, highlight_flag, follow_up_remark)
         VALUES ${ph}`,
        batchValues.flat(),
      );
      rentalInserted = batchValues.length;
    }
  }

  // 2. Import Harp List_google.xlsx if harp_inventory is empty
  const [[invCntRow]] = (await conn.query("SELECT COUNT(*) AS cnt FROM harp_inventory")) as unknown as [
    [{ cnt: number }],
    unknown,
  ];
  let invInserted = 0;
  const harpListPath = findExistingFile(HARPLIST_CANDIDATES);

  if (Number(invCntRow?.cnt ?? 0) === 0 && harpListPath) {
    const entries = readZipEntries(harpListPath);
    const ss = parseSharedStrings(entries.get("xl/sharedStrings.xml")?.toString("utf8"));
    const styles = parseStyles(entries.get("xl/styles.xml")?.toString("utf8"));
    const sheet1 = entries.get("xl/worksheets/sheet1.xml")?.toString("utf8") ?? "";
    const parsedRows = parseWorksheetRows(sheet1, ss, styles);

    const invBatch: unknown[][] = [];
    for (const r of parsedRows) {
      if (r.rowNum <= 1) continue;
      const colB = r.cells.get("B")?.value ?? "";
      if (
        r.rowNum >= 1900 &&
        /綠底紅字|代表琴編號|Fully Paid|已通知俾餘款/i.test(colB)
      ) {
        continue;
      }
      const brandRaw = r.cells.get("D")?.value ?? "";
      const modelRaw = r.cells.get("E")?.value ?? "";
      const serialRaw = cleanExcelCodeNumber(r.cells.get("F")?.value ?? "");
      const colorRaw = r.cells.get("G")?.value ?? "";
      if (!brandRaw && !modelRaw && !serialRaw) continue;

      const model = (modelRaw || brandRaw).slice(0, 160);
      const brand = (brandRaw || inferHarpBrand("", model)).slice(0, 80);
      const telRaw = cleanExcelCodeNumber(r.cells.get("C")?.value ?? "");
      const ovNo = (r.cells.get("H")?.value ?? "").slice(0, 80);
      const poNo = (r.cells.get("I")?.value ?? "").slice(0, 80);
      const hInv = (r.cells.get("J")?.value ?? "").slice(0, 64);
      const statusColK = (r.cells.get("K")?.value ?? "").slice(0, 120);
      const dInv = (r.cells.get("L")?.value ?? "").slice(0, 64);
      const arrival = (r.cells.get("M")?.value ?? "").slice(0, 80);
      const harpCat = (r.cells.get("N")?.value ?? "").slice(0, 40);
      const mover = (r.cells.get("O")?.value ?? "").slice(0, 80);
      const teacher = (r.cells.get("P")?.value ?? "").slice(0, 160);
      const studioType = (r.cells.get("Q")?.value ?? "").slice(0, 80);
      const recipient = (r.cells.get("S")?.value ?? "").slice(0, 120);
      const addrZh = r.cells.get("U")?.value ?? "";
      const addrEn = r.cells.get("V")?.value ?? "";
      const deliveryAddr = [addrZh, addrEn].filter(Boolean).join(" / ").slice(0, 400);
      const shipping = (r.cells.get("W")?.value ?? "").slice(0, 80);
      const payRemark = (r.cells.get("X")?.value ?? statusColK).slice(0, 120);

      const { status, location } = classifyHarplistStatus(r.cells);
      const isSecondhand = /second\s*hand|二手/i.test(model);
      const matched = findMatchingProduct(model, colorRaw);

      invBatch.push([
        matched?.id ?? null,
        matched?.barcode ?? "",
        matched?.ubc ?? "",
        brand,
        model,
        serialRaw.slice(0, 80),
        colorRaw.slice(0, 80),
        harpCat,
        isSecondhand ? 1 : 0,
        status,
        location,
        null,
        colB.slice(0, 200),
        telRaw.slice(0, 80),
        ovNo,
        poNo,
        hInv,
        dInv,
        arrival,
        teacher,
        studioType,
        mover,
        recipient,
        deliveryAddr,
        shipping,
        payRemark,
        matched ? matched.sell_price : null,
        statusColK && statusColK !== payRemark ? statusColK.slice(0, 500) : "",
      ]);
    }

    for (let i = 0; i < invBatch.length; i += 250) {
      const slice = invBatch.slice(i, i + 250);
      const ph = slice
        .map(
          () =>
            "(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .join(", ");
      await conn.query(
        `INSERT INTO harp_inventory
          (product_id, sku, ubc, brand, model, serial_no, color, harp_category, is_secondhand, inventory_status, location, customer_id, customer_name, customer_tel, ov_no, po_no, h_invoice_no, d_invoice_no, arrival_time, teacher_name, studio_teacher_type, mover_name, recipient_name, delivery_address, shipping_status, payment_remark, selling_price_hkd, remarks)
         VALUES ${ph}`,
        slice.flat(),
      );
    }
    invInserted = invBatch.length;
  }

  return {
    ok: true,
    rentalPath,
    harpListPath,
    rentalInserted,
    invInserted,
  };
}

async function main() {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  ensureLocalDatabaseUrlFromDotEnv(currentDir);
  const url = validateDatabaseUrl(process.env.DATABASE_URL);
  const conn = await mysql.createConnection({ uri: url.toString(), timezone: "+08:00" });
  try {
    const result = await importHarpData(conn);
    console.log(JSON.stringify(result, null, 2));
  } finally {
    await conn.end();
  }
}

void main().catch((err) => {
  console.error("Harp sheet import failed:", err);
  process.exit(1);
});
