import { execFile } from "node:child_process";
import { promisify } from "node:util";
import mysql from "mysql2/promise";
import { validateDatabaseUrl } from "./client";

const execFileAsync = promisify(execFile);

const ERUN_KEY = [1, 2, 2, 3, 1, 2, 4, 3, 2, 1];
function decodeLegacy(s: string | null | undefined): string {
  if (!s) return "";
  let out = "";
  for (let i = 0; i < s.length; i++) {
    out += String.fromCharCode(s.charCodeAt(i) - ERUN_KEY[i % 10]!);
  }
  return out.trim();
}

function encodeLegacy(s: string): string {
  let out = "";
  for (let i = 0; i < s.length; i++) {
    out += String.fromCharCode(s.charCodeAt(i) + ERUN_KEY[i % 10]!);
  }
  return out;
}

async function queryMssqlJson<T>(dbName: string, sqlText: string): Promise<T[] | null> {
  const server = process.env.LEGACY_MSSQL_SERVER ?? "tcp:localhost,2343";
  try {
    const { stdout } = await execFileAsync(
      "sqlcmd",
      [
        "-S",
        server,
        "-d",
        dbName,
        "-E",
        "-C",
        "-f",
        "65001",
        "-y",
        "0",
        "-Q",
        `SET NOCOUNT ON; ${sqlText} FOR JSON PATH, INCLUDE_NULL_VALUES;`,
      ],
      { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: 45_000 },
    );
    const trimmed = stdout.replace(/^\uFEFF/, "").replace(/\r?\n/g, "").trim();
    if (!trimmed.startsWith("[")) return null;
    return JSON.parse(trimmed) as T[];
  } catch {
    return null;
  }
}

function clamp(val: string | null | undefined, maxLen: number): string {
  return (val ?? "").trim().slice(0, maxLen);
}

function parseRatePct(label: string): number {
  const m = /(\d+(?:\.\d+)?)\s*%/.exec(label);
  return m ? Math.min(100, Math.max(0, Number(m[1]))) : 0;
}

