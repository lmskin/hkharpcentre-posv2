import { execFile } from "node:child_process";
import { promisify } from "node:util";
import mysql from "mysql2/promise";
import { validateDatabaseUrl } from "./client";

const execFileAsync = promisify(execFile);

async function queryMssqlProducts(): Promise<
  Array<{ BC: string; C1S1: number; SN1L: string; RE: string; ROL: number }> | null
> {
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
        "SET NOCOUNT ON; SELECT RTRIM(BC) AS BC, ISNULL(C1S1, 0) AS C1S1, RTRIM(ISNULL(SN1L,'')) AS SN1L, RTRIM(ISNULL(RE,'')) AS RE, ISNULL(ROL, 0) AS ROL FROM dbo.ProductOnSale FOR JSON PATH, INCLUDE_NULL_VALUES;",
      ],
      { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: 30_000 },
    );
    const trimmed = stdout.replace(/^\uFEFF/, "").replace(/\r?\n/g, "").trim();
    if (!trimmed.startsWith("[")) return null;
    return JSON.parse(trimmed) as Array<{ BC: string; C1S1: number; SN1L: string; RE: string; ROL: number }>;
  } catch {
    return null;
  }
}

async function main() {
  const parsedUrl = validateDatabaseUrl(process.env.DATABASE_URL);
  const rows = await queryMssqlProducts();
  if (!rows) {
    console.log(JSON.stringify({ ok: true, skipped: true, reason: "Legacy MSSQL unreachable or empty" }));
    return;
  }

  const conn = await mysql.createConnection({ uri: parsedUrl.toString(), timezone: "+08:00" });
  try {
    // Only update rows that actually have non-default legacy values to minimize remote round-trips
    const meaningful = rows.filter((r) => {
      const c1s1 = Math.max(0, Math.round(Number(r.C1S1 ?? 0)));
      const sn = String(r.SN1L ?? "").trim();
      const re = String(r.RE ?? "").trim();
      const rol = Math.max(0, Math.round(Number(r.ROL ?? 0)));
      return c1s1 > 0 || sn !== "" || re !== "" || rol > 0;
    });

    let updated = 0;
    const chunkSize = 100;
    for (let i = 0; i < meaningful.length; i += chunkSize) {
      const chunk = meaningful.slice(i, i + chunkSize);
      const bcs: string[] = [];
      const c1s1Cases: string[] = [];
      const c1s1Params: unknown[] = [];
      const snCases: string[] = [];
      const snParams: unknown[] = [];
      const reCases: string[] = [];
      const reParams: unknown[] = [];
      const rolCases: string[] = [];
      const rolParams: unknown[] = [];

      for (const r of chunk) {
        const bc = String(r.BC ?? "").trim().slice(0, 40);
        if (!bc) continue;
        bcs.push(bc);
        c1s1Cases.push("WHEN ? THEN ?");
        c1s1Params.push(bc, Math.max(0, Math.round(Number(r.C1S1 ?? 0))));
        snCases.push("WHEN ? THEN ?");
        snParams.push(bc, String(r.SN1L ?? "").trim().slice(0, 120));
        reCases.push("WHEN ? THEN ?");
        reParams.push(bc, String(r.RE ?? "").trim().slice(0, 500));
        rolCases.push("WHEN ? THEN ?");
        rolParams.push(bc, Math.max(0, Math.round(Number(r.ROL ?? 0))));
      }
      if (bcs.length === 0) continue;
      const placeholders = bcs.map(() => "?").join(", ");
      const [res] = await conn.query(
        `UPDATE products SET
          legacy_c1s1 = CASE barcode ${c1s1Cases.join(" ")} ELSE legacy_c1s1 END,
          short_name = CASE barcode ${snCases.join(" ")} ELSE short_name END,
          remarks = CASE barcode ${reCases.join(" ")} ELSE remarks END,
          min_stock = CASE barcode ${rolCases.join(" ")} ELSE min_stock END
         WHERE barcode IN (${placeholders})`,
        [...c1s1Params, ...snParams, ...reParams, ...rolParams, ...bcs],
      );
      if ((res as { affectedRows?: number }).affectedRows) {
        updated += Number((res as { affectedRows: number }).affectedRows);
      }
    }
    console.log(JSON.stringify({ ok: true, scanned: rows.length, meaningful: meaningful.length, updated }));
  } finally {
    await conn.end();
  }
}

main().catch((err) => {
  console.error("Backfill failed:", err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
