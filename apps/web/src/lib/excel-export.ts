export type ExcelCell = string | number | null | undefined;

export interface ExcelSheetInput {
  name: string;
  rows: ExcelCell[][];
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32Bytes(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    c = CRC_TABLE[(c ^ data[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

const textEncoder = new TextEncoder();

async function compressEntry(data: Uint8Array): Promise<{ compressed: Uint8Array; method: 0 | 8 }> {
  if (typeof CompressionStream === "function") {
    try {
      const cs = new CompressionStream("deflate-raw");
      const writer = cs.writable.getWriter();
      void writer.write(data as unknown as BufferSource);
      void writer.close();
      const buf = await new Response(cs.readable).arrayBuffer();
      return { compressed: new Uint8Array(buf), method: 8 };
    } catch {
      // Fallback to ZIP STORE if raw deflate is unsupported in current runtime
    }
  }
  return { compressed: data, method: 0 };
}

async function buildZipArchiveBytes(entries: Array<{ name: string; data: Uint8Array }>): Promise<Uint8Array> {
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = textEncoder.encode(entry.name);
    const { compressed, method } = await compressEntry(entry.data);
    const crc = crc32Bytes(entry.data);

    const localHeader = new Uint8Array(30);
    const ldv = new DataView(localHeader.buffer);
    ldv.setUint32(0, 0x04034b50, true);
    ldv.setUint16(4, 20, true);
    ldv.setUint16(6, 0x0800, true);
    ldv.setUint16(8, method, true);
    ldv.setUint16(10, 0, true);
    ldv.setUint16(12, 0x5421, true);
    ldv.setUint32(14, crc, true);
    ldv.setUint32(18, compressed.length, true);
    ldv.setUint32(22, entry.data.length, true);
    ldv.setUint16(26, nameBytes.length, true);
    ldv.setUint16(28, 0, true);

    localParts.push(localHeader, nameBytes, compressed);

    const centralHeader = new Uint8Array(46);
    const cdv = new DataView(centralHeader.buffer);
    cdv.setUint32(0, 0x02014b50, true);
    cdv.setUint16(4, 20, true);
    cdv.setUint16(6, 20, true);
    cdv.setUint16(8, 0x0800, true);
    cdv.setUint16(10, method, true);
    cdv.setUint16(12, 0, true);
    cdv.setUint16(14, 0x5421, true);
    cdv.setUint32(16, crc, true);
    cdv.setUint32(20, compressed.length, true);
    cdv.setUint32(24, entry.data.length, true);
    cdv.setUint16(28, nameBytes.length, true);
    cdv.setUint16(30, 0, true);
    cdv.setUint16(32, 0, true);
    cdv.setUint16(34, 0, true);
    cdv.setUint16(36, 0, true);
    cdv.setUint32(38, 0, true);
    cdv.setUint32(42, offset, true);

    centralParts.push(centralHeader, nameBytes);
    offset += localHeader.length + nameBytes.length + compressed.length;
  }

  let centralSize = 0;
  for (const part of centralParts) centralSize += part.length;

  const eocd = new Uint8Array(22);
  const edv = new DataView(eocd.buffer);
  edv.setUint32(0, 0x06054b50, true);
  edv.setUint16(4, 0, true);
  edv.setUint16(6, 0, true);
  edv.setUint16(8, entries.length, true);
  edv.setUint16(10, entries.length, true);
  edv.setUint32(12, centralSize, true);
  edv.setUint32(16, offset, true);
  edv.setUint16(20, 0, true);

  const totalSize = offset + centralSize + eocd.length;
  const out = new Uint8Array(totalSize);
  let pos = 0;
  for (const part of localParts) {
    out.set(part, pos);
    pos += part.length;
  }
  for (const part of centralParts) {
    out.set(part, pos);
    pos += part.length;
  }
  out.set(eocd, pos);
  return out;
}

export function normalizeXlsxFilename(filename: string): string {
  const stripped = filename.trim().replace(/\.(csv|xlsx?|)$/i, "").replace(/\.+$/, "");
  return `${stripped || "export"}.xlsx`;
}

export function sanitizeSheetName(raw: string, index: number, used?: Set<string>): string {
  const cleaned = raw
    .replace(/[\\/*?:[\]]/g, " ")
    .trim()
    .replace(/^'+|'+$/g, "");
  const base = cleaned || `Sheet${index + 1}`;
  let candidate = base.slice(0, 31);
  if (!used) return candidate;

  let suffixIdx = 2;
  while (used.has(candidate.toLowerCase())) {
    const suffix = ` (${suffixIdx})`;
    candidate = `${base.slice(0, Math.max(1, 31 - suffix.length))}${suffix}`;
    suffixIdx += 1;
  }
  used.add(candidate.toLowerCase());
  return candidate;
}

export function colIndexToLetter(idx0: number): string {
  let n = idx0 + 1;
  let out = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function escapeXml(raw: string): string {
  return raw
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function inlineStrCell(ref: string, styleIdx: number, text: string): string {
  const safe = escapeXml(text);
  const preserve = /^\s|\s$|\n/.test(text) ? ' xml:space="preserve"' : "";
  return `<c r="${ref}" s="${styleIdx}" t="inlineStr"><is><t${preserve}>${safe}</t></is></c>`;
}

function numCell(ref: string, styleIdx: number, val: number): string {
  return `<c r="${ref}" s="${styleIdx}"><v>${Number.isFinite(val) ? val : 0}</v></c>`;
}

function displayCharWidth(text: string): number {
  let w = 0;
  for (const ch of text) {
    w += ch.charCodeAt(0) > 0x7f ? 2 : 1;
  }
  return w;
}

const ROOT_RELS_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

// OpenXML requires fill 0=none and fill 1=gray125; fill 2 is #CCCCFF header shading.
const STYLES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <numFmts count="2">
    <numFmt numFmtId="164" formatCode="#,###,##0.00"/>
    <numFmt numFmtId="165" formatCode="#,###,##0"/>
  </numFmts>
  <fonts count="2">
    <font><sz val="10"/><name val="Calibri"/></font>
    <font><b/><sz val="10"/><name val="Calibri"/></font>
  </fonts>
  <fills count="3">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFCCCCFF"/><bgColor indexed="64"/></patternFill></fill>
  </fills>
  <borders count="1">
    <border><left/><right/><top/><bottom/><diagonal/></border>
  </borders>
  <cellStyleXfs count="1">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>
  </cellStyleXfs>
  <cellXfs count="4">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="center"/></xf>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center"/></xf>
    <xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
    <xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
  </cellXfs>
</styleSheet>`;

const CODE_COL_PATTERN =
  /條碼|貨碼|編碼|編號|單號|電話|尾四位|批核碼|參考|機號|更碼|店舖|分店|主分類|\bBC\b|\bUBC\b|\bID\b|\bSN\b|\bMN\b/i;

function buildWorksheetXml(rows: ExcelCell[][]): string {
  const maxCols = rows.reduce((acc, r) => Math.max(acc, r.length), 1);
  const colWidths = new Array<number>(maxCols).fill(10);

  for (const row of rows) {
    for (let cIdx = 0; cIdx < row.length; cIdx++) {
      const val = row[cIdx];
      if (val === null || val === undefined || val === "") continue;
      const w = displayCharWidth(String(val));
      if (w > colWidths[cIdx]!) colWidths[cIdx] = w;
    }
  }

  const colsXml = colWidths
    .map((w, idx) => {
      const clamped = Math.min(44, Math.max(10, w)) + 3;
      return `<col min="${idx + 1}" max="${idx + 1}" width="${clamped}" customWidth="1"/>`;
    })
    .join("");

  const headerRow = rows[0] ?? [];
  const isCodeColFlags = Array.from({ length: maxCols }, (_, cIdx) => {
    const hdr = headerRow[cIdx];
    return hdr !== null && hdr !== undefined && CODE_COL_PATTERN.test(String(hdr));
  });

  const rowChunks: string[] = [];
  for (let rIdx = 0; rIdx < rows.length; rIdx++) {
    const rNum = rIdx + 1;
    const row = rows[rIdx]!;
    const cellXmls: string[] = [];

    for (let cIdx = 0; cIdx < row.length; cIdx++) {
      const cell = row[cIdx];
      if (cell === null || cell === undefined || cell === "") continue;
      const ref = `${colIndexToLetter(cIdx)}${rNum}`;

      if (rIdx === 0) {
        cellXmls.push(inlineStrCell(ref, 1, String(cell)));
        continue;
      }

      if (typeof cell === "number" && Number.isFinite(cell)) {
        cellXmls.push(numCell(ref, Number.isInteger(cell) ? 3 : 2, cell));
        continue;
      }

      const trimmed = String(cell).trim();
      const isCodeCol = isCodeColFlags[cIdx] ?? false;
      if (
        !isCodeCol &&
        (/^-?(?:0|[1-9]\d*)\.\d{2}$/.test(trimmed) || /^-?HK\$[\d,]+\.\d{2}$/i.test(trimmed))
      ) {
        const parsed = Number(trimmed.replace(/HK\$|,/gi, ""));
        if (Number.isFinite(parsed)) {
          cellXmls.push(numCell(ref, 2, parsed));
          continue;
        }
      }

      cellXmls.push(inlineStrCell(ref, 0, String(cell)));
    }

    rowChunks.push(`<row r="${rNum}">${cellXmls.join("")}</row>`);
  }

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <cols>${colsXml}</cols>
  <sheetData>${rowChunks.join("")}</sheetData>
</worksheet>`;
}

export async function buildMultiSheetXlsxBytes(sheets: ExcelSheetInput[]): Promise<Uint8Array> {
  const safeSheets = sheets.length > 0 ? sheets : [{ name: "1-", rows: [] }];
  const usedNames = new Set<string>();
  const resolved = safeSheets.map((s, idx) => ({
    name: sanitizeSheetName(s.name, idx, usedNames),
    rows: s.rows,
  }));

  const sheetOverrides = resolved
    .map(
      (_, idx) =>
        `  <Override PartName="/xl/worksheets/sheet${idx + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
    )
    .join("\n");

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
${sheetOverrides}
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>`;

  const sheetDecls = resolved
    .map((s, idx) => `    <sheet name="${escapeXml(s.name)}" sheetId="${idx + 1}" r:id="rId${idx + 1}"/>`)
    .join("\n");

  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
${sheetDecls}
  </sheets>
</workbook>`;

  const sheetRels = resolved
    .map(
      (_, idx) =>
        `  <Relationship Id="rId${idx + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${idx + 1}.xml"/>`,
    )
    .join("\n");

  const workbookRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
${sheetRels}
  <Relationship Id="rId${resolved.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

  const entries: Array<{ name: string; data: Uint8Array }> = [
    { name: "[Content_Types].xml", data: textEncoder.encode(contentTypesXml) },
    { name: "_rels/.rels", data: textEncoder.encode(ROOT_RELS_XML) },
    { name: "xl/workbook.xml", data: textEncoder.encode(workbookXml) },
    { name: "xl/_rels/workbook.xml.rels", data: textEncoder.encode(workbookRelsXml) },
    { name: "xl/styles.xml", data: textEncoder.encode(STYLES_XML) },
  ];

  for (let idx = 0; idx < resolved.length; idx++) {
    entries.push({
      name: `xl/worksheets/sheet${idx + 1}.xml`,
      data: textEncoder.encode(buildWorksheetXml(resolved[idx]!.rows)),
    });
  }

  return buildZipArchiveBytes(entries);
}

export async function buildTabularXlsxBytes(rows: ExcelCell[][], sheetName = "1-"): Promise<Uint8Array> {
  return buildMultiSheetXlsxBytes([{ name: sheetName, rows }]);
}

export async function downloadMultiSheetExcelFile(filename: string, sheets: ExcelSheetInput[]): Promise<void> {
  const bytes = await buildMultiSheetXlsxBytes(sheets);
  const blob = new Blob([bytes as unknown as BlobPart], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = normalizeXlsxFilename(filename);
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function downloadExcelFile(filename: string, rows: ExcelCell[][], sheetName = "1-"): void {
  void downloadMultiSheetExcelFile(filename, [{ name: sheetName, rows }]);
}

function colLetterToIndex(letters: string): number {
  let idx = 0;
  for (let i = 0; i < letters.length; i++) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64);
  }
  return idx - 1;
}

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

async function inflateRawBytes(data: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === "function") {
    const ds = new DecompressionStream("deflate-raw");
    const writer = ds.writable.getWriter();
    void writer.write(data as unknown as BufferSource);
    void writer.close();
    const out = await new Response(ds.readable).arrayBuffer();
    return new Uint8Array(out);
  }
  throw new Error("此瀏覽器不支援壓縮檔解壓 (DecompressionStream)");
}

async function readZipEntries(buf: ArrayBuffer): Promise<Map<string, Uint8Array>> {
  const bytes = new Uint8Array(buf);
  const dv = new DataView(buf);
  const dec = new TextDecoder("utf-8");
  const out = new Map<string, Uint8Array>();

  // Locate EOCD
  let eocdPos = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) {
      eocdPos = i;
      break;
    }
  }
  if (eocdPos < 0) {
    throw new Error("非有效 ZIP / XLSX 檔案");
  }

  const cdOffset = dv.getUint32(eocdPos + 16, true);
  const cdCount = dv.getUint16(eocdPos + 10, true);
  let pos = cdOffset;
  for (let i = 0; i < cdCount; i++) {
    if (pos + 46 > bytes.length || dv.getUint32(pos, true) !== 0x02014b50) break;
    const method = dv.getUint16(pos + 10, true);
    const compSize = dv.getUint32(pos + 20, true);
    const nameLen = dv.getUint16(pos + 28, true);
    const extraLen = dv.getUint16(pos + 30, true);
    const commentLen = dv.getUint16(pos + 32, true);
    const localOffset = dv.getUint32(pos + 42, true);
    const name = dec.decode(bytes.subarray(pos + 46, pos + 46 + nameLen));
    pos += 46 + nameLen + extraLen + commentLen;

    if (localOffset + 30 > bytes.length) continue;
    const lNameLen = dv.getUint16(localOffset + 26, true);
    const lExtraLen = dv.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
    const rawSlice = bytes.subarray(dataStart, dataStart + compSize);
    if (method === 0) {
      out.set(name, rawSlice);
    } else if (method === 8) {
      out.set(name, await inflateRawBytes(rawSlice));
    }
  }
  return out;
}

export async function parseExcelXlsxBytes(buf: ArrayBuffer): Promise<string[][]> {
  const dec = new TextDecoder("utf-8");
  const bytes = new Uint8Array(buf);
  const isZip = bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;

  if (!isZip) {
    // Tab or comma-separated plain text fallback
    const text = dec.decode(bytes).replace(/^\uFEFF/, "");
    return text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => line.split(line.includes("\t") ? "\t" : ",").map((c) => c.trim().replace(/^"|"$/g, "")));
  }

  const entries = await readZipEntries(buf);
  const sharedStrings: string[] = [];
  const ssBytes = entries.get("xl/sharedStrings.xml");
  if (ssBytes) {
    const ssXml = dec.decode(ssBytes);
    const siMatches = ssXml.match(/<si\b[^>]*>[\s\S]*?<\/si>/g) ?? [];
    for (const si of siMatches) {
      const tMatches = si.match(/<t\b[^>]*>([\s\S]*?)<\/t>/g) ?? [];
      const joined = tMatches
        .map((t) => decodeXmlEntities(t.replace(/<t\b[^>]*>/, "").replace(/<\/t>$/, "")))
        .join("");
      sharedStrings.push(joined);
    }
  }

  const sheetKey =
    Array.from(entries.keys())
      .filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k))
      .sort()[0] ?? "xl/worksheets/sheet1.xml";
  const sheetBytes = entries.get(sheetKey);
  if (!sheetBytes) throw new Error("Excel 檔案內找不到工作表");

  const sheetXml = dec.decode(sheetBytes);
  const rowsOut: string[][] = [];
  const rowMatches = sheetXml.match(/<row\b[^>]*>[\s\S]*?<\/row>/g) ?? [];
  for (const rowXml of rowMatches) {
    const cells: string[] = [];
    const cellRegex = /<c\b([^>]*)>([\s\S]*?)<\/c>/g;
    let m: RegExpExecArray | null;
    while ((m = cellRegex.exec(rowXml)) !== null) {
      const attrs = m[1] ?? "";
      const inner = m[2] ?? "";
      const rAttr = /\br="([A-Z]+)\d+"/i.exec(attrs);
      const tAttr = /\bt="([^"]+)"/i.exec(attrs);
      const colIdx = rAttr ? colLetterToIndex(rAttr[1]!.toUpperCase()) : cells.length;
      const cellType = tAttr ? tAttr[1] : "";

      let val = "";
      if (cellType === "inlineStr") {
        const tMatch = /<t\b[^>]*>([\s\S]*?)<\/t>/.exec(inner);
        val = tMatch ? decodeXmlEntities(tMatch[1]!) : "";
      } else {
        const vMatch = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(inner);
        const rawV = vMatch ? decodeXmlEntities(vMatch[1]!) : "";
        if (cellType === "s") {
          val = sharedStrings[Number(rawV)] ?? "";
        } else {
          val = rawV;
        }
      }
      while (cells.length <= colIdx) cells.push("");
      cells[colIdx] = val.trim();
    }
    if (cells.some((c) => c !== "")) rowsOut.push(cells);
  }
  return rowsOut;
}
