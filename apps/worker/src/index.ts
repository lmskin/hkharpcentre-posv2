import { pathToFileURL } from "node:url";
import {
  ensureDueScheduledPricesApplied,
  getDashboardSummary,
  getDayEndPreview,
  pingMySqlHealth,
  requireSharedDb,
  resolveActiveStoreContext,
} from "@hkharp/db";
import { getDefaultLegacyConfig } from "@hkharp/etl";

export interface NightlyJobConfig {
  shopId: number;
  terminalId: number;
  rwlUploadDir: string;
  osdxcExePath: string;
  bridgeUrl: string;
}

export function getDefaultWorkerConfig(resolvedShopId = 2, resolvedTerminalId = 2): NightlyJobConfig {
  return {
    shopId: resolvedShopId,
    terminalId: resolvedTerminalId,
    rwlUploadDir: process.env.OCTOPUS_UPLOAD_DIR ?? "C:\\RWL\\Upload",
    osdxcExePath:
      process.env.OCTOPUS_OSDXC_EXE ??
      "C:\\Program Files\\Octopus Cards Ltd\\Octopus Secure Data Exchange Client\\OSDXC.exe",
    bridgeUrl: process.env.NEXT_PUBLIC_HARDWARE_BRIDGE_URL ?? "http://127.0.0.1:17880",
  };
}

async function runDatabaseReconciliation(shopId: number) {
  const { pool } = requireSharedDb();
  const [arRows] = await pool.query(
    `SELECT COUNT(*) AS drift_count
     FROM (
       SELECT b.id,
              b.balance_due,
              GREATEST(0, ROUND(b.net_amount - COALESCE(SUM(CASE WHEN bp.voided = 0 THEN bp.amount ELSE 0 END), 0), 2)) AS expected_due
       FROM bills b
       LEFT JOIN bill_payments bp ON bp.bill_id = b.id
       WHERE b.shop_id = ?
         AND b.source_table = 'POS_V2'
         AND b.status NOT IN ('cancelled', 'held')
         AND b.doc_type IN ('RETAIL_SALE', 'SALES_INVOICE')
       GROUP BY b.id, b.balance_due, b.net_amount
       HAVING ABS(b.balance_due - expected_due) > 0.01
     ) t`,
    [shopId],
  );
  const [negStockRows] = await pool.query(
    `SELECT COUNT(*) AS neg_count
     FROM stock_balances
     WHERE shop_id = ? AND on_hand_qty < 0`,
    [shopId],
  );
  const arDriftCount =
    Array.isArray(arRows) && arRows[0] && "drift_count" in arRows[0]
      ? Number((arRows[0] as { drift_count: number }).drift_count)
      : 0;
  const negativeStockSkuCount =
    Array.isArray(negStockRows) && negStockRows[0] && "neg_count" in negStockRows[0]
      ? Number((negStockRows[0] as { neg_count: number }).neg_count)
      : 0;
  return { arDriftCount, negativeStockSkuCount };
}

export async function runWorkerCheck() {
  const legacy = getDefaultLegacyConfig();
  const health = await pingMySqlHealth();
  const storeCtx = health.connected ? await resolveActiveStoreContext().catch(() => null) : null;
  const cfg = getDefaultWorkerConfig(storeCtx?.shopId ?? 2, storeCtx?.terminalId ?? 2);

  let scheduledPricesChecked = false;
  let reconciliation: { arDriftCount: number; negativeStockSkuCount: number } | null = null;
  if (health.connected) {
    await ensureDueScheduledPricesApplied()
      .then(() => {
        scheduledPricesChecked = true;
      })
      .catch(() => {});
    reconciliation = await runDatabaseReconciliation(cfg.shopId).catch(() => null);
  }

  const summary = health.connected ? await getDashboardSummary() : null;
  const eod = summary ? await getDayEndPreview(summary.todayBusinessDate, cfg.shopId) : null;

  return {
    service: "@hkharp/worker",
    checkedAtIso: new Date().toISOString(),
    timezone: process.env.APP_TIMEZONE ?? "Asia/Hong_Kong",
    shopId: cfg.shopId,
    shopCode: storeCtx?.shopCode ?? null,
    terminalId: cfg.terminalId,
    mysql: health,
    scheduledPricesChecked,
    reconciliation,
    liveSummary: summary,
    latestBatch: eod?.recentBatches[0] ?? null,
    scheduledTasks: [
      {
        id: "scheduled-price-apply",
        status: scheduledPricesChecked ? "executed" : "skipped",
      },
      {
        id: "day-end-ar-reconciliation",
        status: reconciliation ? (reconciliation.arDriftCount === 0 ? "ok" : "drift_detected") : "skipped",
        arDriftCount: reconciliation?.arDriftCount ?? null,
      },
      {
        id: "stock-balance-check",
        status: reconciliation ? "ok" : "skipped",
        negativeStockSkuCount: reconciliation?.negativeStockSkuCount ?? null,
      },
      {
        id: "mysql-backup",
        status: "scheduled_task_HKHarpPOS-MySQL-Backup",
      },
    ],
    legacySource: legacy,
  };
}

const isMain =
  Boolean(process.argv[1]) &&
  (import.meta.url === pathToFileURL(process.argv[1]!).href || process.argv[1]!.endsWith("index.ts"));

if (isMain) {
  const isDaemon = process.argv.includes("--daemon");
  const intervalMs = Math.max(60_000, Number(process.env.WORKER_INTERVAL_MS ?? 15 * 60_000));

  if (isDaemon) {
    const tick = async () => {
      try {
        const res = await runWorkerCheck();
        console.log(JSON.stringify({ ok: true, checkedAtIso: res.checkedAtIso, shopId: res.shopId, scheduledPricesChecked: res.scheduledPricesChecked, reconciliation: res.reconciliation }));
      } catch (err) {
        console.error("@hkharp/worker tick failed:", err instanceof Error ? err.message : String(err));
      }
    };
    void tick();
    setInterval(() => void tick(), intervalMs);
  } else {
    runWorkerCheck()
      .then((res) => {
        console.log(JSON.stringify(res, null, 2));
      })
      .catch((err) => {
        console.error("@hkharp/worker check failed:", err instanceof Error ? err.message : String(err));
        process.exitCode = 1;
      })
      .finally(() => {
        process.exit();
      });
  }
}
