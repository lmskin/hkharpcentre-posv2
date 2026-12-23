import type mysql from "mysql2/promise";
import { eq } from "drizzle-orm";
import { auditLogs, customerGrades, customers } from "./schema/index";
import { requireSharedDb } from "./queries";
import { formatHktBusinessDate } from "./transactions";

type SqlRow = mysql.RowDataPacket;

function round2(n: number): number {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

function num(v: unknown): number {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
}

function str(v: unknown): string {
  return v === null || v === undefined ? "" : String(v);
}

// =============================================================================
// 1. Legacy fmChkBill — Bill Integrity Check & Anomaly Audit (Check Bill / 核對)
// =============================================================================

export type BillIntegrityIssueCode =
  | "MISSING_DETAIL"
  | "LINE_AMOUNT_MISMATCH"
  | "DUPLICATE_DETAIL"
  | "HEADER_TOTAL_MISMATCH"
  | "PAYMENT_MISMATCH"
  | "STATUS_MISMATCH";

export interface BillIntegrityIssue {
  billId: number;
  invoiceNo: string;
  businessDate: string;
  docType: string;
  status: string;
  paymentStatus: string;
  severity: "error" | "warning";
  issueCode: BillIntegrityIssueCode;
  issueLabelZh: string;
  expectedValue: string;
  actualValue: string;
  details: string;
}

export async function checkBillsIntegrity(params: {
  shopId: number;
  fromDate: string;
  toDate: string;
  docType?: string;
  invoiceNo?: string;
  limit?: number;
}) {
  const { pool } = requireSharedDb();
  const maxIssues = Math.min(2000, Math.max(50, params.limit ?? 500));

  const whereParts = ["b.shop_id = ?", "b.business_date >= ?", "b.business_date <= ?", "b.status <> 'cancelled'"];
  const baseArgs: Array<string | number> = [params.shopId, params.fromDate, params.toDate];
  if (params.docType?.trim()) {
    whereParts.push("b.doc_type = ?");
    baseArgs.push(params.docType.trim());
  }
  if (params.invoiceNo?.trim()) {
    whereParts.push("b.invoice_no LIKE ?");
    baseArgs.push(`%${params.invoiceNo.trim()}%`);
  }
  const whereSql = whereParts.join(" AND ");

  const [
    [totalScannedRows],
    [missingDetailRows],
    [lineAmtRows],
    [dupDetailRows],
    [headerTotalRows],
    [paymentSumRows],
    [statusMismatchRows],
  ] = await Promise.all([
    pool.query<SqlRow[]>(`SELECT COUNT(*) AS cnt FROM bills b WHERE ${whereSql}`, baseArgs),
    // 1. Missing detail rows (excluding PETTY_PAYOUT / CRM_POINT_TXN which legitimately have no product lines)
    pool.query<SqlRow[]>(
      `SELECT b.id, b.invoice_no, b.business_date, b.doc_type, b.status, b.payment_status, b.net_amount
       FROM bills b
       LEFT JOIN bill_lines bl ON bl.bill_id = b.id AND bl.cancelled = 0 AND bl.legacy_dk > 0
       WHERE ${whereSql}
         AND b.doc_type NOT IN ('PETTY_PAYOUT', 'CRM_POINT_TXN')
       GROUP BY b.id
       HAVING COUNT(bl.id) = 0
       ORDER BY b.business_date DESC, b.id DESC
       LIMIT ?`,
      [...baseArgs, maxIssues],
    ),
    // 2. Line amount not matching unit_price * quantity * (1 - discount_rate) - line_discount_amount
    pool.query<SqlRow[]>(
      `SELECT
        b.id, b.invoice_no, b.business_date, b.doc_type, b.status, b.payment_status,
        bl.line_no, bl.sku, bl.quantity, bl.unit_price, bl.discount_rate, bl.line_discount_amount, bl.line_total,
        ROUND((bl.quantity * bl.unit_price) * (1 - bl.discount_rate) - bl.line_discount_amount, 2) AS expected_total
       FROM bill_lines bl
       INNER JOIN bills b ON b.id = bl.bill_id
       WHERE ${whereSql}
         AND bl.cancelled = 0
         AND bl.legacy_dk > 0
         AND ABS(bl.line_total - ROUND((bl.quantity * bl.unit_price) * (1 - bl.discount_rate) - bl.line_discount_amount, 2)) > 0.25
       ORDER BY b.business_date DESC, b.id DESC
       LIMIT ?`,
      [...baseArgs, maxIssues],
    ),
    // 3. Suspicious duplicate detail lines (same bill, SKU, qty, unit price, line total repeated)
    pool.query<SqlRow[]>(
      `SELECT
        b.id, b.invoice_no, b.business_date, b.doc_type, b.status, b.payment_status,
        bl.sku, bl.unit_price, bl.quantity, bl.line_total, COUNT(*) AS dup_cnt
       FROM bill_lines bl
       INNER JOIN bills b ON b.id = bl.bill_id
       WHERE ${whereSql}
         AND bl.cancelled = 0
         AND bl.legacy_dk > 0
         AND bl.quantity <> 0
       GROUP BY b.id, bl.sku, bl.unit_price, bl.quantity, bl.line_total
       HAVING COUNT(*) > 1
       ORDER BY b.business_date DESC, b.id DESC
       LIMIT ?`,
      [...baseArgs, maxIssues],
    ),
    // 4. Header net_amount vs active lines sum - bill discount
    pool.query<SqlRow[]>(
      `SELECT
        b.id, b.invoice_no, b.business_date, b.doc_type, b.status, b.payment_status,
        b.gross_amount, b.discount_amount, b.net_amount,
        COALESCE(SUM(bl.line_total), 0) AS sum_line_total,
        COALESCE(SUM(bl.quantity * bl.unit_price), 0) AS sum_line_gross
       FROM bills b
       INNER JOIN bill_lines bl ON bl.bill_id = b.id AND bl.cancelled = 0 AND bl.legacy_dk > 0
       WHERE ${whereSql}
         AND b.doc_type IN ('RETAIL_SALE', 'SALES_INVOICE', 'SALES_RETURN')
       GROUP BY b.id
       HAVING ABS(b.net_amount - (COALESCE(SUM(bl.line_total), 0))) > 0.50
         AND ABS(b.net_amount - (COALESCE(SUM(bl.line_total), 0) - b.discount_amount)) > 0.50
       ORDER BY b.business_date DESC, b.id DESC
       LIMIT ?`,
      [...baseArgs, maxIssues],
    ),
    // 5. Header paid_amount vs SUM(non-voided bill_payments)
    pool.query<SqlRow[]>(
      `SELECT
        b.id, b.invoice_no, b.business_date, b.doc_type, b.status, b.payment_status,
        b.net_amount, b.paid_amount,
        COALESCE(p.pmt_sum, 0) AS pmt_sum
       FROM bills b
       LEFT JOIN (
         SELECT bill_id, SUM(amount) AS pmt_sum
         FROM bill_payments
         WHERE voided = 0
         GROUP BY bill_id
       ) p ON p.bill_id = b.id
       WHERE ${whereSql}
         AND b.doc_type IN ('RETAIL_SALE', 'SALES_INVOICE')
         AND ABS(b.paid_amount - COALESCE(p.pmt_sum, 0)) > 0.25
       ORDER BY b.business_date DESC, b.id DESC
       LIMIT ?`,
      [...baseArgs, maxIssues],
    ),
    // 6. Payment status vs balance_due / paid_amount inconsistency
    pool.query<SqlRow[]>(
      `SELECT
        b.id, b.invoice_no, b.business_date, b.doc_type, b.status, b.payment_status,
        b.net_amount, b.paid_amount, b.balance_due
       FROM bills b
       WHERE ${whereSql}
         AND b.doc_type IN ('RETAIL_SALE', 'SALES_INVOICE')
         AND (
           (b.payment_status = 'paid' AND b.balance_due > 0.05)
           OR (b.payment_status = 'unpaid' AND b.paid_amount > 0.05)
           OR (b.payment_status = 'partial' AND (b.paid_amount <= 0.05 OR b.balance_due <= 0.05))
           OR ABS(b.balance_due - GREATEST(0, b.net_amount - b.paid_amount)) > 0.25
         )
       ORDER BY b.business_date DESC, b.id DESC
       LIMIT ?`,
      [...baseArgs, maxIssues],
    ),
  ]);

  const issues: BillIntegrityIssue[] = [];

  for (const r of missingDetailRows) {
    issues.push({
      billId: num(r.id),
      invoiceNo: str(r.invoice_no),
      businessDate: str(r.business_date),
      docType: str(r.doc_type),
      status: str(r.status),
      paymentStatus: str(r.payment_status),
      severity: "error",
      issueCode: "MISSING_DETAIL",
      issueLabelZh: "缺少單據明細 (Detail Missing)",
      expectedValue: ">= 1 行貨品",
      actualValue: "0 行明細",
      details: `單據淨額 HK$${round2(num(r.net_amount)).toFixed(2)}，但無有效明細紀錄`,
    });
  }

  for (const r of lineAmtRows) {
    issues.push({
      billId: num(r.id),
      invoiceNo: str(r.invoice_no),
      businessDate: str(r.business_date),
      docType: str(r.doc_type),
      status: str(r.status),
      paymentStatus: str(r.payment_status),
      severity: "error",
      issueCode: "LINE_AMOUNT_MISMATCH",
      issueLabelZh: "項目金額與單價×數量不符",
      expectedValue: `HK$${round2(num(r.expected_total)).toFixed(2)}`,
      actualValue: `HK$${round2(num(r.line_total)).toFixed(2)}`,
      details: `第 ${num(r.line_no)} 行 SKU ${str(r.sku)}：數量 ${num(r.quantity)} × 單價 ${round2(num(r.unit_price)).toFixed(2)} (折 ${(num(r.discount_rate) * 100).toFixed(1)}%)`,
    });
  }

  for (const r of dupDetailRows) {
    issues.push({
      billId: num(r.id),
      invoiceNo: str(r.invoice_no),
      businessDate: str(r.business_date),
      docType: str(r.doc_type),
      status: str(r.status),
      paymentStatus: str(r.payment_status),
      severity: "warning",
      issueCode: "DUPLICATE_DETAIL",
      issueLabelZh: "疑似重覆細項 (Duplicate Detail)",
      expectedValue: "1 行",
      actualValue: `${num(r.dup_cnt)} 行相同`,
      details: `SKU ${str(r.sku)} × ${num(r.quantity)} @ HK$${round2(num(r.unit_price)).toFixed(2)} 重覆出現 ${num(r.dup_cnt)} 次`,
    });
  }

  for (const r of headerTotalRows) {
    issues.push({
      billId: num(r.id),
      invoiceNo: str(r.invoice_no),
      businessDate: str(r.business_date),
      docType: str(r.doc_type),
      status: str(r.status),
      paymentStatus: str(r.payment_status),
      severity: "error",
      issueCode: "HEADER_TOTAL_MISMATCH",
      issueLabelZh: "單頭淨額與明細總和不符",
      expectedValue: `HK$${round2(num(r.sum_line_total)).toFixed(2)}`,
      actualValue: `HK$${round2(num(r.net_amount)).toFixed(2)}`,
      details: `明細小計 HK$${round2(num(r.sum_line_total)).toFixed(2)}，單頭折扣 HK$${round2(num(r.discount_amount)).toFixed(2)}，單頭淨額 HK$${round2(num(r.net_amount)).toFixed(2)}`,
    });
  }

  for (const r of paymentSumRows) {
    issues.push({
      billId: num(r.id),
      invoiceNo: str(r.invoice_no),
      businessDate: str(r.business_date),
      docType: str(r.doc_type),
      status: str(r.status),
      paymentStatus: str(r.payment_status),
      severity: "error",
      issueCode: "PAYMENT_MISMATCH",
      issueLabelZh: "已付金額與收款明細總和不符",
      expectedValue: `HK$${round2(num(r.pmt_sum)).toFixed(2)}`,
      actualValue: `HK$${round2(num(r.paid_amount)).toFixed(2)}`,
      details: `bill_payments 有效總額 HK$${round2(num(r.pmt_sum)).toFixed(2)} vs bills.paid_amount HK$${round2(num(r.paid_amount)).toFixed(2)}`,
    });
  }

  for (const r of statusMismatchRows) {
    const net = round2(num(r.net_amount));
    const paid = round2(num(r.paid_amount));
    const bal = round2(num(r.balance_due));
    const expectedBal = round2(Math.max(0, net - paid));
    issues.push({
      billId: num(r.id),
      invoiceNo: str(r.invoice_no),
      businessDate: str(r.business_date),
      docType: str(r.doc_type),
      status: str(r.status),
      paymentStatus: str(r.payment_status),
      severity: "error",
      issueCode: "STATUS_MISMATCH",
      issueLabelZh: "舖單付款狀態 / 結欠不符",
      expectedValue: `結欠 HK$${expectedBal.toFixed(2)}`,
      actualValue: `${str(r.payment_status)} / 結欠 HK$${bal.toFixed(2)}`,
      details: `淨額 HK$${net.toFixed(2)} − 已付 HK$${paid.toFixed(2)} = HK$${expectedBal.toFixed(2)}，但系統記錄 status=${str(r.payment_status)}, balance_due=HK$${bal.toFixed(2)}`,
    });
  }

  issues.sort((a, b) => b.businessDate.localeCompare(a.businessDate) || b.billId - a.billId);

  const byCode: Record<BillIntegrityIssueCode, number> = {
    MISSING_DETAIL: missingDetailRows.length,
    LINE_AMOUNT_MISMATCH: lineAmtRows.length,
    DUPLICATE_DETAIL: dupDetailRows.length,
    HEADER_TOTAL_MISMATCH: headerTotalRows.length,
    PAYMENT_MISMATCH: paymentSumRows.length,
    STATUS_MISMATCH: statusMismatchRows.length,
  };

  return {
    range: { fromDate: params.fromDate, toDate: params.toDate },
    scannedBillCount: num(totalScannedRows[0]?.cnt),
    totalIssueCount: issues.length,
    errorCount: issues.filter((i) => i.severity === "error").length,
    warningCount: issues.filter((i) => i.severity === "warning").length,
    byCode,
    issues: issues.slice(0, maxIssues),
  };
}

// =============================================================================
// 2. Legacy fmCompareResult — Compare Same Bill / Compare Related Bills
// =============================================================================

export async function compareBills(params: {
  invoiceNoA: string;
  invoiceNoB?: string;
  shopId?: number;
}) {
  const { pool } = requireSharedDb();

  async function loadBillBundle(invNo: string) {
    const clean = invNo.trim();
    if (!clean) return null;
    const sqlWhere = params.shopId ? "WHERE b.invoice_no = ? AND b.shop_id = ?" : "WHERE b.invoice_no = ?";
    const sqlArgs: Array<string | number> = params.shopId ? [clean, params.shopId] : [clean];
    const [hdrRows] = await pool.query<SqlRow[]>(
      `SELECT
        b.id, b.invoice_no, b.doc_type, b.status, b.payment_status, b.business_date,
        b.gross_amount, b.discount_amount, b.net_amount, b.paid_amount, b.balance_due,
        b.issued_at, b.notes, b.customer_id, b.staff_id,
        COALESCE(NULLIF(c.name_zh, ''), NULLIF(c.name_en, ''), '散客') AS customer_name,
        c.legacy_id AS customer_legacy_id,
        COALESCE(st.display_name, '') AS staff_name
       FROM bills b
       LEFT JOIN customers c ON c.id = b.customer_id
       LEFT JOIN staff st ON st.id = b.staff_id
       ${sqlWhere}
       LIMIT 1`,
      sqlArgs,
    );
    const hdr = hdrRows[0];
    if (!hdr) return null;

    const billId = num(hdr.id);
    const [[lineRows], [pmtRows], [auditRows], [relatedRows]] = await Promise.all([
      pool.query<SqlRow[]>(
        `SELECT line_no, sku, name_zh, name_en, quantity, unit_price, discount_rate, line_discount_amount, line_total, cancelled, notes, serial_no
         FROM bill_lines
         WHERE bill_id = ? AND legacy_dk > 0
         ORDER BY line_no ASC`,
        [billId],
      ),
      pool.query<SqlRow[]>(
        `SELECT id, tender_code, amount, business_date, paid_at, reference_no, voided
         FROM bill_payments
         WHERE bill_id = ?
         ORDER BY paid_at ASC, id ASC`,
        [billId],
      ),
      pool.query<SqlRow[]>(
        `SELECT al.id, al.action, al.entity_type, al.entity_id, al.details, al.created_at,
                COALESCE(st.display_name, '') AS staff_name
         FROM audit_logs al
         LEFT JOIN staff st ON st.id = al.staff_id
         WHERE al.entity_id = ? OR al.entity_id = ?
         ORDER BY al.created_at DESC, al.id DESC
         LIMIT 50`,
        [clean, String(billId)],
      ),
      hdr.customer_id
        ? pool.query<SqlRow[]>(
            `SELECT invoice_no, doc_type, business_date, net_amount, payment_status, status
             FROM bills
             WHERE customer_id = ? AND id <> ? AND status <> 'cancelled'
             ORDER BY ABS(DATEDIFF(STR_TO_DATE(business_date, '%Y-%m-%d'), STR_TO_DATE(?, '%Y-%m-%d'))) ASC, id DESC
             LIMIT 12`,
            [num(hdr.customer_id), billId, str(hdr.business_date)],
          )
        : Promise.resolve([[] as SqlRow[]]),
    ]);

    return {
      header: {
        id: billId,
        invoiceNo: str(hdr.invoice_no),
        docType: str(hdr.doc_type),
        status: str(hdr.status),
        paymentStatus: str(hdr.payment_status),
        businessDate: str(hdr.business_date),
        grossAmountHkd: round2(num(hdr.gross_amount)),
        discountAmountHkd: round2(num(hdr.discount_amount)),
        netAmountHkd: round2(num(hdr.net_amount)),
        paidAmountHkd: round2(num(hdr.paid_amount)),
        balanceDueHkd: round2(num(hdr.balance_due)),
        issuedAtIso: hdr.issued_at ? new Date(hdr.issued_at as string | Date).toISOString() : "",
        notes: str(hdr.notes),
        customerName: str(hdr.customer_name),
        customerLegacyId: str(hdr.customer_legacy_id),
        staffName: str(hdr.staff_name),
      },
      lines: lineRows.map((l) => ({
        lineNo: num(l.line_no),
        sku: str(l.sku),
        name: str(l.name_zh) || str(l.name_en) || str(l.sku),
        quantity: round2(num(l.quantity)),
        unitPriceHkd: round2(num(l.unit_price)),
        discountRate: num(l.discount_rate),
        lineDiscountAmountHkd: round2(num(l.line_discount_amount)),
        lineTotalHkd: round2(num(l.line_total)),
        cancelled: Boolean(l.cancelled),
        notes: str(l.notes),
        serialNo: str(l.serial_no),
      })),
      payments: pmtRows.map((p) => ({
        id: num(p.id),
        tenderCode: str(p.tender_code),
        amountHkd: round2(num(p.amount)),
        businessDate: str(p.business_date),
        paidAtIso: p.paid_at ? new Date(p.paid_at as string | Date).toISOString() : "",
        referenceNo: str(p.reference_no),
        voided: Boolean(p.voided),
      })),
      audits: auditRows.map((a) => ({
        id: num(a.id),
        action: str(a.action),
        entityType: str(a.entity_type),
        entityId: str(a.entity_id),
        staffName: str(a.staff_name),
        createdAtIso: a.created_at ? new Date(a.created_at as string | Date).toISOString() : "",
        details: a.details,
      })),
      relatedBills: relatedRows.map((r) => ({
        invoiceNo: str(r.invoice_no),
        docType: str(r.doc_type),
        businessDate: str(r.business_date),
        netAmountHkd: round2(num(r.net_amount)),
        paymentStatus: str(r.payment_status),
        status: str(r.status),
      })),
    };
  }

  const billA = await loadBillBundle(params.invoiceNoA);
  if (!billA) {
    return { error: `找不到單據 A：${params.invoiceNoA}` };
  }
  const billB = params.invoiceNoB?.trim() ? await loadBillBundle(params.invoiceNoB) : null;
  if (params.invoiceNoB?.trim() && !billB) {
    return { error: `找不到單據 B：${params.invoiceNoB}` };
  }

  // Build SKU-aggregated line comparison when billB is provided
  const lineDiffs: Array<{
    sku: string;
    name: string;
    qtyA: number;
    qtyB: number;
    qtyDelta: number;
    priceA: number;
    priceB: number;
    totalA: number;
    totalB: number;
    totalDelta: number;
    diffKind: "MATCH" | "ONLY_A" | "ONLY_B" | "CHANGED";
  }> = [];

  if (billB) {
    type Agg = { sku: string; name: string; qty: number; total: number; price: number };
    const agg = (lines: typeof billA.lines) => {
      const m = new Map<string, Agg>();
      for (const l of lines) {
        if (l.cancelled) continue;
        const cur = m.get(l.sku) ?? { sku: l.sku, name: l.name, qty: 0, total: 0, price: l.unitPriceHkd };
        cur.qty = round2(cur.qty + l.quantity);
        cur.total = round2(cur.total + l.lineTotalHkd);
        cur.price = l.unitPriceHkd;
        m.set(l.sku, cur);
      }
      return m;
    };
    const mapA = agg(billA.lines);
    const mapB = agg(billB.lines);
    const allSkus = Array.from(new Set([...mapA.keys(), ...mapB.keys()])).sort();
    for (const sku of allSkus) {
      const a = mapA.get(sku);
      const b = mapB.get(sku);
      const qtyA = a?.qty ?? 0;
      const qtyB = b?.qty ?? 0;
      const totalA = a?.total ?? 0;
      const totalB = b?.total ?? 0;
      const priceA = a?.price ?? 0;
      const priceB = b?.price ?? 0;
      const diffKind = !a
        ? "ONLY_B"
        : !b
          ? "ONLY_A"
          : Math.abs(qtyA - qtyB) > 0.001 || Math.abs(totalA - totalB) > 0.01 || Math.abs(priceA - priceB) > 0.01
            ? "CHANGED"
            : "MATCH";
      lineDiffs.push({
        sku,
        name: a?.name || b?.name || sku,
        qtyA,
        qtyB,
        qtyDelta: round2(qtyB - qtyA),
        priceA,
        priceB,
        totalA,
        totalB,
        totalDelta: round2(totalB - totalA),
        diffKind,
      });
    }
  }

  return {
    billA,
    billB,
    headerDiff: billB
      ? {
          grossDeltaHkd: round2(billB.header.grossAmountHkd - billA.header.grossAmountHkd),
          discountDeltaHkd: round2(billB.header.discountAmountHkd - billA.header.discountAmountHkd),
          netDeltaHkd: round2(billB.header.netAmountHkd - billA.header.netAmountHkd),
          paidDeltaHkd: round2(billB.header.paidAmountHkd - billA.header.paidAmountHkd),
          balanceDeltaHkd: round2(billB.header.balanceDueHkd - billA.header.balanceDueHkd),
        }
      : null,
    lineDiffs,
  };
}

// =============================================================================
// 3. Legacy fmCost — Cost Verification (核對成本) & FIFO Cost Valuation (FIFO成本)
// =============================================================================

export type CostVerifyIssueCode =
  | "NEGATIVE_COST"
  | "COST_EXCEEDS_PRICE"
  | "ZERO_COST_WITH_STOCK"
  | "ZERO_COST_WITH_SALES"
  | "COST_DRIFT";

export async function verifyProductCosts(params: {
  shopId: number;
  categoryC1?: number;
  q?: string;
  driftPct?: number;
  limit?: number;
}) {
  const { pool } = requireSharedDb();
  const driftThreshold = Math.max(5, Math.min(200, params.driftPct ?? 25)) / 100;
  const maxRows = Math.min(3000, Math.max(50, params.limit ?? 1000));

  const whereParts = ["p.active = 1"];
  const args: Array<string | number> = [params.shopId, params.shopId];
  if (params.categoryC1 !== undefined && Number.isFinite(params.categoryC1)) {
    whereParts.push("p.legacy_c1 = ?");
    args.push(params.categoryC1);
  }
  const cleanQ = params.q?.trim();
  if (cleanQ) {
    const pat = `%${cleanQ}%`;
    whereParts.push("(p.barcode LIKE ? OR p.ubc LIKE ? OR p.name_zh LIKE ? OR p.name_en LIKE ?)");
    args.push(pat, pat, pat, pat);
  }

  const [rows] = await pool.query<SqlRow[]>(
    `SELECT
      p.id AS product_id,
      p.barcode,
      p.ubc,
      p.name_zh,
      p.name_en,
      p.legacy_c1,
      COALESCE(c.name_zh, CONCAT('C1=', p.legacy_c1)) AS category_name,
      p.sell_price,
      COALESCE(sb.moving_avg_cost, p.avg_cost, 0) AS avg_cost,
      COALESCE(p.last_purchase_cost, 0) AS last_cost,
      COALESCE(sb.on_hand_qty, 0) AS on_hand_qty,
      COALESCE(sales.sold_qty, 0) AS sold_qty
     FROM products p
     LEFT JOIN categories c ON c.legacy_c1 = p.legacy_c1
     LEFT JOIN stock_balances sb ON sb.product_id = p.id AND sb.shop_id = ?
     LEFT JOIN (
       SELECT bl.product_id, SUM(bl.quantity) AS sold_qty
       FROM bill_lines bl
       INNER JOIN bills b ON b.id = bl.bill_id
       WHERE b.shop_id = ?
         AND b.status NOT IN ('cancelled', 'held')
         AND b.doc_type IN ('RETAIL_SALE', 'SALES_INVOICE')
         AND bl.cancelled = 0
         AND bl.product_id IS NOT NULL
       GROUP BY bl.product_id
     ) sales ON sales.product_id = p.id
     WHERE ${whereParts.join(" AND ")}
     ORDER BY p.legacy_c1 ASC, p.barcode ASC`,
    args,
  );

  const findings: Array<{
    productId: number;
    sku: string;
    ubc: string;
    name: string;
    categoryName: string;
    onHandQty: number;
    soldQty: number;
    sellPriceHkd: number;
    avgCostHkd: number;
    lastCostHkd: number;
    marginPct: number;
    severity: "error" | "warning";
    issueCode: CostVerifyIssueCode;
    issueLabelZh: string;
    details: string;
  }> = [];

  for (const r of rows) {
    const onHand = round2(num(r.on_hand_qty));
    const sold = round2(num(r.sold_qty));
    const sellPrice = round2(num(r.sell_price));
    const avgCost = round2(num(r.avg_cost));
    const lastCost = round2(num(r.last_cost));
    const marginPct = sellPrice > 0 ? round2(((sellPrice - avgCost) / sellPrice) * 100) : 0;

    let issueCode: CostVerifyIssueCode | null = null;
    let issueLabelZh = "";
    let severity: "error" | "warning" = "warning";
    let details = "";

    if (avgCost < 0 || lastCost < 0) {
      issueCode = "NEGATIVE_COST";
      issueLabelZh = "負數成本異常";
      severity = "error";
      details = `平均成本 ${avgCost.toFixed(2)} / 最新入貨價 ${lastCost.toFixed(2)}`;
    } else if (sellPrice > 0 && avgCost > sellPrice + 0.01) {
      issueCode = "COST_EXCEEDS_PRICE";
      issueLabelZh = "成本高於售價 (負毛利)";
      severity = "error";
      details = `平均成本 HK$${avgCost.toFixed(2)} > 零售價 HK$${sellPrice.toFixed(2)} (毛利率 ${marginPct.toFixed(1)}%)`;
    } else if (onHand > 0 && avgCost <= 0.0001) {
      issueCode = "ZERO_COST_WITH_STOCK";
      issueLabelZh = "有存貨但成本為零";
      severity = "error";
      details = `現存量 ${onHand} 件，但平均成本為 HK$0.00 (零售總值 HK$${round2(onHand * sellPrice).toFixed(2)})`;
    } else if (sold > 0 && sellPrice > 0 && avgCost <= 0.0001) {
      issueCode = "ZERO_COST_WITH_SALES";
      issueLabelZh = "有銷售但成本為零";
      severity = "warning";
      details = `累計銷量 ${sold} 件，售價 HK$${sellPrice.toFixed(2)}，但平均成本為 HK$0.00`;
    } else if (avgCost > 0 && lastCost > 0 && Math.abs(avgCost - lastCost) / avgCost > driftThreshold) {
      const diffPct = round2(((lastCost - avgCost) / avgCost) * 100);
      issueCode = "COST_DRIFT";
      issueLabelZh = `平均成本與最新入貨價偏差 >${Math.round(driftThreshold * 100)}%`;
      severity = "warning";
      details = `平均成本 HK$${avgCost.toFixed(2)} vs 最新入貨價 HK$${lastCost.toFixed(2)} (${diffPct >= 0 ? "+" : ""}${diffPct.toFixed(1)}%)`;
    }

    if (issueCode) {
      findings.push({
        productId: num(r.product_id),
        sku: str(r.barcode),
        ubc: str(r.ubc),
        name: str(r.name_zh) || str(r.name_en) || str(r.barcode),
        categoryName: str(r.category_name),
        onHandQty: onHand,
        soldQty: sold,
        sellPriceHkd: sellPrice,
        avgCostHkd: avgCost,
        lastCostHkd: lastCost,
        marginPct,
        severity,
        issueCode,
        issueLabelZh,
        details,
      });
    }
  }

  const byCode: Record<CostVerifyIssueCode, number> = {
    NEGATIVE_COST: 0,
    COST_EXCEEDS_PRICE: 0,
    ZERO_COST_WITH_STOCK: 0,
    ZERO_COST_WITH_SALES: 0,
    COST_DRIFT: 0,
  };
  for (const f of findings) byCode[f.issueCode] += 1;

  return {
    scannedProducts: rows.length,
    totalFindings: findings.length,
    errorCount: findings.filter((f) => f.severity === "error").length,
    warningCount: findings.filter((f) => f.severity === "warning").length,
    byCode,
    findings: findings.slice(0, maxRows),
  };
}

export async function calculateFifoValuation(params: {
  shopId: number;
  asOfDate?: string;
  categoryC1?: number;
  q?: string;
  positiveOnly?: boolean;
  limit?: number;
}) {
  const { pool } = requireSharedDb();
  const todayHkt = formatHktBusinessDate();
  const asOfDate = params.asOfDate && /^\d{4}-\d{2}-\d{2}$/.test(params.asOfDate) ? params.asOfDate : todayHkt;
  const maxRows = Math.min(3000, Math.max(50, params.limit ?? 1500));
  const positiveOnly = params.positiveOnly ?? true;
  const effDateSql = "COALESCE(b.business_date, DATE_FORMAT(sm.created_at, '%Y-%m-%d'))";

  const whereParts = ["p.active = 1"];
  const prodArgs: Array<string | number> = [];
  if (params.categoryC1 !== undefined && Number.isFinite(params.categoryC1)) {
    whereParts.push("p.legacy_c1 = ?");
    prodArgs.push(params.categoryC1);
  }
  const cleanQ = params.q?.trim();
  if (cleanQ) {
    const pat = `%${cleanQ}%`;
    whereParts.push("(p.barcode LIKE ? OR p.ubc LIKE ? OR p.name_zh LIKE ? OR p.name_en LIKE ?)");
    prodArgs.push(pat, pat, pat, pat);
  }

  // 1. Load products + live on_hand + delta after asOfDate
  const [prodRows] = await pool.query<SqlRow[]>(
    `SELECT
      p.id AS product_id,
      p.barcode,
      p.ubc,
      p.name_zh,
      p.name_en,
      p.legacy_c1,
      COALESCE(c.name_zh, CONCAT('C1=', p.legacy_c1)) AS category_name,
      COALESCE(sb.on_hand_qty, 0) AS on_hand_now,
      COALESCE(sb.moving_avg_cost, p.avg_cost, 0) AS avg_cost,
      COALESCE(p.last_purchase_cost, 0) AS last_cost,
      p.sell_price,
      COALESCE(mv.after_delta, 0) AS after_delta
     FROM products p
     LEFT JOIN categories c ON c.legacy_c1 = p.legacy_c1
     LEFT JOIN stock_balances sb ON sb.product_id = p.id AND sb.shop_id = ?
     LEFT JOIN (
       SELECT
         sm.product_id,
         SUM(CASE WHEN ${effDateSql} > ? THEN sm.on_hand_delta ELSE 0 END) AS after_delta
       FROM stock_movements sm
       LEFT JOIN bills b ON b.id = sm.bill_id
       WHERE sm.shop_id = ?
       GROUP BY sm.product_id
     ) mv ON mv.product_id = p.id
     WHERE ${whereParts.join(" AND ")}
     ORDER BY p.legacy_c1 ASC, p.barcode ASC`,
    [params.shopId, asOfDate, params.shopId, ...prodArgs],
  );

  // 2. Load inbound purchase/transfer-in/stock-in layers up to asOfDate (newest first for FIFO remaining stock allocation)
  // Under FIFO, remaining ending inventory consists of the MOST RECENT inbound layers!
  // Combines v2 stock_movements with migrated V47 GOODS_RECEIPT / STOCK_TRANSFER_IN bill_lines.
  const [layerRows] = await pool.query<SqlRow[]>(
    `SELECT product_id, qty_in, unit_cost, eff_date, sort_id
     FROM (
       SELECT
         sm.product_id,
         sm.on_hand_delta AS qty_in,
         sm.unit_cost,
         ${effDateSql} AS eff_date,
         sm.id AS sort_id
       FROM stock_movements sm
       LEFT JOIN bills b ON b.id = sm.bill_id
       WHERE sm.shop_id = ?
         AND sm.on_hand_delta > 0
         AND sm.unit_cost > 0
         AND sm.movement_type IN ('PURCHASE_IN', 'TRANSFER_IN', 'STOCK_TRANSFER_IN', 'ADJUST', 'STOCKTAKE')
         AND ${effDateSql} <= ?
       UNION ALL
       SELECT
         bl.product_id,
         bl.quantity AS qty_in,
         bl.unit_price AS unit_cost,
         b.business_date AS eff_date,
         bl.id AS sort_id
       FROM bill_lines bl
       INNER JOIN bills b ON b.id = bl.bill_id
       WHERE b.shop_id = ?
         AND b.doc_type IN ('GOODS_RECEIPT', 'STOCK_TRANSFER_IN')
         AND b.status <> 'cancelled'
         AND bl.cancelled = 0
         AND bl.product_id IS NOT NULL
         AND bl.quantity > 0
         AND bl.unit_price > 0
         AND b.business_date <= ?
         AND NOT EXISTS (
           SELECT 1 FROM stock_movements sm2
           WHERE sm2.bill_id = b.id AND sm2.product_id = bl.product_id
         )
     ) layers
     ORDER BY product_id ASC, eff_date DESC, sort_id DESC`,
    [params.shopId, asOfDate, params.shopId, asOfDate],
  );

  const layersByProd = new Map<number, Array<{ qty: number; unitCost: number; effDate: string }>>();
  for (const lr of layerRows) {
    const pid = num(lr.product_id);
    const list = layersByProd.get(pid) ?? [];
    list.push({ qty: num(lr.qty_in), unitCost: num(lr.unit_cost), effDate: str(lr.eff_date) });
    layersByProd.set(pid, list);
  }

  const items: Array<{
    productId: number;
    sku: string;
    ubc: string;
    name: string;
    categoryC1: number;
    categoryName: string;
    asOfQty: number;
    avgCostHkd: number;
    avgValueHkd: number;
    fifoUnitCostHkd: number;
    fifoValueHkd: number;
    lastCostHkd: number;
    varianceFifoVsAvgHkd: number;
    fifoLayerCount: number;
    newestLayerDate: string | null;
    costSource: "FIFO_LAYERS" | "PARTIAL_FALLBACK" | "AVG_FALLBACK";
  }> = [];

  for (const r of prodRows) {
    const pid = num(r.product_id);
    const asOfQty = round2(num(r.on_hand_now) - num(r.after_delta));
    if (positiveOnly && asOfQty <= 0) continue;

    const avgCost = round2(num(r.avg_cost));
    const lastCost = round2(num(r.last_cost));
    const fallbackCost = avgCost > 0 ? avgCost : lastCost;
    const avgValue = round2(asOfQty * avgCost);

    let fifoValue = 0;
    let fifoLayerCount = 0;
    let newestLayerDate: string | null = null;
    let costSource: "FIFO_LAYERS" | "PARTIAL_FALLBACK" | "AVG_FALLBACK" = "AVG_FALLBACK";

    if (asOfQty > 0) {
      const layers = layersByProd.get(pid) ?? [];
      let remaining = asOfQty;
      for (const layer of layers) {
        if (remaining <= 0.0001) break;
        const take = Math.min(remaining, layer.qty);
        fifoValue += take * layer.unitCost;
        remaining -= take;
        fifoLayerCount += 1;
        if (!newestLayerDate) newestLayerDate = layer.effDate;
      }
      if (fifoLayerCount > 0 && remaining <= 0.0001) {
        costSource = "FIFO_LAYERS";
      } else if (fifoLayerCount > 0 && remaining > 0.0001) {
        fifoValue += remaining * fallbackCost;
        costSource = "PARTIAL_FALLBACK";
      } else {
        fifoValue = asOfQty * fallbackCost;
        costSource = "AVG_FALLBACK";
      }
    } else {
      fifoValue = round2(asOfQty * fallbackCost);
    }

    fifoValue = round2(fifoValue);
    const fifoUnitCost = asOfQty !== 0 ? round2(fifoValue / asOfQty) : fallbackCost;

    items.push({
      productId: pid,
      sku: str(r.barcode),
      ubc: str(r.ubc),
      name: str(r.name_zh) || str(r.name_en) || str(r.barcode),
      categoryC1: num(r.legacy_c1),
      categoryName: str(r.category_name),
      asOfQty,
      avgCostHkd: avgCost,
      avgValueHkd: avgValue,
      fifoUnitCostHkd: fifoUnitCost,
      fifoValueHkd: fifoValue,
      lastCostHkd: lastCost,
      varianceFifoVsAvgHkd: round2(fifoValue - avgValue),
      fifoLayerCount,
      newestLayerDate,
      costSource,
    });
  }

  const sliced = items.slice(0, maxRows);
  const totals = items.reduce(
    (acc, r) => ({
      skuCount: acc.skuCount + 1,
      totalQty: round2(acc.totalQty + r.asOfQty),
      avgValueHkd: round2(acc.avgValueHkd + r.avgValueHkd),
      fifoValueHkd: round2(acc.fifoValueHkd + r.fifoValueHkd),
      varianceHkd: round2(acc.varianceHkd + r.varianceFifoVsAvgHkd),
      fifoCoveredSkus: acc.fifoCoveredSkus + (r.costSource === "FIFO_LAYERS" ? 1 : 0),
    }),
    { skuCount: 0, totalQty: 0, avgValueHkd: 0, fifoValueHkd: 0, varianceHkd: 0, fifoCoveredSkus: 0 },
  );

  return {
    asOfDate,
    totals,
    rows: sliced,
  };
}

// =============================================================================
// 4. Legacy Office3.1 — Customer Accumulated Sales, Auto-Grade, Birthday & Balance
// =============================================================================

export interface AutoGradeThreshold {
  gradeId: number;
  minSpendHkd: number;
}

export async function getCustomerSalesAndGradeAnalysis(params: {
  shopId: number;
  fromDate?: string;
  toDate?: string;
  birthdayMonth?: number; // 1..12
  gradeId?: number;
  onlyUpgradeCandidates?: boolean;
  onlyWithArBalance?: boolean;
  q?: string;
  thresholds?: AutoGradeThreshold[];
  limit?: number;
}) {
  const { pool } = requireSharedDb();
  const maxRows = Math.min(2000, Math.max(50, params.limit ?? 500));

  const [gradeRows] = await pool.query<SqlRow[]>(
    `SELECT id, legacy_code, name_zh, name_en, default_discount_rate
     FROM customer_grades
     ORDER BY default_discount_rate ASC, legacy_code ASC`,
  );
  const grades = gradeRows.map((g) => ({
    id: num(g.id),
    legacyCode: num(g.legacy_code),
    nameZh: str(g.name_zh),
    nameEn: str(g.name_en),
    defaultDiscountRate: num(g.default_discount_rate),
  }));

  // Build spend filter for bills
  const billDateParts: string[] = [];
  const billArgs: Array<string | number> = [];
  if (params.fromDate && /^\d{4}-\d{2}-\d{2}$/.test(params.fromDate)) {
    billDateParts.push("b.business_date >= ?");
    billArgs.push(params.fromDate);
  }
  if (params.toDate && /^\d{4}-\d{2}-\d{2}$/.test(params.toDate)) {
    billDateParts.push("b.business_date <= ?");
    billArgs.push(params.toDate);
  }
  const billDateSql = billDateParts.length > 0 ? `AND ${billDateParts.join(" AND ")}` : "";

  const custWhere = ["c.active = 1"];
  const custArgs: Array<string | number> = [];
  if (params.gradeId !== undefined && Number.isFinite(params.gradeId)) {
    custWhere.push("c.grade_id = ?");
    custArgs.push(params.gradeId);
  }
  const cleanQ = params.q?.trim();
  if (cleanQ) {
    const pat = `%${cleanQ}%`;
    custWhere.push("(c.legacy_id LIKE ? OR c.name_zh LIKE ? OR c.name_en LIKE ? OR c.phone LIKE ?)");
    custArgs.push(pat, pat, pat, pat);
  }

  const [rows] = await pool.query<SqlRow[]>(
    `SELECT
      c.id,
      c.legacy_id,
      c.grade_id,
      COALESCE(cg.name_zh, '一般客戶') AS grade_name,
      COALESCE(cg.default_discount_rate, 0) AS grade_discount_rate,
      c.name_zh,
      c.name_en,
      c.phone,
      c.email,
      c.points_balance,
      c.demographics,
      COALESCE(s.bill_cnt, 0) AS bill_cnt,
      COALESCE(s.accum_sales, 0) AS accum_sales,
      COALESCE(s.ar_balance, 0) AS ar_balance,
      s.last_tx_date
     FROM customers c
     LEFT JOIN customer_grades cg ON cg.id = c.grade_id
     LEFT JOIN (
       SELECT
         b.customer_id,
         COUNT(*) AS bill_cnt,
         COALESCE(SUM(CASE WHEN b.doc_type = 'SALES_RETURN' THEN -b.net_amount ELSE b.net_amount END), 0) AS accum_sales,
         COALESCE(SUM(CASE WHEN b.payment_status IN ('unpaid', 'partial') THEN b.balance_due ELSE 0 END), 0) AS ar_balance,
         MAX(b.business_date) AS last_tx_date
       FROM bills b
       WHERE b.shop_id = ?
         AND b.status NOT IN ('cancelled', 'held')
         AND b.doc_type IN ('RETAIL_SALE', 'SALES_INVOICE', 'SALES_RETURN')
         AND b.customer_id IS NOT NULL
         ${billDateSql}
       GROUP BY b.customer_id
     ) s ON s.customer_id = c.id
     WHERE ${custWhere.join(" AND ")}
     ORDER BY COALESCE(s.accum_sales, 0) DESC, c.id ASC`,
    [params.shopId, ...billArgs, ...custArgs],
  );

  // Thresholds sorted highest minSpend first so highest qualifying grade wins
  const sortedThresholds = (params.thresholds ?? [])
    .filter((t) => Number.isFinite(t.gradeId) && t.minSpendHkd > 0)
    .sort((a, b) => b.minSpendHkd - a.minSpendHkd);
  const gradeById = new Map(grades.map((g) => [g.id, g]));

  function extractBirthday(demoRaw: unknown): { birthdayText: string; birthMonth: number | null } {
    if (!demoRaw || typeof demoRaw !== "object") return { birthdayText: "", birthMonth: null };
    const d = demoRaw as Record<string, unknown>;
    const raw = str(d.birthday || d.birthDate || d.dob || d.BD || d.birthMonth || "");
    if (!raw) return { birthdayText: "", birthMonth: null };
    const m1 = raw.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
    if (m1?.[1] && m1[2] && m1[3]) {
      return { birthdayText: `${m1[1]}-${m1[2].padStart(2, "0")}-${m1[3].padStart(2, "0")}`, birthMonth: Number(m1[2]) };
    }
    const m2 = raw.match(/^(\d{1,2})[-/](\d{1,2})$/);
    if (m2?.[1]) return { birthdayText: raw, birthMonth: Number(m2[1]) };
    const n = Number(raw);
    if (Number.isInteger(n) && n >= 1 && n <= 12) return { birthdayText: `${n}月`, birthMonth: n };
    return { birthdayText: raw, birthMonth: null };
  }

  const allParsed = rows.map((r) => {
    const accumSales = round2(num(r.accum_sales));
    const billCnt = num(r.bill_cnt);
    const arBal = round2(num(r.ar_balance));
    const currentGradeId = r.grade_id !== null && r.grade_id !== undefined ? num(r.grade_id) : null;
    const currentRate = num(r.grade_discount_rate);
    const { birthdayText, birthMonth } = extractBirthday(r.demographics);

    let recommendedGradeId: number | null = null;
    let recommendedGradeName = "";
    for (const th of sortedThresholds) {
      if (accumSales >= th.minSpendHkd) {
        const g = gradeById.get(th.gradeId);
        // Only recommend genuine upgrade (strictly higher discount rate)
        if (g && g.id !== currentGradeId && g.defaultDiscountRate > currentRate + 1e-6) {
          recommendedGradeId = g.id;
          recommendedGradeName = g.nameZh || g.nameEn;
        }
        break;
      }
    }

    return {
      customerId: num(r.id),
      legacyId: str(r.legacy_id),
      nameZh: str(r.name_zh),
      nameEn: str(r.name_en),
      phone: str(r.phone),
      email: str(r.email),
      currentGradeId,
      currentGradeName: str(r.grade_name),
      currentDiscountRate: currentRate,
      recommendedGradeId,
      recommendedGradeName,
      pointsBalance: num(r.points_balance),
      birthdayText,
      birthMonth,
      billCount: billCnt,
      accumulatedSalesHkd: accumSales,
      avgPerBillHkd: billCnt > 0 ? round2(accumSales / billCnt) : 0,
      arBalanceHkd: arBal,
      lastTxDate: r.last_tx_date ? str(r.last_tx_date) : null,
    };
  });

  // Grade summary across all matched customers before row-level filters
  const gradeSummaryMap = new Map<string, { gradeName: string; customerCount: number; totalSpendHkd: number; totalArHkd: number }>();
  for (const c of allParsed) {
    const cur = gradeSummaryMap.get(c.currentGradeName) ?? {
      gradeName: c.currentGradeName,
      customerCount: 0,
      totalSpendHkd: 0,
      totalArHkd: 0,
    };
    cur.customerCount += 1;
    cur.totalSpendHkd = round2(cur.totalSpendHkd + c.accumulatedSalesHkd);
    cur.totalArHkd = round2(cur.totalArHkd + c.arBalanceHkd);
    gradeSummaryMap.set(c.currentGradeName, cur);
  }

  let filtered = allParsed;
  if (params.birthdayMonth && params.birthdayMonth >= 1 && params.birthdayMonth <= 12) {
    filtered = filtered.filter((c) => c.birthMonth === params.birthdayMonth);
  }
  if (params.onlyUpgradeCandidates) {
    filtered = filtered.filter((c) => c.recommendedGradeId !== null);
  }
  if (params.onlyWithArBalance) {
    filtered = filtered.filter((c) => c.arBalanceHkd > 0.005);
  }

  const upgradeCandidatesCount = allParsed.filter((c) => c.recommendedGradeId !== null).length;

  return {
    grades,
    gradeSummary: Array.from(gradeSummaryMap.values()).sort((a, b) => b.totalSpendHkd - a.totalSpendHkd),
    totals: {
      totalCustomers: filtered.length,
      upgradeCandidatesCount,
      totalAccumulatedSalesHkd: round2(filtered.reduce((s, r) => s + r.accumulatedSalesHkd, 0)),
      totalArBalanceHkd: round2(filtered.reduce((s, r) => s + r.arBalanceHkd, 0)),
    },
    rows: filtered.slice(0, maxRows),
  };
}

export async function applyAutoCustomerGradesTx(params: {
  shopId: number;
  updates: Array<{ customerId: number; newGradeId: number }>;
  staffId?: number;
}) {
  const conn = requireSharedDb();
  const validGrades = await conn.db.select({ id: customerGrades.id }).from(customerGrades);
  const validGradeIds = new Set(validGrades.map((g) => g.id));
  const valid = (Array.isArray(params.updates) ? params.updates : []).filter(
    (u): u is { customerId: number; newGradeId: number } =>
      Boolean(u) &&
      Number.isInteger(u.customerId) &&
      u.customerId > 0 &&
      Number.isInteger(u.newGradeId) &&
      validGradeIds.has(u.newGradeId),
  );
  if (valid.length === 0) return { ok: true, updatedCount: 0 };

  let updatedCount = 0;
  for (const u of valid) {
    await conn.db
      .update(customers)
      .set({ gradeId: u.newGradeId })
      .where(eq(customers.id, u.customerId));
    updatedCount += 1;
  }

  await conn.db.insert(auditLogs).values({
    shopId: params.shopId,
    staffId: params.staffId ?? null,
    action: "AUTO_GRADE_CUSTOMERS",
    entityType: "customers",
    entityId: `batch-${valid.length}`,
    details: { updatedCount, sample: valid.slice(0, 20) },
  });

  return { ok: true, updatedCount };
}
