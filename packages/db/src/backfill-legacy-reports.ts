import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import mysql, { type Connection } from "mysql2/promise";
import { validateDatabaseUrl } from "./client";
import { formatLegacyByBill, splitDeliveryAddressLines } from "./transactions";

const execFileAsync = promisify(execFile);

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

async function querySqlcmdJson<T>(server: string, database: string, selectSql: string): Promise<T[]> {
  const cleanedSql = selectSql.trim().replace(/;+\s*$/, "");
  const fullSql = `SET NOCOUNT ON; ${cleanedSql} FOR JSON PATH, INCLUDE_NULL_VALUES;`;
  const { stdout } = await execFileAsync(
    "sqlcmd",
    ["-S", server, "-d", database, "-E", "-C", "-f", "65001", "-y", "0", "-Q", fullSql],
    { encoding: "utf8", maxBuffer: 128 * 1024 * 1024, timeout: 120_000 },
  );
  const payload = stdout.replace(/^\uFEFF/, "").replace(/\r?\n/g, "").trim();
  if (!payload) return [];
  return JSON.parse(payload) as T[];
}

function chunkArray<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

async function batchUpsert(
  conn: Connection,
  sqlPrefix: string,
  colCount: number,
  rows: unknown[][],
  sqlSuffix: string,
  batchSize = 500,
) {
  if (rows.length === 0) return;
  const placeholder = `(${new Array(colCount).fill("?").join(", ")})`;
  for (const chunk of chunkArray(rows, batchSize)) {
    const valuesSql = new Array(chunk.length).fill(placeholder).join(", ");
    const flat: unknown[] = [];
    for (const r of chunk) flat.push(...r);
    await conn.query(`${sqlPrefix} ${valuesSql} ${sqlSuffix}`, flat);
  }
}

