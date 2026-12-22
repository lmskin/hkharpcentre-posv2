import { inflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { formatLegacyByBill, splitDeliveryAddressLines } from "./transactions";
import { formatLegacyDocumentNumber } from "./sequence";
import { buildLegacyXlsxBuffer, colIndexToLetter, dateYmdToExcelSerial } from "./legacy-xlsx";
import type { LegacySheetReport } from "./legacy-reports";

function unzipEntries(zipBuf: Buffer): Map<string, string> {
  const entries = new Map<string, string>();
  let offset = 0;
  while (offset + 30 <= zipBuf.length) {
    const sig = zipBuf.readUInt32LE(offset);
    if (sig !== 0x04034b50) break;
    const compSize = zipBuf.readUInt32LE(offset + 18);
    const nameLen = zipBuf.readUInt16LE(offset + 26);
    const extraLen = zipBuf.readUInt16LE(offset + 28);
    const name = zipBuf.subarray(offset + 30, offset + 30 + nameLen).toString("utf8");
    const dataStart = offset + 30 + nameLen + extraLen;
    const compressed = zipBuf.subarray(dataStart, dataStart + compSize);
    const raw = inflateRawSync(compressed).toString("utf8");
    entries.set(name, raw);
    offset = dataStart + compSize;
  }
  return entries;
}

describe("Legacy POS report formatting & OpenXML XLSX builder", () => {
  it("formats legacy 19-char RL keys to 11-char ByBill identifiers", () => {
    expect(formatLegacyByBill("R992609010110127547")).toBe("R9901127547");
    expect(formatLegacyByBill("T122610060110101326")).toBe("T1201101326");
    expect(formatLegacyByBill("T232610020110111601")).toBe("T2301111601");
    expect(formatLegacyByBill("POS-0203-0030001")).toBe("POS-0203-0030001");
    expect(formatLegacyByBill("R9901130005")).toBe("R9901130005");
  });

  it("generates legacy-format document numbers (R99011XXXXX, T23011XXXXX, etc.)", () => {
    expect(formatLegacyDocumentNumber({ docType: "RETAIL_SALE", legacySn: 1, legacyMn: 1, seq: 30005 })).toBe("R9901130005");
    expect(formatLegacyDocumentNumber({ docType: "SALES_INVOICE", legacySn: 1, legacyMn: 1, seq: 20001 })).toBe("T2301120001");
    expect(formatLegacyDocumentNumber({ docType: "SALES_RETURN", legacySn: 1, legacyMn: 1, seq: 1001 })).toBe("R0901101001");
    expect(formatLegacyDocumentNumber({ docType: "PETTY_PAYOUT", legacySn: 1, legacyMn: 1, seq: 2001 })).toBe("T1201102001");
    expect(formatLegacyDocumentNumber({ docType: "GOODS_RECEIPT", legacySn: 0, legacyMn: 1, seq: 708 })).toBe("T0100100708");
    expect(formatLegacyDocumentNumber({ docType: "WRITE_OFF", legacySn: 1, legacyMn: 2, seq: 123 })).toBe("T1001200123");
    expect(formatLegacyDocumentNumber({ docType: "RETAIL_SALE", legacySn: 1, legacyMn: 1, seq: 100000 })).toBe("R99011100000");
  });

  it("splits delivery addresses across up to 3 lines", () => {
    expect(splitDeliveryAddressLines("")).toEqual(["", "", ""]);
    expect(splitDeliveryAddressLines("Flat E, Central")).toEqual(["Flat E, Central", "", ""]);
    expect(splitDeliveryAddressLines("Flat E\nTower 5")).toEqual(["Flat E", "Tower 5", ""]);
    expect(splitDeliveryAddressLines("Flat E\nTower 5\nChai Wan\nHK")).toEqual([
      "Flat E",
      "Tower 5",
      "Chai Wan, HK",
    ]);
  });

  it("converts column indices and YYYY-MM-DD dates to Excel serials", () => {
    expect(colIndexToLetter(0)).toBe("A");
    expect(colIndexToLetter(25)).toBe("Z");
    expect(colIndexToLetter(26)).toBe("AA");
    expect(dateYmdToExcelSerial("2026-10-02")).toBe(46297);
    expect(dateYmdToExcelSerial("2026-10-03")).toBe(46298);
    expect(dateYmdToExcelSerial(" ")).toBeNull();
  });

  it("generates a valid OpenXML workbook with #CCCCFF/#E0FFE0 styles, merged headers, and serial dates", () => {
    const sampleReport: LegacySheetReport = {
      reportId: "daily_payment",
      fileBaseName: "Daily Payment",
      titleZh: "每日收款報表",
      titleEn: "Daily Payment",
      requiresDateRange: true,
      supportsDateBasis: true,
      dateBasis: "fulfilled",
      fromDate: "2026-10-01",
      toDate: "2026-10-31",
      headerLine1: "欄標題:  付款方法   /  內容:  金額 | 營業日  [2026/10/1 - 2026/10/31]",
      headerLine2: "列標題: / 按日",
      columns: [
        { key: "byDay", label: "按日", kind: "dimension_date", widthChars: 11, align: "left" },
        { key: "CASH", label: "現金", kind: "currency", widthChars: 10, align: "right" },
        { key: "DLY_BAL", label: "送貨尾數", kind: "currency", widthChars: 11, align: "right" },
        { key: "total", label: "總計", kind: "total_currency", widthChars: 13, align: "right" },
      ],
      rows: [
        ["2026-10-02", 180.5, "-", 180.5],
        ["2026-10-03", null, "-", 0],
      ],
      grandTotalRow: ["總計", 180.5, null, 180.5],
    };

    const buf = buildLegacyXlsxBuffer(sampleReport);
    expect(buf.subarray(0, 4)).toEqual(Buffer.from([0x50, 0x4b, 0x03, 0x04]));

    const zipEntries = unzipEntries(buf);
    expect(zipEntries.has("[Content_Types].xml")).toBe(true);
    expect(zipEntries.get("xl/workbook.xml")).toContain('name="1-"');
    expect(zipEntries.get("xl/workbook.xml")).toContain('name="2-工作表1"');

    const styles = zipEntries.get("xl/styles.xml")!;
    expect(styles).toContain('patternType="gray125"');
    expect(styles).toContain('rgb="FFCCCCFF"');
    expect(styles).toContain('rgb="FFE0FFE0"');

    const sheet1 = zipEntries.get("xl/worksheets/sheet1.xml")!;
    expect(sheet1).toContain('<mergeCell ref="A1:D1"/>');
    expect(sheet1).toContain('<mergeCell ref="A2:D2"/>');
    expect(sheet1).toContain('<c r="A5" s="3"><v>46297</v></c>');
    expect(sheet1).toContain('<c r="A6" s="3"><v>46298</v></c>');
    expect(sheet1).toContain('<c r="D7" s="6"><v>180.5</v></c>');
  });
});
