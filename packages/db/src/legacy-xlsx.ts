import { deflateRawSync } from "node:zlib";
import type { LegacySheetReport } from "./legacy-reports";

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

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function buildZipArchive(entries: Array<{ name: string; data: Buffer }>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, "utf8");
    const compressed = deflateRawSync(entry.data);
    const crc = crc32(entry.data);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6);
    localHeader.writeUInt16LE(8, 8);
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0x5421, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(entry.data.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, compressed);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(8, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0x5421, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(entry.data.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compressed.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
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

export function dateYmdToExcelSerial(ymd: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd.trim());
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const utc = Date.UTC(y, mo - 1, d);
  const epoch = Date.UTC(1899, 11, 30);
  return Math.floor((utc - epoch) / 86_400_000);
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

const CONTENT_TYPES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>`;

const ROOT_RELS_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

const WORKBOOK_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="1-" sheetId="1" r:id="rId1"/>
    <sheet name="2-工作表1" sheetId="2" r:id="rId2"/>
  </sheets>
</workbook>`;

const WORKBOOK_RELS_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

// Excel OpenXML requires fill 0=none, fill 1=gray125; custom fills start at index 2 (FFCCCCFF) and 3 (FFE0FFE0).
const STYLES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <numFmts count="2">
    <numFmt numFmtId="164" formatCode="#,###,##0.00"/>
    <numFmt numFmtId="165" formatCode="#,###,##0"/>
  </numFmts>
  <fonts count="2">
    <font><sz val="9"/><name val="Times New Roman"/></font>
    <font><b/><sz val="9"/><name val="Times New Roman"/></font>
  </fonts>
  <fills count="4">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFCCCCFF"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFE0FFE0"/><bgColor indexed="64"/></patternFill></fill>
  </fills>
  <borders count="1">
    <border><left/><right/><top/><bottom/><diagonal/></border>
  </borders>
  <cellStyleXfs count="1">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>
  </cellStyleXfs>
  <cellXfs count="10">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="center"/></xf>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center"/></xf>
    <xf numFmtId="0" fontId="0" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center"/></xf>
    <xf numFmtId="14" fontId="0" fillId="2" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center"/></xf>
    <xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
    <xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
    <xf numFmtId="164" fontId="1" fillId="3" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
    <xf numFmtId="165" fontId="1" fillId="3" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
    <xf numFmtId="0" fontId="1" fillId="3" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center"/></xf>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
  </cellXfs>
</styleSheet>`;

const EMPTY_SHEET2_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData/></worksheet>`;

function buildSheet1Xml(report: LegacySheetReport): string {
  const colCount = Math.max(1, report.columns.length);
  const lastCol = colIndexToLetter(colCount - 1);

  const colsXml = report.columns
    .map((c, idx) => `<col min="${idx + 1}" max="${idx + 1}" width="${c.widthChars}" customWidth="1"/>`)
    .join("");

  const rowChunks: string[] = [];

  rowChunks.push(`<row r="1">${inlineStrCell("A1", 0, report.headerLine1)}</row>`);
  rowChunks.push(`<row r="2">${inlineStrCell("A2", 0, report.headerLine2)}</row>`);

  const headerCells = report.columns
    .map((c, idx) => inlineStrCell(`${colIndexToLetter(idx)}4`, 1, c.label))
    .join("");
  rowChunks.push(`<row r="4">${headerCells}</row>`);

  for (let rIdx = 0; rIdx < report.rows.length; rIdx++) {
    const rNum = rIdx + 5;
    const row = report.rows[rIdx]!;
    const cellXmls: string[] = [];

    for (let cIdx = 0; cIdx < colCount; cIdx++) {
      const col = report.columns[cIdx]!;
      const val = row[cIdx];
      const ref = `${colIndexToLetter(cIdx)}${rNum}`;

      if (col.kind === "dimension_date") {
        if (typeof val === "string") {
          const serial = dateYmdToExcelSerial(val);
          if (serial !== null) {
            cellXmls.push(numCell(ref, 3, serial));
          } else {
            cellXmls.push(inlineStrCell(ref, 2, val));
          }
        } else {
          cellXmls.push(`<c r="${ref}" s="2"/>`);
        }
        continue;
      }

      if (col.kind === "dimension") {
        if (val !== null && val !== undefined && val !== "") {
          cellXmls.push(inlineStrCell(ref, 2, String(val)));
        } else {
          cellXmls.push(`<c r="${ref}" s="2"/>`);
        }
        continue;
      }

      if (col.kind === "total_currency" || col.kind === "total_integer") {
        const sIdx = col.kind === "total_currency" ? 6 : 7;
        if (typeof val === "number") {
          cellXmls.push(numCell(ref, sIdx, val));
        } else if (typeof val === "string" && val !== "") {
          cellXmls.push(inlineStrCell(ref, 8, val));
        } else {
          cellXmls.push(`<c r="${ref}" s="8"/>`);
        }
        continue;
      }

      if (typeof val === "number") {
        cellXmls.push(numCell(ref, col.kind === "currency" ? 4 : 5, val));
      } else if (typeof val === "string" && val !== "") {
        cellXmls.push(inlineStrCell(ref, 9, val));
      }
    }

    rowChunks.push(`<row r="${rNum}">${cellXmls.join("")}</row>`);
  }

  const gtRowNum = report.rows.length + 5;
  const gtCells: string[] = [];
  for (let cIdx = 0; cIdx < colCount; cIdx++) {
    const col = report.columns[cIdx]!;
    const val = report.grandTotalRow[cIdx];
    const ref = `${colIndexToLetter(cIdx)}${gtRowNum}`;
    const isIntCol = col.kind === "integer" || col.kind === "total_integer";
    if (typeof val === "number") {
      gtCells.push(numCell(ref, isIntCol ? 7 : 6, val));
    } else if (typeof val === "string" && val !== "") {
      gtCells.push(inlineStrCell(ref, 8, val));
    } else {
      gtCells.push(`<c r="${ref}" s="8"/>`);
    }
  }
  rowChunks.push(`<row r="${gtRowNum}">${gtCells.join("")}</row>`);

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <cols>${colsXml}</cols>
  <sheetData>${rowChunks.join("")}</sheetData>
  <mergeCells count="2">
    <mergeCell ref="A1:${lastCol}1"/>
    <mergeCell ref="A2:${lastCol}2"/>
  </mergeCells>
</worksheet>`;
}

/**
 * Generates an OpenXML (.xlsx) workbook buffer replicating the exact layout,
 * #CCCCFF / #E0FFE0 styling, number formats, and merged headers of the legacy POS reports.
 */
export function buildLegacyXlsxBuffer(report: LegacySheetReport): Buffer {
  return buildZipArchive([
    { name: "[Content_Types].xml", data: Buffer.from(CONTENT_TYPES_XML, "utf8") },
    { name: "_rels/.rels", data: Buffer.from(ROOT_RELS_XML, "utf8") },
    { name: "xl/workbook.xml", data: Buffer.from(WORKBOOK_XML, "utf8") },
    { name: "xl/_rels/workbook.xml.rels", data: Buffer.from(WORKBOOK_RELS_XML, "utf8") },
    { name: "xl/styles.xml", data: Buffer.from(STYLES_XML, "utf8") },
    { name: "xl/worksheets/sheet1.xml", data: Buffer.from(buildSheet1Xml(report), "utf8") },
    { name: "xl/worksheets/sheet2.xml", data: Buffer.from(EMPTY_SHEET2_XML, "utf8") },
  ]);
}