async function main() {
  const parsedUrl = validateDatabaseUrl(process.env.DATABASE_URL);
  const gsDb = process.env.LEGACY_GS_DATABASE ?? "DataGSHarpS1V47";
  const gxDb = process.env.LEGACY_GX_DATABASE ?? "DataGXHarpS1V47";

  const supRows = await queryMssqlJson<{
    ID: string;
    TL2: string | null;
    MC: string | null;
    EM: string | null;
    AD1L1: string | null;
    AD1L2: string | null;
    AD1L3: string | null;
    RE1L: string | null;
  }>(
    gsDb,
    "SELECT RTRIM(ID) AS ID, TL2, MC, EM, AD1L1, AD1L2, AD1L3, RE1L FROM dbo.StaffCounterparty WHERE RTRIM(TP) = '1'",
  );
  if (!supRows) {
    console.log(JSON.stringify({ ok: true, skipped: true, reason: "Legacy MSSQL unreachable or empty" }));
    return;
  }

  const custRows =
    (await queryMssqlJson<{
      ID: string;
      TL2: string | null;
      MC: string | null;
      RC2: number | null;
      RE1L: string | null;
    }>(
      gsDb,
      "SELECT RTRIM(ID) AS ID, TL2, MC, ISNULL(RC2, 0) AS RC2, RE1L FROM dbo.StaffCounterparty WHERE RTRIM(TP) = '2' AND (ISNULL(TL2,'')<>'' OR ISNULL(MC,'')<>'' OR ISNULL(RC2,0)<>0 OR ISNULL(RE1L,'')<>'')",
    )) ?? [];

  const prodLocRows =
    (await queryMssqlJson<{ BC: string; LOC: string | null }>(
      gsDb,
      "SELECT RTRIM(BC) AS BC, RTRIM(ISNULL(LOC,'')) AS LOC FROM dbo.ProductOnSale WHERE ISNULL(LOC,'') <> ''",
    )) ?? [];

  const discReasonRaw =
    (await queryMssqlJson<{ KY: number; D1L: string | null; D2L: string | null }>(
      gsDb,
      `SELECT KY, D1L, D2L FROM dbo.CustomerData WHERE TP = '${encodeLegacy("DiscountReason")}' AND SN = 0 ORDER BY SQ, KY`,
    )) ?? [];

  const districtRows =
    (await queryMssqlJson<{ KY: number; D1L: string | null; D2L: string | null }>(
      gsDb,
      "SELECT KY, RTRIM(ISNULL(D1L,'')) AS D1L, RTRIM(ISNULL(D2L,'')) AS D2L FROM dbo.CustomerSetting WHERE RTRIM(TP) = 'SCRC2' ORDER BY SQ, KY",
    )) ?? [];

  const scInfoRows =
    (await queryMssqlJson<{ TP: string; KY: number; IMG: string | null; D1L: string | null; D2L: string | null }>(
      gsDb,
      "SELECT RTRIM(TP) AS TP, KY, RTRIM(ISNULL(IMG,'')) AS IMG, RTRIM(ISNULL(D1L,'')) AS D1L, RTRIM(ISNULL(D2L,'')) AS D2L FROM dbo.CustomerSetting WHERE RTRIM(TP) LIKE 'SCINFO%' ORDER BY TP, SQ, KY",
    )) ?? [];

  const msgRows =
    (await queryMssqlJson<{ D1L: string | null; D2L: string | null }>(
      gsDb,
      "SELECT RTRIM(ISNULL(D1L,'')) AS D1L, RTRIM(ISNULL(D2L,'')) AS D2L FROM dbo.CustomerSetting WHERE RTRIM(TP) = 'MessageToCustomer' ORDER BY KY",
    )) ?? [];

  const dlyDefRows =
    (await queryMssqlJson<{ IMG: string | null; D1L: string | null }>(
      gsDb,
      "SELECT RTRIM(ISNULL(IMG,'')) AS IMG, RTRIM(ISNULL(D1L,'')) AS D1L FROM dbo.CustomerSetting WHERE RTRIM(TP) = 'DeliveryDefault'",
    )) ?? [];

  const singleCdRows =
    (await queryMssqlJson<{ TP: string; D1L: string | null }>(
      gsDb,
      `SELECT TP, D1L FROM dbo.CustomerData WHERE TP IN (${[
        "BillItemRound",
        "BillTotalRound",
        "AllowNegStockSelling",
        "MaxChgPriceAmt",
        "AllowZeroDeposit",
        "CancelReasonMandatory",
        "DiscReasonMandatory",
        "DEPrintItemBill",
        "DEPrintShopBills",
        "AuthorityShowCost",
        "AutCancel",
        "AutIBill",
        "VDAShowAmtAuthority",
        "VDAShowCostAuthority",
      ]
        .map((k) => `'${encodeLegacy(k)}'`)
        .join(",")})`,
    )) ?? [];

  const ldRows =
    (await queryMssqlJson<{ TP: string; D1L: string | null }>(
      gxDb,
      `SELECT TP, D1L FROM dbo.LocalData WHERE TP IN ('${encodeLegacy("RetentionDays")}')`,
    )) ?? [];

  const conn = await mysql.createConnection({ uri: parsedUrl.toString(), timezone: "+08:00" });
  try {
    // 1. Update suppliers
    let suppliersUpdated = 0;
    for (const s of supRows) {
      const id = clamp(s.ID, 32);
      if (!id) continue;
      const phone2 = clamp(s.TL2, 40);
      const contactName = clamp(s.MC, 120);
      const email = clamp(s.EM, 160);
      const address = clamp([s.AD1L1, s.AD1L2, s.AD1L3].map((x) => (x ?? "").trim()).filter(Boolean).join(", "), 300);
      const remarks = clamp(s.RE1L, 300);
      if (!phone2 && !contactName && !email && !address && !remarks) continue;
      const [res] = await conn.query(
        "UPDATE suppliers SET phone2 = ?, contact_name = ?, email = ?, address = ?, remarks = ? WHERE legacy_id = ?",
        [phone2, contactName, email, address, remarks, id],
      );
      if ((res as { affectedRows?: number }).affectedRows) {
        suppliersUpdated += Number((res as { affectedRows: number }).affectedRows);
      }
    }

    // 2. Update customers (batched CASE)
    let customersUpdated = 0;
    const chunkSize = 100;
    for (let i = 0; i < custRows.length; i += chunkSize) {
      const chunk = custRows.slice(i, i + chunkSize);
      const ids: string[] = [];
      const p2Cases: string[] = [];
      const p2Params: unknown[] = [];
      const mcCases: string[] = [];
      const mcParams: unknown[] = [];
      const rcCases: string[] = [];
      const rcParams: unknown[] = [];
      const rmCases: string[] = [];
      const rmParams: unknown[] = [];
      for (const c of chunk) {
        const id = clamp(c.ID, 32);
        if (!id) continue;
        ids.push(id);
        p2Cases.push("WHEN ? THEN ?");
        p2Params.push(id, clamp(c.TL2, 40));
        mcCases.push("WHEN ? THEN ?");
        mcParams.push(id, clamp(c.MC, 120));
        rcCases.push("WHEN ? THEN ?");
        rcParams.push(id, Math.max(0, Number(c.RC2 ?? 0)));
        rmCases.push("WHEN ? THEN ?");
        rmParams.push(id, clamp(c.RE1L, 300));
      }
      if (ids.length === 0) continue;
      const inPlaceholders = ids.map(() => "?").join(", ");
      const [res] = await conn.query(
        `UPDATE customers SET
          phone2 = CASE legacy_id ${p2Cases.join(" ")} ELSE phone2 END,
          contact_name = CASE legacy_id ${mcCases.join(" ")} ELSE contact_name END,
          district_code = CASE legacy_id ${rcCases.join(" ")} ELSE district_code END,
          remarks = CASE legacy_id ${rmCases.join(" ")} ELSE remarks END
         WHERE legacy_id IN (${inPlaceholders})`,
        [...p2Params, ...mcParams, ...rcParams, ...rmParams, ...ids],
      );
      if ((res as { affectedRows?: number }).affectedRows) {
        customersUpdated += Number((res as { affectedRows: number }).affectedRows);
      }
    }

    // 3. Update products.shelf_location if any
    let prodLocUpdated = 0;
    for (const p of prodLocRows) {
      const bc = clamp(p.BC, 40);
      const loc = clamp(p.LOC, 80);
      if (!bc || !loc) continue;
      const [res] = await conn.query("UPDATE products SET shelf_location = ? WHERE barcode = ?", [loc, bc]);
      if ((res as { affectedRows?: number }).affectedRows) {
        prodLocUpdated += Number((res as { affectedRows: number }).affectedRows);
      }
    }

    // 4. Decode single CustomerData/LocalData params and seed app_settings if missing
    const cdMap = new Map<string, string>();
    for (const r of singleCdRows) {
      cdMap.set(decodeLegacy(r.TP), decodeLegacy(r.D1L));
    }
    const ldMap = new Map<string, string>();
    for (const r of ldRows) {
      ldMap.set(decodeLegacy(r.TP), decodeLegacy(r.D1L));
    }
    const dlyDateDays = Number(dlyDefRows.find((d) => d.IMG === "date")?.D1L ?? 3) || 3;
    const dlyPickupFlag = dlyDefRows.find((d) => d.IMG === "pickup")?.D1L === "1";

    const discountReasons = discReasonRaw
      .map((r) => {
        const zh = decodeLegacy(r.D1L);
        const en = decodeLegacy(r.D2L) || zh;
        return { code: Number(r.KY), labelZh: zh, labelEn: en, ratePct: parseRatePct(zh) || parseRatePct(en) };
      })
      .filter((r) => r.labelZh !== "");

    const erunPosParams = {
      billItemRound: cdMap.get("BillItemRound") || "1U",
      billTotalRound: cdMap.get("BillTotalRound") || "10U",
      allowNegStockSelling: cdMap.get("AllowNegStockSelling") !== "0",
      maxChgPriceAmt: Number(cdMap.get("MaxChgPriceAmt") ?? 1000000) || 1000000,
      allowZeroDeposit: cdMap.get("AllowZeroDeposit") !== "0",
      cancelReasonMandatory: cdMap.get("CancelReasonMandatory") !== "0",
      discReasonMandatory: cdMap.get("DiscReasonMandatory") === "1",
      messageToCustomerZh: msgRows[0]?.D1L?.trim() || "歡迎再次光臨",
      messageToCustomerEn: msgRows[0]?.D2L?.trim() || "Thank you for your purchase",
      defaultDeliveryDays: dlyDateDays,
      defaultDeliveryMode: dlyPickupFlag ? "pickup" : "deliver",
      dePrintItemBill: cdMap.get("DEPrintItemBill") !== "0",
      dePrintShopBills: cdMap.get("DEPrintShopBills") !== "0",
      retentionDays: Number(ldMap.get("RetentionDays") ?? 120) || 120,
      authorityThresholds: {
        showCost: Number(cdMap.get("AuthorityShowCost") ?? 4) || 4,
        cancelLine: Number(cdMap.get("AutCancel") ?? 1) || 1,
        issueInvoice: Number(cdMap.get("AutIBill") ?? 2) || 2,
        holdBill: 2,
        vdaShowAmt: Number(cdMap.get("VDAShowAmtAuthority") ?? 3) || 3,
        vdaShowCost: Number(cdMap.get("VDAShowCostAuthority") ?? 4) || 4,
      },
      discountReasons,
    };

    const [existingParams] = await conn.query(
      "SELECT id FROM app_settings WHERE shop_id = 0 AND setting_key = 'erun_pos_params' LIMIT 1",
    );
    if ((existingParams as Array<{ id: number }>).length === 0) {
      await conn.query(
        "INSERT INTO app_settings (shop_id, setting_key, setting_value) VALUES (0, 'erun_pos_params', CAST(? AS JSON))",
        [JSON.stringify(erunPosParams)],
      );
    }

    const districts = districtRows.map((d) => ({
      code: Number(d.KY),
      nameZh: d.D1L || d.D2L || String(d.KY),
      nameEn: d.D2L || d.D1L || String(d.KY),
    }));
    const scHeaders = scInfoRows.filter((r) => r.TP === "SCINFO");
    const scInfoFields = scHeaders.map((h) => {
      const optTp = `SCINFO${String(h.KY).padStart(2, "0")}`;
      const opts = scInfoRows
        .filter((o) => o.TP === optTp)
        .map((o) => ({ key: Number(o.KY), labelZh: o.D1L || o.D2L, labelEn: o.D2L || o.D1L }));
      return {
        key: optTp,
        inputType: (h.IMG ?? "").trim() === "opt" ? "select" : "checkbox",
        labelZh: h.D1L || h.D2L,
        labelEn: h.D2L || h.D1L,
        options: opts,
      };
    });

    const [existingSchema] = await conn.query(
      "SELECT id FROM app_settings WHERE shop_id = 0 AND setting_key = 'erun_crm_schema' LIMIT 1",
    );
    if ((existingSchema as Array<{ id: number }>).length === 0) {
      await conn.query(
        "INSERT INTO app_settings (shop_id, setting_key, setting_value) VALUES (0, 'erun_crm_schema', CAST(? AS JSON))",
        [JSON.stringify({ districts, scInfoFields })],
      );
    }

    console.log(
      JSON.stringify({
        ok: true,
        suppliersScanned: supRows.length,
        suppliersUpdated,
        customersScanned: custRows.length,
        customersUpdated,
        prodLocUpdated,
        discountReasonsCount: discountReasons.length,
        districtsCount: districts.length,
        scInfoFieldsCount: scInfoFields.length,
      }),
    );
  } finally {
    await conn.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
