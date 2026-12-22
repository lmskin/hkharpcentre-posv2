import { execFile } from "node:child_process";
import { promisify } from "node:util";
import mysql from "mysql2/promise";
import { validateDatabaseUrl } from "./client";

const execFileAsync = promisify(execFile);

async function queryMssqlJson<T>(sqlText: string): Promise<T[] | null> {
  const server = process.env.LEGACY_MSSQL_SERVER ?? "tcp:localhost,2343";
  const dbName = process.env.LEGACY_GS_DATABASE ?? "DataGSHarpS1V47";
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
      { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: 30_000 },
    );
    const trimmed = stdout.replace(/^\uFEFF/, "").replace(/\r?\n/g, "").trim();
    if (!trimmed.startsWith("[")) return null;
    return JSON.parse(trimmed) as T[];
  } catch {
    return null;
  }
}

async function main() {
  const parsedUrl = validateDatabaseUrl(process.env.DATABASE_URL);
  const secRows = await queryMssqlJson<{
    TP: string;
    KY: number;
    D1L: string;
    D2L: string;
    SQ: number;
  }>(
    "SELECT RTRIM(TP) AS TP, KY, RTRIM(ISNULL(D1L,'')) AS D1L, RTRIM(ISNULL(D2L,'')) AS D2L, ISNULL(SQ, 0) AS SQ FROM dbo.CustomerSetting WHERE RTRIM(TP) IN ('Category2', 'Category3')",
  );
  if (!secRows) {
    console.log(JSON.stringify({ ok: true, skipped: true, reason: "Legacy MSSQL unreachable or empty" }));
    return;
  }

  const prodRows =
    (await queryMssqlJson<{ BC: string; C2: number; C3: number }>(
      "SELECT RTRIM(BC) AS BC, ISNULL(C2, 0) AS C2, ISNULL(C3, 0) AS C3 FROM dbo.ProductOnSale WHERE ISNULL(C2, 0) <> 0 OR ISNULL(C3, 0) <> 0",
    )) ?? [];

  const districtRows =
    (await queryMssqlJson<{ D1L: string; D2L: string }>(
      "SELECT RTRIM(ISNULL(D1L,'')) AS D1L, RTRIM(ISNULL(D2L,'')) AS D2L FROM dbo.CustomerSetting WHERE RTRIM(TP) = 'DeliveryDistrict' ORDER BY SQ, KY",
    )) ?? [];
  const cancelRows =
    (await queryMssqlJson<{ zh: string }>(
      "SELECT RTRIM(ISNULL(dbo.Encrypt(D1L, 0),'')) AS zh FROM dbo.CustomerData WHERE dbo.Encrypt(TP, 0) = N'CancelReason' AND SN = 0 ORDER BY SQ, KY",
    )) ?? [];

  const conn = await mysql.createConnection({ uri: parsedUrl.toString(), timezone: "+08:00" });
  try {
    let secUpserted = 0;
    const secChunkSize = 100;
    for (let i = 0; i < secRows.length; i += secChunkSize) {
      const chunk = secRows.slice(i, i + secChunkSize);
      const placeholders = chunk.map(() => "(?, ?, ?, ?, ?, 1)").join(", ");
      const params: unknown[] = [];
      for (const r of chunk) {
        const kind = r.TP === "Category2" ? "C2" : "C3";
        const nameZh = (r.D1L || r.D2L || "NA").trim().slice(0, 160);
        const nameEn = (r.D2L || r.D1L || "NA").trim().slice(0, 160);
        params.push(kind, Math.max(0, Number(r.KY ?? 0)), nameZh, nameEn, Number(r.SQ ?? 0));
      }
      await conn.query(
        `INSERT INTO secondary_categories (kind, legacy_key, name_zh, name_en, sort_order, active) VALUES ${placeholders}
         ON DUPLICATE KEY UPDATE name_zh = VALUES(name_zh), name_en = VALUES(name_en), sort_order = VALUES(sort_order), active = 1`,
        params,
      );
      secUpserted += chunk.length;
    }

    let prodUpdated = 0;
    const prodChunkSize = 100;
    for (let i = 0; i < prodRows.length; i += prodChunkSize) {
      const chunk = prodRows.slice(i, i + prodChunkSize);
      const bcs: string[] = [];
      const c2Cases: string[] = [];
      const c2Params: unknown[] = [];
      const c3Cases: string[] = [];
      const c3Params: unknown[] = [];
      for (const p of chunk) {
        const bc = String(p.BC ?? "").trim().slice(0, 40);
        if (!bc) continue;
        bcs.push(bc);
        c2Cases.push("WHEN ? THEN ?");
        c2Params.push(bc, Math.max(0, Math.round(Number(p.C2 ?? 0))));
        c3Cases.push("WHEN ? THEN ?");
        c3Params.push(bc, Math.max(0, Math.round(Number(p.C3 ?? 0))));
      }
      if (bcs.length === 0) continue;
      const inPlaceholders = bcs.map(() => "?").join(", ");
      const [res] = await conn.query(
        `UPDATE products SET
          legacy_c2 = CASE barcode ${c2Cases.join(" ")} ELSE legacy_c2 END,
          legacy_c3 = CASE barcode ${c3Cases.join(" ")} ELSE legacy_c3 END
         WHERE barcode IN (${inPlaceholders})`,
        [...c2Params, ...c3Params, ...bcs],
      );
      if ((res as { affectedRows?: number }).affectedRows) {
        prodUpdated += Number((res as { affectedRows: number }).affectedRows);
      }
    }

    const districts = Array.from(
      new Set(districtRows.map((d) => (d.D1L || d.D2L).trim()).filter(Boolean)),
    );
    const cancels = Array.from(
      new Set(cancelRows.map((c) => c.zh.trim()).filter(Boolean)),
    );
    const presets = {
      deliveryDistricts:
        districts.length > 0 ? districts : ["香港島 (HK Island)", "九龍 (Kowloon)", "新界 (NT)", "離島 (Outlying)"],
      cancelReasons:
        cancels.length > 0 ? cancels : ["客人取消", "輸入錯誤", "缺貨取消", "更改貨品"],
      returnReasons: ["貨品損壞", "更換型號", "客人退貨", "保養維修"],
      disposalReasons: ["陳列損耗", "斷弦報銷", "過期/破損", "其他原因"],
      adjustmentReasons: ["盤點差異", "內部轉用", "收貨更正", "系統調整"],
    };
    await conn.query(
      "INSERT IGNORE INTO app_settings (shop_id, setting_key, setting_value) VALUES (0, 'bos_lookup_presets', ?)",
      [JSON.stringify(presets)],
    );

    console.log(
      JSON.stringify({
        ok: true,
        secondaryCategoriesUpserted: secUpserted,
        c2Count: secRows.filter((r) => r.TP === "Category2").length,
        c3Count: secRows.filter((r) => r.TP === "Category3").length,
        productsWithC2C3: prodRows.length,
        productsUpdated: prodUpdated,
        districtsCount: presets.deliveryDistricts.length,
        cancelReasonsCount: presets.cancelReasons.length,
      }),
    );
  } finally {
    await conn.end();
  }
}

main().catch((err) => {
  console.error("BOS C2/C3 backfill failed:", err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