async function main() {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  ensureLocalDatabaseUrlFromDotEnv(__dirname);
  const parsedUrl = validateDatabaseUrl(process.env.DATABASE_URL);
  const conn = await mysql.createConnection({
    uri: parsedUrl.toString(),
    timezone: "+08:00",
    decimalNumbers: false,
  });

  const legacyServer = process.env.LEGACY_MSSQL_SERVER ?? "tcp:localhost,2343";
  const legacyGx = process.env.LEGACY_GX_DATABASE ?? "DataGXHarpS1V47";

  try {
    // Step A: Pure MySQL backfill for POS_V2 and existing delivery_orders
    const [dlyRows] = await conn.query(
      `SELECT d.id, d.delivery_no, d.delivery_address, d.address_line1, d.scheduled_date, d.delivered_date, b.invoice_no, b.business_date
       FROM delivery_orders d
       INNER JOIN bills b ON b.id = d.bill_id`,
    );
    let mysqlDeliveryUpdated = 0;
    for (const r of dlyRows as Array<{
      id: number;
      delivery_no: string | null;
      delivery_address: string;
      address_line1: string;
      scheduled_date: Date | null;
      delivered_date: string | null;
      invoice_no: string;
      business_date: string;
    }>) {
      const [l1, l2, l3] = splitDeliveryAddressLines(r.delivery_address);
      const nextNo = r.delivery_no ?? `DLY-${r.invoice_no}`;
      const nextDate =
        r.delivered_date ??
        (r.scheduled_date
          ? new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Hong_Kong" }).format(new Date(r.scheduled_date))
          : r.business_date);
      if (!r.delivery_no || (!r.address_line1 && r.delivery_address) || !r.delivered_date) {
        await conn.query(
          `UPDATE delivery_orders
           SET delivery_no = COALESCE(delivery_no, ?),
               address_line1 = CASE WHEN address_line1 = '' THEN ? ELSE address_line1 END,
               address_line2 = CASE WHEN address_line1 = '' THEN ? ELSE address_line2 END,
               address_line3 = CASE WHEN address_line1 = '' THEN ? ELSE address_line3 END,
               delivered_date = COALESCE(delivered_date, ?)
           WHERE id = ?`,
          [nextNo, l1, l2, l3, nextDate, r.id],
        );
        mysqlDeliveryUpdated++;
      }
    }

    await conn.query(
      `UPDATE bills b
       LEFT JOIN delivery_orders d ON d.bill_id = b.id
       SET b.is_deposit_order = 1
       WHERE b.source_table = 'POS_V2'
         AND b.doc_type IN ('RETAIL_SALE', 'SALES_INVOICE', 'SALES_RETURN')
         AND b.status NOT IN ('cancelled', 'held')
         AND (b.doc_type = 'SALES_INVOICE' OR d.id IS NOT NULL OR b.payment_status IN ('unpaid', 'partial'))`,
    );

    const [posV2FulfillRes] = await conn.query(
      `UPDATE bills b
       LEFT JOIN delivery_orders d ON d.bill_id = b.id
       SET b.fulfilled_business_date = COALESCE(b.fulfilled_business_date, DATE_FORMAT(b.paid_at, '%Y-%m-%d'), b.business_date)
       WHERE b.source_table = 'POS_V2'
         AND b.status NOT IN ('cancelled', 'held')
         AND b.fulfilled_business_date IS NULL
         AND (
           b.doc_type NOT IN ('RETAIL_SALE', 'SALES_INVOICE', 'SALES_RETURN')
           OR (b.payment_status = 'paid' AND (d.id IS NULL OR d.delivery_status = 'delivered'))
         )`,
    );

    // Step B: Read-only V47 MSSQL enrichment if reachable
    let mssqlAvailable = false;
    try {
      await execFileAsync(
        "sqlcmd",
        ["-S", legacyServer, "-d", legacyGx, "-E", "-C", "-h", "-1", "-Q", "SET NOCOUNT ON; SELECT 1;"],
        { timeout: 5_000 },
      );
      mssqlAvailable = true;
    } catch {
      mssqlAvailable = false;
    }

    let mssqlBillsUpdated = 0;
    let mssqlPmtsUpdated = 0;
    let mssqlLinesUpdated = 0;
    let mssqlDeliveriesUpserted = 0;

    if (!mssqlAvailable) {
      await conn.query(
        `UPDATE bills
         SET fulfilled_business_date = COALESCE(fulfilled_business_date, DATE_FORMAT(paid_at, '%Y-%m-%d'), business_date)
         WHERE source_table = 'HistHeader'
           AND status NOT IN ('cancelled', 'held')
           AND payment_status = 'paid'
           AND fulfilled_business_date IS NULL`,
      );
    } else {
      const [billDbRows] = await conn.query("SELECT id, legacy_rl FROM bills WHERE legacy_rl IS NOT NULL");
      const billIdByRl = new Map<string, number>();
      for (const r of billDbRows as Array<{ id: number; legacy_rl: string }>) {
        billIdByRl.set(r.legacy_rl, r.id);
      }

      // 1. Backfill fulfilled_business_date, pickup_date, is_deposit_order on HistHeader bills
      interface RawHistHdr {
        RL: string;
        CF: boolean;
        CSTS: number;
        BSD: string;
        PUD: string;
        has_dep: number;
      }
      let lastRl = "";
      while (true) {
        const escapedLast = lastRl.replace(/'/g, "''");
        const chunk = await querySqlcmdJson<RawHistHdr>(
          legacyServer,
          legacyGx,
          `SELECT TOP 4000
             RTRIM(H.RL) AS RL,
             CAST(H.CF AS BIT) AS CF,
             ISNULL(H.CSTS, 5) AS CSTS,
             CONVERT(VARCHAR(10), ISNULL(H.BSD, H.BD), 120) AS BSD,
             CONVERT(VARCHAR(10), ISNULL(H.PUD, '1900-01-01'), 120) AS PUD,
             CASE WHEN EXISTS(SELECT 1 FROM dbo.HistPayment P2 WITH (NOLOCK) WHERE P2.RL = H.RL AND (P2.PM = 8 OR P2.PK >= 0)) THEN 1 ELSE 0 END AS has_dep
           FROM dbo.HistHeader H WITH (NOLOCK)
           WHERE H.RL > '${escapedLast}'
           ORDER BY H.RL`,
        );
        if (chunk.length === 0) break;

        const updates: unknown[][] = [];
        for (const h of chunk) {
          const billId = billIdByRl.get(h.RL);
          if (!billId) continue;
          const hasPickup = Boolean(h.PUD && h.PUD > "1900-01-01");
          const isDepositOrder = h.CSTS === 14 || hasPickup || h.has_dep === 1 ? 1 : 0;
          const fulfilled = !h.CF && h.CSTS === 5 ? h.BSD : null;
          const pickup = !h.CF && hasPickup ? h.PUD : null;
          updates.push([billId, fulfilled, pickup, isDepositOrder]);
        }

        if (updates.length > 0) {
          for (const sub of chunkArray(updates, 500)) {
            const ids = sub.map((u) => u[0]);
            const fCases = sub.map(() => "WHEN ? THEN ?").join(" ");
            const pCases = sub.map(() => "WHEN ? THEN ?").join(" ");
            const dCases = sub.map(() => "WHEN ? THEN ?").join(" ");
            const params: unknown[] = [];
            for (const u of sub) params.push(u[0], u[1]);
            for (const u of sub) params.push(u[0], u[2]);
            for (const u of sub) params.push(u[0], u[3]);
            params.push(...ids);
            const idPh = ids.map(() => "?").join(",");
            await conn.query(
              `UPDATE bills
               SET fulfilled_business_date = CASE id ${fCases} END,
                   pickup_date = CASE id ${pCases} END,
                   is_deposit_order = CASE id ${dCases} END
               WHERE id IN (${idPh})`,
              params,
            );
            mssqlBillsUpdated += sub.length;
          }
        }
        lastRl = chunk[chunk.length - 1]!.RL;
      }

      // 2. Backfill bill_payments.remarks from HistPayment.PF
      interface RawPmtRemark {
        RL: string;
        PK: number;
        PF: string;
      }
      const pmtRemRows = await querySqlcmdJson<RawPmtRemark>(
        legacyServer,
        legacyGx,
        `SELECT RTRIM(RL) AS RL, PK, RTRIM(PF) AS PF
         FROM dbo.HistPayment WITH (NOLOCK)
         WHERE PM <> 8 AND RTRIM(ISNULL(PF, '')) <> ''`,
      );
      for (const sub of chunkArray(pmtRemRows, 400)) {
        const valid = sub.filter((r) => billIdByRl.has(r.RL));
        if (valid.length === 0) continue;
        const cases = valid.map(() => "WHEN (bill_id = ? AND legacy_pk = ?) THEN ?").join(" ");
        const tuples = valid.map(() => "(?, ?)").join(", ");
        const params: unknown[] = [];
        for (const r of valid) params.push(billIdByRl.get(r.RL)!, r.PK, r.PF.slice(0, 255));
        for (const r of valid) params.push(billIdByRl.get(r.RL)!, r.PK);
        await conn.query(
          `UPDATE bill_payments
           SET remarks = CASE ${cases} ELSE remarks END
           WHERE (bill_id, legacy_pk) IN (${tuples})
             AND (remarks IS NULL OR remarks = '')`,
          params,
        );
        mssqlPmtsUpdated += valid.length;
      }

      // 3. Backfill bill_lines.notes from HistDetail.REM (especially Petty Cash XC=12)
      interface RawLineRem {
        RL: string;
        DK: number;
        REM: string;
      }
      const lineRemRows = await querySqlcmdJson<RawLineRem>(
        legacyServer,
        legacyGx,
        `SELECT RTRIM(RL) AS RL, DK, RTRIM(REM) AS REM
         FROM dbo.HistDetail WITH (NOLOCK)
         WHERE RTRIM(ISNULL(REM, '')) <> ''`,
      );
      for (const sub of chunkArray(lineRemRows, 400)) {
        const valid = sub.filter((r) => billIdByRl.has(r.RL));
        if (valid.length === 0) continue;
        const cases = valid.map(() => "WHEN (bill_id = ? AND legacy_dk = ?) THEN ?").join(" ");
        const tuples = valid.map(() => "(?, ?)").join(", ");
        const params: unknown[] = [];
        for (const r of valid) params.push(billIdByRl.get(r.RL)!, r.DK, r.REM.slice(0, 300));
        for (const r of valid) params.push(billIdByRl.get(r.RL)!, r.DK);
        await conn.query(
          `UPDATE bill_lines
           SET notes = CASE ${cases} ELSE notes END
           WHERE (bill_id, legacy_dk) IN (${tuples})
             AND notes = ''`,
          params,
        );
        mssqlLinesUpdated += valid.length;
      }

      // 4. Backfill delivery_orders from HistHeader WHERE XC = 23 AND CF = 0
      interface RawDeliveryHdr {
        RL: string;
        ORL: string;
        AD1: string;
        AD2: string;
        AD3: string;
        BSD: string;
        CSTS: number;
      }
      const dlyHdrs = await querySqlcmdJson<RawDeliveryHdr>(
        legacyServer,
        legacyGx,
        `SELECT RTRIM(RL) AS RL, RTRIM(ISNULL(ORL, '')) AS ORL, RTRIM(ISNULL(AD1, '')) AS AD1, RTRIM(ISNULL(AD2, '')) AS AD2, RTRIM(ISNULL(AD3, '')) AS AD3, CONVERT(VARCHAR(10), ISNULL(BSD, BD), 120) AS BSD, ISNULL(CSTS, 5) AS CSTS
         FROM dbo.HistHeader WITH (NOLOCK)
         WHERE XC = 23 AND CF = 0`,
      );
      const validDly = dlyHdrs.filter((d) => billIdByRl.has(d.ORL) || billIdByRl.has(d.RL));
      await batchUpsert(
        conn,
        "INSERT INTO delivery_orders (bill_id, legacy_orl, delivery_no, delivered_date, delivery_address, address_line1, address_line2, address_line3, delivery_status) VALUES",
        9,
        validDly.map((d) => {
          const deliveryNo = formatLegacyByBill(d.RL);
          const fullAddr = [d.AD1, d.AD2, d.AD3].filter(Boolean).join(", ").slice(0, 500);
          return [
            billIdByRl.get(d.ORL) ?? billIdByRl.get(d.RL)!,
            d.ORL || d.RL,
            deliveryNo,
            d.BSD,
            fullAddr,
            d.AD1.slice(0, 200),
            d.AD2.slice(0, 200),
            d.AD3.slice(0, 200),
            d.CSTS === 5 ? "delivered" : "pending",
          ];
        }),
        "ON DUPLICATE KEY UPDATE bill_id = VALUES(bill_id), legacy_orl = VALUES(legacy_orl), delivered_date = VALUES(delivered_date), delivery_address = VALUES(delivery_address), address_line1 = VALUES(address_line1), address_line2 = VALUES(address_line2), address_line3 = VALUES(address_line3), delivery_status = VALUES(delivery_status)",
      );
      mssqlDeliveriesUpserted = validDly.length;
    }

    console.log(
      JSON.stringify(
        {
          ok: true,
          mssqlAvailable,
          mysqlDeliveryUpdated,
          posV2BillsFulfilled: (posV2FulfillRes as { affectedRows?: number }).affectedRows ?? 0,
          mssqlBillsUpdated,
          mssqlPmtsUpdated,
          mssqlLinesUpdated,
          mssqlDeliveriesUpserted,
        },
        null,
        2,
      ),
    );
  } finally {
    await conn.end();
  }
}

main().catch((err) => {
  console.error("Backfill legacy reports failed:", err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
