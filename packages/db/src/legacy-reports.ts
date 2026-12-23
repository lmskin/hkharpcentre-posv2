import type mysql from "mysql2/promise";
import {
  requireSharedDb,
  resolveActiveStoreContext,
  resolveBankInCashForDate,
  resolveOpeningFloatForDate,
} from "./queries";
import { formatHktBusinessDate, formatLegacyByBill } from "./transactions";

type SqlRow = mysql.RowDataPacket;

export type LegacyExcelReportId =
  | "daily_payment"
  | "daily_sales_by_bill"
  | "delivery"
  | "deposit_report"
  | "deposit_remark"
  | "monthly_sales"
  | "monthly_sales_by_cat"
  | "payment_with_remark"
  | "payout_report"
  | "stock_quantity"
  | "stock_value"
  | "stock_office"
  | "yearly_sales"
  | "sales_with_product"
  | "delivery_address"
  | "txn_qty"
  | "txn_amt"
  | "txn_qty_by_shop"
  | "txn_amt_by_shop"
  | "delivery_detail_report"
  | "harp_delivery"
  | "bill_check"
  | "payment_by_bill";

export type LegacyReportDateBasis = "fulfilled" | "paid" | "order";

export type LegacyColKind =
  | "dimension"
  | "dimension_date"
  | "currency"
  | "integer"
  | "total_currency"
  | "total_integer";

export interface LegacySheetColumn {
  key: string;
  label: string;
  kind: LegacyColKind;
  widthChars: number;
  align: "left" | "right";
}

export interface LegacySheetReport {
  reportId: LegacyExcelReportId;
  fileBaseName: string;
  titleZh: string;
  titleEn: string;
  requiresDateRange: boolean;
  supportsDateBasis: boolean;
  dateBasis: LegacyReportDateBasis;
  fromDate: string;
  toDate: string;
  headerLine1: string;
  headerLine2: string;
  columns: LegacySheetColumn[];
  rows: Array<Array<string | number | null>>;
  grandTotalRow: Array<string | number | null>;
}

const COMPLETED_SALES_SQL =
  "b.status NOT IN ('cancelled', 'held') AND b.doc_type IN ('RETAIL_SALE', 'SALES_INVOICE', 'SALES_RETURN') AND (b.source_table = 'POS_V2' OR b.legacy_xc NOT IN (22, 23))";
const EFF_FULFILLED_SQL =
  "COALESCE(b.fulfilled_business_date, CASE WHEN b.is_deposit_order = 0 THEN b.business_date ELSE NULL END)";

const ZH_TENDER_LABELS: Readonly<Record<string, string>> = {
  AMEX: "AE",
  BANK_XFER: "Bank Transfer",
  CHEQUE: "Cheque",
  MASTERCARD: "MasterCard",
  VISA: "Visa",
  WECHAT_PAY: "WeChat Pay",
  OCTOPUS: "八達通",
  ALIPAY: "支付寶",
  CASH: "現金",
  DLY_BAL: "送貨尾數",
  UNIONPAY: "銀聯",
};

const EN_TENDER_LABELS: Readonly<Record<string, string>> = {
  AMEX: "AE",
  ALIPAY: "AliPay",
  BANK_XFER: "Bank Transfer",
  CASH: "Cash",
  CHEQUE: "Cheque",
  DLY_BAL: "Dly Bal",
  MASTERCARD: "MasterCard",
  OCTOPUS: "Octopus",
  UNIONPAY: "Union Pay",
  VISA: "Visa",
  WECHAT_PAY: "WeChat Pay",
};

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

function fmtSlashDate(ymd: string): string {
  const [y, m, d] = ymd.split("-").map(Number);
  if (!y || !m || !d) return ymd;
  return `${y}/${m}/${d}`;
}

function fmtEnglishDate(ymd: string): string {
  const [y, m, d] = ymd.split("-").map(Number);
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  if (!y || !m || !d) return ymd;
  return `${String(d).padStart(2, "0")} ${months[m - 1] ?? ""} ${y}`;
}

function sortTenderCodes(codes: Iterable<string>, labels: Readonly<Record<string, string>>): string[] {
  return Array.from(new Set(codes)).sort((a, b) =>
    (labels[a] ?? a).localeCompare(labels[b] ?? b, "en-US"),
  );
}

async function resolveShopInfo(shopId: number): Promise<{ shopNameEn: string; shopLabel: string }> {
  const { pool } = requireSharedDb();
  const [rows] = await pool.query<SqlRow[]>(
    "SELECT legacy_sn, name_en FROM shops WHERE id = ? LIMIT 1",
    [shopId],
  );
  const s = rows[0];
  const shopNameEn = str(s?.name_en || "Central");
  const legacySn = s ? num(s.legacy_sn) : 1;
  return { shopNameEn, shopLabel: `${shopNameEn}(${legacySn})` };
}

export async function getLegacySheetReport(params: {
  reportId: LegacyExcelReportId;
  fromDate: string;
  toDate: string;
  shopId?: number;
  dateBasis?: LegacyReportDateBasis;
  categoryC1?: number;
  q?: string;
}): Promise<LegacySheetReport> {
  const { pool } = requireSharedDb();
  const shopId = params.shopId ?? (await resolveActiveStoreContext()).shopId;
  const { fromDate, toDate } = params;
  const dateBasis: LegacyReportDateBasis = params.dateBasis ?? "fulfilled";
  const { shopNameEn } = await resolveShopInfo(shopId);
  const dateSpan = `[${fmtSlashDate(fromDate)} - ${fmtSlashDate(toDate)}]`;

  if (params.reportId === "daily_payment") {
    const billDateFilter =
      dateBasis === "paid"
        ? "DATE_FORMAT(bp.paid_at, '%Y-%m-%d') BETWEEN ? AND ?"
        : "COALESCE(b.fulfilled_business_date, b.business_date) BETWEEN ? AND ?";

    const [pmtRows] = await pool.query<SqlRow[]>(
      `SELECT
         DATE_FORMAT(bp.paid_at, '%Y-%m-%d') AS pay_day,
         bp.tender_code,
         COALESCE(SUM(CASE WHEN b.doc_type = 'SALES_RETURN' THEN -bp.amount ELSE bp.amount END), 0) AS amt
       FROM bill_payments bp
       INNER JOIN bills b ON b.id = bp.bill_id
       WHERE b.shop_id = ?
         AND ${COMPLETED_SALES_SQL}
         AND bp.voided = 0
         AND ${billDateFilter}
       GROUP BY pay_day, bp.tender_code
       ORDER BY pay_day ASC`,
      [shopId, fromDate, toDate],
    );

    const depOrderDates = new Set<string>();
    if (dateBasis !== "paid") {
      const [depRows] = await pool.query<SqlRow[]>(
        `SELECT DISTINCT b.business_date AS bd
         FROM bills b
         WHERE b.shop_id = ?
           AND ${COMPLETED_SALES_SQL}
           AND b.is_deposit_order = 1
           AND COALESCE(b.fulfilled_business_date, b.business_date) BETWEEN ? AND ?`,
        [shopId, fromDate, toDate],
      );
      for (const r of depRows) depOrderDates.add(str(r.bd));
    }

    const dayMap = new Map<string, Record<string, number>>();
    const activeCodes = new Set<string>();
    for (const r of pmtRows) {
      const day = str(r.pay_day);
      const code = str(r.tender_code);
      const amt = round2(num(r.amt));
      if (amt !== 0) activeCodes.add(code);
      const bucket = dayMap.get(day) ?? {};
      bucket[code] = round2((bucket[code] ?? 0) + amt);
      dayMap.set(day, bucket);
    }
    for (const bd of depOrderDates) {
      if (!dayMap.has(bd)) dayMap.set(bd, {});
      activeCodes.add("DLY_BAL");
    }

    const tenderCols =
      activeCodes.size > 0
        ? sortTenderCodes(activeCodes, ZH_TENDER_LABELS)
        : ["BANK_XFER", "VISA", "OCTOPUS", "CASH", "DLY_BAL"];
    const sortedDays = Array.from(dayMap.keys()).sort((a, b) => a.localeCompare(b));
    const colTotals: Record<string, number> = {};
    let grandTotal = 0;

    const rows = sortedDays.map((day) => {
      const bucket = dayMap.get(day) ?? {};
      let rowSum = 0;
      const cells: Array<string | number | null> = [day];
      for (const code of tenderCols) {
        if (code === "DLY_BAL") {
          cells.push(depOrderDates.has(day) ? "-" : null);
          continue;
        }
        const val = round2(bucket[code] ?? 0);
        if (val !== 0) {
          cells.push(val);
          colTotals[code] = round2((colTotals[code] ?? 0) + val);
          rowSum = round2(rowSum + val);
        } else {
          cells.push(null);
        }
      }
      grandTotal = round2(grandTotal + rowSum);
      cells.push(rowSum);
      return cells;
    });

    const columns: LegacySheetColumn[] = [
      { key: "byDay", label: "按日", kind: "dimension_date", widthChars: 11, align: "left" },
      ...tenderCols.map((code) => ({
        key: code,
        label: ZH_TENDER_LABELS[code] ?? code,
        kind: "currency" as const,
        widthChars: Math.max(9, (ZH_TENDER_LABELS[code] ?? code).length + 3),
        align: "right" as const,
      })),
      { key: "total", label: "總計", kind: "total_currency", widthChars: 13, align: "right" },
    ];

    const grandTotalRow: Array<string | number | null> = [
      "總計",
      ...tenderCols.map((code) => (code === "DLY_BAL" ? null : colTotals[code] ? colTotals[code] : null)),
      grandTotal,
    ];

    return {
      reportId: "daily_payment",
      fileBaseName: "Daily Payment",
      titleZh: "每日收款報表 (Daily Payment)",
      titleEn: "Daily Payment",
      requiresDateRange: true,
      supportsDateBasis: true,
      dateBasis,
      fromDate,
      toDate,
      headerLine1: `欄標題:  付款方法   /  內容:  金額 | 營業日  ${dateSpan}`,
      headerLine2: "列標題: / 按日",
      columns,
      rows,
      grandTotalRow,
    };
  }

  if (params.reportId === "daily_sales_by_bill") {
    const [billRows] = await pool.query<SqlRow[]>(
      `SELECT
         s.name_en AS shop_name,
         ${EFF_FULFILLED_SQL} AS eff_date,
         b.invoice_no,
         COALESCE(SUM(CASE WHEN b.doc_type = 'SALES_RETURN' THEN -bl.quantity ELSE bl.quantity END), 0) AS qty,
         COALESCE(SUM(CASE WHEN b.doc_type = 'SALES_RETURN' THEN -bl.line_total ELSE bl.line_total END), 0) AS sales_amt,
         COALESCE(SUM(CASE WHEN b.doc_type = 'SALES_RETURN' THEN -(bl.quantity * bl.unit_price - bl.line_total) ELSE (bl.quantity * bl.unit_price - bl.line_total) END), 0) AS disc_given,
         COALESCE(SUM((CASE WHEN b.doc_type = 'SALES_RETURN' THEN -bl.quantity ELSE bl.quantity END) * COALESCE(NULLIF(sb.moving_avg_cost, 0), NULLIF(p.avg_cost, 0), 0)), 0) AS cost_amt
       FROM bills b
       INNER JOIN shops s ON s.id = b.shop_id
       INNER JOIN bill_lines bl ON bl.bill_id = b.id
       LEFT JOIN products p ON p.id = bl.product_id
       LEFT JOIN stock_balances sb ON sb.product_id = bl.product_id AND sb.shop_id = b.shop_id
       WHERE b.shop_id = ?
         AND ${COMPLETED_SALES_SQL}
         AND ${EFF_FULFILLED_SQL} BETWEEN ? AND ?
         AND bl.cancelled = 0
         AND bl.legacy_dk > 0
       GROUP BY b.id, s.name_en, eff_date, b.invoice_no
       ORDER BY eff_date ASC, b.invoice_no ASC`,
      [shopId, fromDate, toDate],
    );

    let sumQty = 0;
    let sumSales = 0;
    let sumDisc = 0;
    let sumCost = 0;
    let sumMargin = 0;

    const rows = billRows
      .map((r) => {
        const qty = round2(num(r.qty));
        const sales = round2(num(r.sales_amt));
        const disc = round2(num(r.disc_given));
        const cost = round2(num(r.cost_amt));
        const margin = round2(sales - cost);
        sumQty = round2(sumQty + qty);
        sumSales = round2(sumSales + sales);
        sumDisc = round2(sumDisc + disc);
        sumCost = round2(sumCost + cost);
        sumMargin = round2(sumMargin + margin);
        return {
          byBill: formatLegacyByBill(str(r.invoice_no)),
          effDate: str(r.eff_date),
          cells: [
            str(r.shop_name),
            str(r.eff_date),
            formatLegacyByBill(str(r.invoice_no)),
            qty,
            sales,
            disc,
            0,
            sales,
            margin,
            cost,
          ] as Array<string | number | null>,
        };
      })
      .sort((a, b) => a.effDate.localeCompare(b.effDate) || a.byBill.localeCompare(b.byBill))
      .map((r) => r.cells);

    return {
      reportId: "daily_sales_by_bill",
      fileBaseName: "Daily Sales byBill",
      titleZh: "每日銷售明細 - 按單 (Daily Sales byBill)",
      titleEn: "Daily Sales byBill",
      requiresDateRange: true,
      supportsDateBasis: false,
      dateBasis: "fulfilled",
      fromDate,
      toDate,
      headerLine1: `欄標題:  詳細資料   /  內容:  詳細資料 | 營業日 ${dateSpan}`,
      headerLine2: `列標題:   ${shopNameEn} / 按單 / 按日`,
      columns: [
        { key: "shop", label: "分店", kind: "dimension", widthChars: 9, align: "left" },
        { key: "byDay", label: "按日", kind: "dimension_date", widthChars: 11, align: "left" },
        { key: "byBill", label: "按單", kind: "dimension", widthChars: 14, align: "left" },
        { key: "qty", label: "數量", kind: "integer", widthChars: 8, align: "right" },
        { key: "sales", label: "營業額 $", kind: "currency", widthChars: 13, align: "right" },
        { key: "discGiven", label: "折扣付出", kind: "currency", widthChars: 11, align: "right" },
        { key: "discProrata", label: "折扣攤派", kind: "currency", widthChars: 11, align: "right" },
        { key: "postDisc", label: "已攤派價", kind: "currency", widthChars: 13, align: "right" },
        { key: "margin", label: "毛利(定) $", kind: "currency", widthChars: 13, align: "right" },
        { key: "cost", label: "成本(定) $", kind: "currency", widthChars: 11, align: "right" },
      ],
      rows,
      grandTotalRow: [null, null, null, sumQty, sumSales, sumDisc, null, sumSales, sumMargin, sumCost],
    };
  }

  if (params.reportId === "delivery") {
    const [dlyRows] = await pool.query<SqlRow[]>(
      `SELECT
         s.name_en AS shop_name,
         COALESCE(d.delivered_date, DATE_FORMAT(d.scheduled_date, '%Y-%m-%d'), b.business_date) AS by_day,
         COALESCE(d.delivery_no, CONCAT('DLY-', b.invoice_no)) AS delivery_no,
         COALESCE(NULLIF(d.legacy_orl, ''), b.invoice_no) AS sales_no,
         d.address_line1,
         d.address_line2,
         d.address_line3,
         d.delivery_address,
         b.source_table
       FROM delivery_orders d
       INNER JOIN bills b ON b.id = d.bill_id
       INNER JOIN shops s ON s.id = b.shop_id
       WHERE b.shop_id = ?
         AND b.status <> 'cancelled'
         AND COALESCE(d.delivered_date, DATE_FORMAT(d.scheduled_date, '%Y-%m-%d'), b.business_date) BETWEEN ? AND ?
         AND (b.source_table = 'POS_V2' OR d.address_line1 <> '' OR d.delivery_address <> '')
       ORDER BY by_day ASC, delivery_no ASC`,
      [shopId, fromDate, toDate],
    );

    const rows = dlyRows.map((r) => [
      str(r.shop_name),
      str(r.by_day),
      str(r.delivery_no),
      str(r.sales_no),
      str(r.address_line1) || str(r.delivery_address),
      str(r.address_line2) || null,
      str(r.address_line3) || null,
      1,
    ]);

    return {
      reportId: "delivery",
      fileBaseName: "Delivery",
      titleZh: "送貨單報表 (Delivery)",
      titleEn: "Delivery",
      requiresDateRange: true,
      supportsDateBasis: false,
      dateBasis: "fulfilled",
      fromDate,
      toDate,
      headerLine1: `Column:  List Detail   /  Data:  Sales Amt | Bus Dt : Enter Dates ${dateSpan}`,
      headerLine2: "Row:   List Shop / By Bill / ByDay",
      columns: [
        { key: "shop", label: "Shop", kind: "dimension", widthChars: 9, align: "left" },
        { key: "byDay", label: "ByDay", kind: "dimension_date", widthChars: 11, align: "left" },
        { key: "dlyNo", label: "送貨單號", kind: "dimension", widthChars: 14, align: "left" },
        { key: "salesNo", label: "銷售單號", kind: "dimension", widthChars: 22, align: "left" },
        { key: "addr1", label: "地址", kind: "dimension", widthChars: 42, align: "left" },
        { key: "addr2", label: "地址2行", kind: "dimension", widthChars: 24, align: "left" },
        { key: "addr3", label: "地址3行", kind: "dimension", widthChars: 24, align: "left" },
        { key: "billCount", label: "Bill Count", kind: "integer", widthChars: 11, align: "right" },
      ],
      rows,
      grandTotalRow: [null, null, null, null, null, null, null, rows.length],
    };
  }

  if (params.reportId === "deposit_report") {
    const [depRows] = await pool.query<SqlRow[]>(
      `SELECT
         s.name_en AS shop_name,
         COALESCE(c.legacy_id, '0') AS cust_code,
         COALESCE(NULLIF(c.name_zh, ''), NULLIF(c.name_en, ''), '一般顧客') AS cust_name,
         b.business_date AS sales_date,
         b.invoice_no,
         b.fulfilled_business_date,
         b.pickup_date,
         d.delivery_status,
         d.delivered_date,
         b.net_amount,
         b.paid_amount,
         b.balance_due
       FROM bills b
       INNER JOIN shops s ON s.id = b.shop_id
       LEFT JOIN customers c ON c.id = b.customer_id
       LEFT JOIN delivery_orders d ON d.bill_id = b.id
       WHERE b.shop_id = ?
         AND b.business_date BETWEEN ? AND ?
         AND ${COMPLETED_SALES_SQL}
         AND b.doc_type <> 'SALES_RETURN'
         AND (b.is_deposit_order = 1 OR d.id IS NOT NULL OR b.doc_type = 'SALES_INVOICE')
       ORDER BY CAST(COALESCE(c.legacy_id, '0') AS UNSIGNED) ASC, b.business_date ASC, b.invoice_no ASC`,
      [shopId, fromDate, toDate],
    );

    let sumSales = 0;
    let sumDeposit = 0;
    let sumBalance = 0;

    const rows = depRows.map((r) => {
      const completed = Boolean(r.fulfilled_business_date) || str(r.delivery_status) === "delivered";
      const pickupDate = completed
        ? str(r.pickup_date || r.delivered_date || r.fulfilled_business_date || " ")
        : " ";
      const salesAmt = round2(num(r.net_amount));
      const paidAmt = round2(num(r.paid_amount));
      const balAmt = round2(num(r.balance_due));
      sumSales = round2(sumSales + salesAmt);
      sumDeposit = round2(sumDeposit + paidAmt);
      sumBalance = round2(sumBalance + balAmt);

      return [
        str(r.shop_name),
        `${str(r.cust_code)}-${str(r.cust_name)}`,
        str(r.sales_date),
        formatLegacyByBill(str(r.invoice_no)),
        completed ? "Completed" : "Outstanding",
        pickupDate,
        salesAmt,
        paidAmt > 0 ? paidAmt : "-",
        "-",
        balAmt > 0 ? balAmt : "-",
      ] as Array<string | number | null>;
    });

    return {
      reportId: "deposit_report",
      fileBaseName: "Deposit Report",
      titleZh: "訂金及未完成訂單報表 (Deposit Report)",
      titleEn: "Deposit Report",
      requiresDateRange: true,
      supportsDateBasis: false,
      dateBasis: "order",
      fromDate,
      toDate,
      headerLine1: `Column:  List Detail   /  Data:  Detail | Bus Dt ${dateSpan}`,
      headerLine2: "Row: / List Cat1 / ByYear",
      columns: [
        { key: "shop", label: "Shop", kind: "dimension", widthChars: 9, align: "left" },
        { key: "client", label: "Client", kind: "dimension", widthChars: 28, align: "left" },
        { key: "salesDate", label: "Sales Date", kind: "dimension_date", widthChars: 11, align: "left" },
        { key: "byBill", label: "ByBill", kind: "dimension", widthChars: 14, align: "left" },
        { key: "status", label: "Status", kind: "dimension", widthChars: 12, align: "left" },
        { key: "pickupDate", label: "Pickup Date", kind: "dimension_date", widthChars: 12, align: "left" },
        { key: "salesAmt", label: "Sales Amt $", kind: "currency", widthChars: 13, align: "right" },
        { key: "deposit", label: "Deposit $", kind: "currency", widthChars: 13, align: "right" },
        { key: "payment", label: "Payment $", kind: "currency", widthChars: 10, align: "right" },
        { key: "balance", label: "Balance $", kind: "currency", widthChars: 13, align: "right" },
      ],
      rows,
      grandTotalRow: [null, null, null, null, null, null, sumSales, sumDeposit, null, sumBalance],
    };
  }

  if (params.reportId === "deposit_remark") {
    const pmtFilter =
      dateBasis === "paid"
        ? "DATE_FORMAT(bp.paid_at, '%Y-%m-%d') BETWEEN ? AND ?"
        : "COALESCE(b.fulfilled_business_date, b.business_date) BETWEEN ? AND ?";

    const [pmtRows] = await pool.query<SqlRow[]>(
      `SELECT
         s.name_en AS shop_name,
         b.invoice_no,
         DATE_FORMAT(bp.paid_at, '%Y-%m-%d') AS pay_day,
         COALESCE(NULLIF(bp.remarks, ''), NULLIF(bp.reference_no, ''), '') AS pay_remark,
         bp.tender_code,
         COALESCE(SUM(CASE WHEN b.doc_type = 'SALES_RETURN' THEN -bp.amount ELSE bp.amount END), 0) AS amt
       FROM bill_payments bp
       INNER JOIN bills b ON b.id = bp.bill_id
       INNER JOIN shops s ON s.id = b.shop_id
       WHERE b.shop_id = ?
         AND ${COMPLETED_SALES_SQL}
         AND bp.voided = 0
         AND (b.is_deposit_order = 1 OR b.doc_type = 'SALES_INVOICE')
         AND ${pmtFilter}
       GROUP BY s.name_en, b.invoice_no, pay_day, pay_remark, bp.tender_code`,
      [shopId, fromDate, toDate],
    );

    const markerBills: Array<{ shopName: string; byBill: string; byDay: string }> = [];
    if (dateBasis !== "paid") {
      const [depOrders] = await pool.query<SqlRow[]>(
        `SELECT s.name_en AS shop_name, b.invoice_no, b.business_date
         FROM bills b
         INNER JOIN shops s ON s.id = b.shop_id
         WHERE b.shop_id = ?
           AND ${COMPLETED_SALES_SQL}
           AND b.is_deposit_order = 1
           AND COALESCE(b.fulfilled_business_date, b.business_date) BETWEEN ? AND ?`,
        [shopId, fromDate, toDate],
      );
      for (const r of depOrders) {
        markerBills.push({
          shopName: str(r.shop_name),
          byBill: formatLegacyByBill(str(r.invoice_no)),
          byDay: str(r.business_date),
        });
      }
    }

    interface RemarkRowBucket {
      shopName: string;
      byBill: string;
      byDay: string;
      payRemark: string;
      hasDlyBal: boolean;
      tenders: Record<string, number>;
    }
    const rowMap = new Map<string, RemarkRowBucket>();
    const activeCodes = new Set<string>();

    for (const m of markerBills) {
      const key = `${m.shopName}|${m.byBill}|${m.byDay}|`;
      const existing = rowMap.get(key) ?? {
        shopName: m.shopName,
        byBill: m.byBill,
        byDay: m.byDay,
        payRemark: "",
        hasDlyBal: false,
        tenders: {},
      };
      existing.hasDlyBal = true;
      activeCodes.add("DLY_BAL");
      rowMap.set(key, existing);
    }

    for (const r of pmtRows) {
      const shopName = str(r.shop_name);
      const byBill = formatLegacyByBill(str(r.invoice_no));
      const byDay = str(r.pay_day);
      const payRemark = str(r.pay_remark);
      const code = str(r.tender_code);
      const amt = round2(num(r.amt));
      const key = `${shopName}|${byBill}|${byDay}|${payRemark}`;
      const existing = rowMap.get(key) ?? {
        shopName,
        byBill,
        byDay,
        payRemark,
        hasDlyBal: false,
        tenders: {},
      };
      if (amt !== 0) activeCodes.add(code);
      existing.tenders[code] = round2((existing.tenders[code] ?? 0) + amt);
      rowMap.set(key, existing);
    }

    const tenderCols =
      activeCodes.size > 0
        ? sortTenderCodes(activeCodes, EN_TENDER_LABELS)
        : ["BANK_XFER", "CASH", "DLY_BAL", "VISA"];
    const sortedBuckets = Array.from(rowMap.values()).sort(
      (a, b) =>
        a.byBill.localeCompare(b.byBill) ||
        a.byDay.localeCompare(b.byDay) ||
        a.payRemark.localeCompare(b.payRemark),
    );

    const colTotals: Record<string, number> = {};
    let grandTotal = 0;

    const rows = sortedBuckets.map((bkt) => {
      let rowSum = 0;
      const cells: Array<string | number | null> = [
        bkt.shopName,
        bkt.byBill,
        bkt.byDay,
        bkt.payRemark || null,
      ];
      for (const code of tenderCols) {
        if (code === "DLY_BAL") {
          cells.push(bkt.hasDlyBal ? "-" : null);
          continue;
        }
        const val = round2(bkt.tenders[code] ?? 0);
        if (val !== 0) {
          cells.push(val);
          colTotals[code] = round2((colTotals[code] ?? 0) + val);
          rowSum = round2(rowSum + val);
        } else {
          cells.push(null);
        }
      }
      grandTotal = round2(grandTotal + rowSum);
      cells.push(rowSum);
      return cells;
    });

    const columns: LegacySheetColumn[] = [
      { key: "shop", label: "Shop", kind: "dimension", widthChars: 9, align: "left" },
      { key: "byBill", label: "ByBill", kind: "dimension", widthChars: 14, align: "left" },
      { key: "byDay", label: "ByDay", kind: "dimension_date", widthChars: 11, align: "left" },
      { key: "payRemark", label: "PayRemark", kind: "dimension", widthChars: 34, align: "left" },
      ...tenderCols.map((code) => ({
        key: code,
        label: EN_TENDER_LABELS[code] ?? code,
        kind: "currency" as const,
        widthChars: Math.max(9, (EN_TENDER_LABELS[code] ?? code).length + 3),
        align: "right" as const,
      })),
      { key: "total", label: "總計", kind: "total_currency", widthChars: 13, align: "right" },
    ];

    return {
      reportId: "deposit_remark",
      fileBaseName: "Deposit remark",
      titleZh: "訂金收款備註報表 (Deposit remark)",
      titleEn: "Deposit remark",
      requiresDateRange: true,
      supportsDateBasis: true,
      dateBasis,
      fromDate,
      toDate,
      headerLine1: `Column:  Pay Method   /  Data:  Amount | Bus Dt ${dateSpan}`,
      headerLine2: "Row:   List Shop / ByDay",
      columns,
      rows,
      grandTotalRow: [
        "總計",
        null,
        null,
        null,
        ...tenderCols.map((code) => (code === "DLY_BAL" ? null : colTotals[code] ? colTotals[code] : null)),
        grandTotal,
      ],
    };
  }

  if (params.reportId === "payment_with_remark") {
    const pmtFilter =
      dateBasis === "paid"
        ? "DATE_FORMAT(bp.paid_at, '%Y-%m-%d') BETWEEN ? AND ?"
        : "COALESCE(b.fulfilled_business_date, b.business_date) BETWEEN ? AND ?";

    const [pmtRows] = await pool.query<SqlRow[]>(
      `SELECT
         s.name_en AS shop_name,
         DATE_FORMAT(bp.paid_at, '%Y-%m-%d') AS pay_day,
         COALESCE(NULLIF(bp.remarks, ''), NULLIF(bp.reference_no, ''), '') AS pay_remark,
         bp.tender_code,
         COALESCE(SUM(CASE WHEN b.doc_type = 'SALES_RETURN' THEN -bp.amount ELSE bp.amount END), 0) AS amt
       FROM bill_payments bp
       INNER JOIN bills b ON b.id = bp.bill_id
       INNER JOIN shops s ON s.id = b.shop_id
       WHERE b.shop_id = ?
         AND ${COMPLETED_SALES_SQL}
         AND bp.voided = 0
         AND ${pmtFilter}
       GROUP BY s.name_en, pay_day, pay_remark, bp.tender_code`,
      [shopId, fromDate, toDate],
    );

    const depOrderKeys = new Set<string>();
    if (dateBasis !== "paid") {
      const [depRows] = await pool.query<SqlRow[]>(
        `SELECT DISTINCT s.name_en AS shop_name, b.business_date AS bd
         FROM bills b
         INNER JOIN shops s ON s.id = b.shop_id
         WHERE b.shop_id = ?
           AND ${COMPLETED_SALES_SQL}
           AND b.is_deposit_order = 1
           AND COALESCE(b.fulfilled_business_date, b.business_date) BETWEEN ? AND ?`,
        [shopId, fromDate, toDate],
      );
      for (const r of depRows) depOrderKeys.add(`${str(r.shop_name)}|${str(r.bd)}`);
    }

    interface PmtRemBucket {
      shopName: string;
      byDay: string;
      payRemark: string;
      hasDlyBal: boolean;
      tenders: Record<string, number>;
    }
    const rowMap = new Map<string, PmtRemBucket>();
    const activeCodes = new Set<string>();

    for (const sk of depOrderKeys) {
      const [shopName, byDay] = sk.split("|");
      const key = `${shopName}|${byDay}|`;
      const bkt = rowMap.get(key) ?? {
        shopName: shopName!,
        byDay: byDay!,
        payRemark: "",
        hasDlyBal: false,
        tenders: {},
      };
      bkt.hasDlyBal = true;
      activeCodes.add("DLY_BAL");
      rowMap.set(key, bkt);
    }

    for (const r of pmtRows) {
      const shopName = str(r.shop_name);
      const byDay = str(r.pay_day);
      const payRemark = str(r.pay_remark);
      const code = str(r.tender_code);
      const amt = round2(num(r.amt));
      const key = `${shopName}|${byDay}|${payRemark}`;
      const bkt = rowMap.get(key) ?? {
        shopName,
        byDay,
        payRemark,
        hasDlyBal: false,
        tenders: {},
      };
      if (amt !== 0) activeCodes.add(code);
      bkt.tenders[code] = round2((bkt.tenders[code] ?? 0) + amt);
      rowMap.set(key, bkt);
    }

    const tenderCols =
      activeCodes.size > 0
        ? sortTenderCodes(activeCodes, EN_TENDER_LABELS)
        : ["BANK_XFER", "CASH", "DLY_BAL", "VISA"];
    const sortedBuckets = Array.from(rowMap.values()).sort(
      (a, b) =>
        a.shopName.localeCompare(b.shopName) ||
        a.byDay.localeCompare(b.byDay) ||
        a.payRemark.localeCompare(b.payRemark),
    );

    const colTotals: Record<string, number> = {};
    let grandTotal = 0;

    const rows = sortedBuckets.map((bkt) => {
      let rowSum = 0;
      const cells: Array<string | number | null> = [bkt.shopName, bkt.byDay, bkt.payRemark || null];
      for (const code of tenderCols) {
        if (code === "DLY_BAL") {
          cells.push(bkt.hasDlyBal ? "-" : null);
          continue;
        }
        const val = round2(bkt.tenders[code] ?? 0);
        if (val !== 0) {
          cells.push(val);
          colTotals[code] = round2((colTotals[code] ?? 0) + val);
          rowSum = round2(rowSum + val);
        } else {
          cells.push(null);
        }
      }
      grandTotal = round2(grandTotal + rowSum);
      cells.push(rowSum);
      return cells;
    });

    const columns: LegacySheetColumn[] = [
      { key: "shop", label: "Shop", kind: "dimension", widthChars: 9, align: "left" },
      { key: "byDay", label: "ByDay", kind: "dimension_date", widthChars: 11, align: "left" },
      { key: "payRemark", label: "PayRemark", kind: "dimension", widthChars: 34, align: "left" },
      ...tenderCols.map((code) => ({
        key: code,
        label: EN_TENDER_LABELS[code] ?? code,
        kind: "currency" as const,
        widthChars: Math.max(9, (EN_TENDER_LABELS[code] ?? code).length + 3),
        align: "right" as const,
      })),
      { key: "total", label: "總計", kind: "total_currency", widthChars: 13, align: "right" },
    ];

    return {
      reportId: "payment_with_remark",
      fileBaseName: "Payment with remark",
      titleZh: "收款連備註報表 (Payment with remark)",
      titleEn: "Payment with remark",
      requiresDateRange: true,
      supportsDateBasis: true,
      dateBasis,
      fromDate,
      toDate,
      headerLine1: `Column:  Pay Method   /  Data:  Amount | Bus Dt : Enter Dates ${dateSpan}`,
      headerLine2: "Row:   List Shop / ByDay",
      columns,
      rows,
      grandTotalRow: [
        "總計",
        null,
        null,
        ...tenderCols.map((code) => (code === "DLY_BAL" ? null : colTotals[code] ? colTotals[code] : null)),
        grandTotal,
      ],
    };
  }

  if (params.reportId === "monthly_sales") {
    const [catRows] = await pool.query<SqlRow[]>(
      `SELECT
         COALESCE(NULLIF(c.name_en, ''), NULLIF(c.name_zh, ''), CONCAT('Category ', bl.category_c1)) AS cat_name,
         DATE_FORMAT(STR_TO_DATE(${EFF_FULFILLED_SQL}, '%Y-%m-%d'), '%Y/%m') AS ym,
         COALESCE(SUM(CASE WHEN b.doc_type = 'SALES_RETURN' THEN -bl.quantity ELSE bl.quantity END), 0) AS qty
       FROM bill_lines bl
       INNER JOIN bills b ON b.id = bl.bill_id
       LEFT JOIN categories c ON c.legacy_c1 = bl.category_c1
       WHERE b.shop_id = ?
         AND ${COMPLETED_SALES_SQL}
         AND ${EFF_FULFILLED_SQL} BETWEEN ? AND ?
         AND bl.cancelled = 0
         AND bl.legacy_dk > 0
       GROUP BY cat_name, ym`,
      [shopId, fromDate, toDate],
    );

    const monthSet = new Set<string>();
    const catMap = new Map<string, Record<string, number>>();
    for (const r of catRows) {
      const cat = str(r.cat_name);
      const ym = str(r.ym);
      const qty = round2(num(r.qty));
      monthSet.add(ym);
      const bucket = catMap.get(cat) ?? {};
      bucket[ym] = round2((bucket[ym] ?? 0) + qty);
      catMap.set(cat, bucket);
    }

    const months =
      monthSet.size > 0
        ? Array.from(monthSet).sort((a, b) => a.localeCompare(b))
        : [`${fromDate.slice(0, 4)}/${fromDate.slice(5, 7)}`];
    const cats = Array.from(catMap.keys()).sort((a, b) => a.localeCompare(b, "en-US", { sensitivity: "base" }));
    const monthTotals: Record<string, number> = {};
    let grandQty = 0;

    const rows = cats.map((cat) => {
      const bkt = catMap.get(cat) ?? {};
      let rowSum = 0;
      const cells: Array<string | number | null> = [cat];
      for (const ym of months) {
        const q = round2(bkt[ym] ?? 0);
        if (q !== 0) {
          cells.push(q);
          monthTotals[ym] = round2((monthTotals[ym] ?? 0) + q);
          rowSum = round2(rowSum + q);
        } else {
          cells.push(null);
        }
      }
      grandQty = round2(grandQty + rowSum);
      cells.push(rowSum);
      return cells;
    });

    const columns: LegacySheetColumn[] = [
      { key: "category1", label: "Category1", kind: "dimension", widthChars: 24, align: "left" },
      ...months.map((ym) => ({
        key: ym,
        label: ym,
        kind: "integer" as const,
        widthChars: 10,
        align: "right" as const,
      })),
      { key: "total", label: "總計", kind: "total_integer", widthChars: 10, align: "right" },
    ];

    return {
      reportId: "monthly_sales",
      fileBaseName: "Monthly Sales",
      titleZh: "每月分類銷售量報表 (Monthly Sales)",
      titleEn: "Monthly Sales",
      requiresDateRange: true,
      supportsDateBasis: false,
      dateBasis: "fulfilled",
      fromDate,
      toDate,
      headerLine1: `Column:  ByMonth   /  Data:  Quantity | Bus Dt : Enter Dates ${dateSpan}`,
      headerLine2: "Row: / List Cat1",
      columns,
      rows,
      grandTotalRow: ["總計", ...months.map((ym) => monthTotals[ym] ?? 0), grandQty],
    };
  }

  if (params.reportId === "payout_report") {
    const [payRows] = await pool.query<SqlRow[]>(
      `SELECT
         s.name_en AS shop_name,
         b.business_date AS by_day,
         b.invoice_no,
         COALESCE(NULLIF(bl.sku, ''), 'HCPO001') AS sku,
         COALESCE(NULLIF(bl.name_en, ''), NULLIF(bl.name_zh, ''), 'Petty Cash') AS prod_name,
         COALESCE(NULLIF(bl.notes, ''), NULLIF(b.notes, ''), NULLIF(pcv.reason, ''), '') AS remarks,
         b.net_amount
       FROM bills b
       INNER JOIN shops s ON s.id = b.shop_id
       LEFT JOIN bill_lines bl ON bl.bill_id = b.id AND bl.line_no = 1
       LEFT JOIN petty_cash_vouchers pcv ON pcv.bill_id = b.id
       WHERE b.shop_id = ?
         AND b.doc_type = 'PETTY_PAYOUT'
         AND b.status NOT IN ('cancelled', 'held')
         AND b.business_date BETWEEN ? AND ?
       ORDER BY b.business_date ASC, b.invoice_no ASC`,
      [shopId, fromDate, toDate],
    );

    let sumAmt = 0;
    const rows = payRows.map((r) => {
      const amt = round2(num(r.net_amount));
      sumAmt = round2(sumAmt + amt);
      const rem = str(r.remarks);
      return [
        str(r.shop_name),
        str(r.by_day),
        formatLegacyByBill(str(r.invoice_no)),
        `${str(r.sku)} - ${str(r.prod_name)}`,
        rem || null,
        amt,
      ] as Array<string | number | null>;
    });

    return {
      reportId: "payout_report",
      fileBaseName: "Payout Report",
      titleZh: "門市支出報表 (Payout Report)",
      titleEn: "Payout Report",
      requiresDateRange: true,
      supportsDateBasis: false,
      dateBasis: "order",
      fromDate,
      toDate,
      headerLine1: `Column:  List Detail   /  Data:  Amount ${dateSpan}`,
      headerLine2: `Row:   ${shopNameEn}(Show Product) / ByYear`,
      columns: [
        { key: "shop", label: "Shop", kind: "dimension", widthChars: 9, align: "left" },
        { key: "byDay", label: "ByDay", kind: "dimension_date", widthChars: 11, align: "left" },
        { key: "byBill", label: "ByBill", kind: "dimension", widthChars: 14, align: "left" },
        { key: "product", label: "Product", kind: "dimension", widthChars: 24, align: "left" },
        { key: "remarks", label: "Remarks", kind: "dimension", widthChars: 24, align: "left" },
        { key: "amount", label: "Amount $", kind: "currency", widthChars: 11, align: "right" },
      ],
      rows,
      grandTotalRow: [null, null, null, null, null, sumAmt],
    };
  }

  if (params.reportId === "stock_quantity") {
    const whereParts = ["p.active = 1"];
    const args: Array<string | number> = [];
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

    const [[shopRows], [balRows]] = await Promise.all([
      pool.query<SqlRow[]>("SELECT id, name_en FROM shops WHERE active = 1 ORDER BY legacy_sn DESC, id ASC"),
      pool.query<SqlRow[]>(
        `SELECT
           COALESCE(NULLIF(c.name_en, ''), NULLIF(c.name_zh, ''), CONCAT('Category ', p.legacy_c1)) AS cat_name,
           p.barcode,
           p.ubc,
           p.size_name,
           p.name_en,
           p.name_zh,
           sb.shop_id,
           sb.on_hand_qty
         FROM stock_balances sb
         INNER JOIN products p ON p.id = sb.product_id
         LEFT JOIN categories c ON c.legacy_c1 = p.legacy_c1
         WHERE ${whereParts.join(" AND ")}`,
        args,
      ),
    ]);

    const orderedShops = shopRows.map((s) => ({ id: num(s.id), name: str(s.name_en) }));
    const prodMap = new Map<
      string,
      {
        catName: string;
        productLabel: string;
        barcode: string;
        byShop: Record<number, number>;
      }
    >();

    for (const r of balRows) {
      const bc = str(r.barcode);
      const catName = str(r.cat_name);
      const ubc = str(r.ubc) || bc;
      const desc = str(r.size_name) || str(r.name_en) || str(r.name_zh) || bc;
      const entry = prodMap.get(bc) ?? {
        catName,
        productLabel: `${ubc} - ${desc}`,
        barcode: bc,
        byShop: {},
      };
      entry.byShop[num(r.shop_id)] = round2(num(r.on_hand_qty));
      prodMap.set(bc, entry);
    }

    const sortedProds = Array.from(prodMap.values()).sort(
      (a, b) =>
        a.catName.localeCompare(b.catName, "en-US", { sensitivity: "base" }) ||
        a.barcode.localeCompare(b.barcode, "en-US"),
    );

    const shopTotals: Record<number, number> = {};
    const shopHasData: Record<number, boolean> = {};
    let grandTotal = 0;

    const rows = sortedProds.map((p) => {
      let rowTotal = 0;
      const cells: Array<string | number | null> = [p.catName, p.productLabel, p.barcode];
      for (const sh of orderedShops) {
        if (p.byShop[sh.id] !== undefined) {
          const q = p.byShop[sh.id]!;
          cells.push(q);
          shopTotals[sh.id] = round2((shopTotals[sh.id] ?? 0) + q);
          shopHasData[sh.id] = true;
          rowTotal = round2(rowTotal + q);
        } else {
          cells.push(null);
        }
      }
      grandTotal = round2(grandTotal + rowTotal);
      cells.push(rowTotal);
      return cells;
    });

    const columns: LegacySheetColumn[] = [
      { key: "category1", label: "Category1", kind: "dimension", widthChars: 22, align: "left" },
      { key: "product", label: "Product", kind: "dimension", widthChars: 48, align: "left" },
      { key: "barcode", label: "Barcode", kind: "dimension", widthChars: 12, align: "left" },
      ...orderedShops.map((sh) => ({
        key: `shop_${sh.id}`,
        label: sh.name,
        kind: "integer" as const,
        widthChars: 9,
        align: "right" as const,
      })),
      { key: "total", label: "總計", kind: "total_integer", widthChars: 9, align: "right" },
    ];

    return {
      reportId: "stock_quantity",
      fileBaseName: "stock Quantity",
      titleZh: "各店存貨數量報表 (stock Quantity)",
      titleEn: "stock Quantity",
      requiresDateRange: false,
      supportsDateBasis: false,
      dateBasis: "order",
      fromDate,
      toDate,
      headerLine1: "Column:  By Shop   /  Data:  Stock Level",
      headerLine2: "Row: / List Cat1(Show Product)",
      columns,
      rows,
      grandTotalRow: [
        "總計",
        null,
        null,
        ...orderedShops.map((sh) => (shopHasData[sh.id] ? (shopTotals[sh.id] ?? 0) : null)),
        grandTotal,
      ],
    };
  }

  if (params.reportId === "stock_value") {
    const whereParts = ["p.active = 1"];
    const args: Array<string | number> = [];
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

    const [svRows] = await pool.query<SqlRow[]>(
      `SELECT
         s.name_en AS shop_name,
         p.barcode,
         p.ubc,
         p.size_name,
         p.name_en,
         p.name_zh,
         sb.on_hand_qty,
         p.sell_price,
         COALESCE(NULLIF(sb.moving_avg_cost, 0), NULLIF(p.avg_cost, 0), p.last_purchase_cost, 0) AS unit_cost
       FROM stock_balances sb
       INNER JOIN products p ON p.id = sb.product_id
       INNER JOIN shops s ON s.id = sb.shop_id
       WHERE ${whereParts.join(" AND ")}
       ORDER BY s.name_en ASC, COALESCE(NULLIF(p.ubc, ''), p.barcode) ASC, p.barcode ASC`,
      args,
    );

    let sumQty = 0;
    let sumSalesVal = 0;
    let sumCostVal = 0;

    const rows = svRows.map((r) => {
      const bc = str(r.barcode);
      const ubc = str(r.ubc) || bc;
      const desc = str(r.size_name) || str(r.name_en) || str(r.name_zh) || bc;
      const qty = round2(num(r.on_hand_qty));
      const salesVal = round2(qty * num(r.sell_price));
      const costVal = round2(qty * num(r.unit_cost));
      sumQty = round2(sumQty + qty);
      sumSalesVal = round2(sumSalesVal + salesVal);
      sumCostVal = round2(sumCostVal + costVal);
      return [
        str(r.shop_name),
        `${ubc} - ${desc}`,
        bc,
        qty !== 0 ? qty : "-",
        salesVal !== 0 ? salesVal : "-",
        costVal !== 0 ? costVal : "-",
      ] as Array<string | number | null>;
    });

    return {
      reportId: "stock_value",
      fileBaseName: "Stock Value",
      titleZh: "存貨價值報表 (Stock Value)",
      titleEn: "Stock Value",
      requiresDateRange: false,
      supportsDateBasis: false,
      dateBasis: "order",
      fromDate,
      toDate,
      headerLine1: "Column:  Detail   /  Data:  Detail",
      headerLine2: "Row:   List Shop(Show Product)",
      columns: [
        { key: "shop", label: "Shop", kind: "dimension", widthChars: 9, align: "left" },
        { key: "product", label: "Product", kind: "dimension", widthChars: 48, align: "left" },
        { key: "barcode", label: "Barcode", kind: "dimension", widthChars: 12, align: "left" },
        { key: "stock", label: "Stock", kind: "integer", widthChars: 8, align: "right" },
        { key: "salesVal", label: "Sales Value $", kind: "currency", widthChars: 14, align: "right" },
        { key: "avgCost", label: "Avg Cost", kind: "currency", widthChars: 12, align: "right" },
      ],
      rows,
      grandTotalRow: [null, null, null, sumQty, sumSalesVal, sumCostVal],
    };
  }

  if (params.reportId === "monthly_sales_by_cat") {
    const [catRows] = await pool.query<SqlRow[]>(
      `SELECT
         COALESCE(NULLIF(c.name_en, ''), NULLIF(c.name_zh, ''), CONCAT('Category ', bl.category_c1)) AS cat_name,
         DATE_FORMAT(STR_TO_DATE(${EFF_FULFILLED_SQL}, '%Y-%m-%d'), '%Y/%m') AS ym,
         COALESCE(SUM(CASE WHEN b.doc_type = 'SALES_RETURN' THEN -bl.line_total ELSE bl.line_total END), 0) AS amt
       FROM bill_lines bl
       INNER JOIN bills b ON b.id = bl.bill_id
       LEFT JOIN categories c ON c.legacy_c1 = bl.category_c1
       WHERE b.shop_id = ?
         AND ${COMPLETED_SALES_SQL}
         AND ${EFF_FULFILLED_SQL} BETWEEN ? AND ?
         AND bl.cancelled = 0
         AND bl.legacy_dk > 0
       GROUP BY cat_name, ym`,
      [shopId, fromDate, toDate],
    );

    const monthSet = new Set<string>();
    const catMap = new Map<string, Record<string, number>>();
    for (const r of catRows) {
      const cat = str(r.cat_name);
      const ym = str(r.ym);
      const amt = round2(num(r.amt));
      monthSet.add(ym);
      const bucket = catMap.get(cat) ?? {};
      bucket[ym] = round2((bucket[ym] ?? 0) + amt);
      catMap.set(cat, bucket);
    }

    const months =
      monthSet.size > 0
        ? Array.from(monthSet).sort((a, b) => a.localeCompare(b))
        : [`${fromDate.slice(0, 4)}/${fromDate.slice(5, 7)}`];
    const cats = Array.from(catMap.keys()).sort((a, b) => a.localeCompare(b, "en-US", { sensitivity: "base" }));
    const monthTotals: Record<string, number> = {};
    let grandAmt = 0;

    const rows = cats.map((cat) => {
      const bkt = catMap.get(cat) ?? {};
      let rowSum = 0;
      const cells: Array<string | number | null> = [cat];
      for (const ym of months) {
        const v = round2(bkt[ym] ?? 0);
        if (v !== 0) {
          cells.push(v);
          monthTotals[ym] = round2((monthTotals[ym] ?? 0) + v);
          rowSum = round2(rowSum + v);
        } else {
          cells.push(null);
        }
      }
      grandAmt = round2(grandAmt + rowSum);
      cells.push(rowSum);
      return cells;
    });

    const columns: LegacySheetColumn[] = [
      { key: "category1", label: "Category1", kind: "dimension", widthChars: 24, align: "left" },
      ...months.map((ym) => ({
        key: ym,
        label: ym,
        kind: "currency" as const,
        widthChars: 13,
        align: "right" as const,
      })),
      { key: "total", label: "總計", kind: "total_currency", widthChars: 14, align: "right" },
    ];

    return {
      reportId: "monthly_sales_by_cat",
      fileBaseName: "Monthly Sales by Cat",
      titleZh: "每月分類銷售額報表 (Monthly Sales by Cat)",
      titleEn: "Monthly Sales by Cat",
      requiresDateRange: true,
      supportsDateBasis: false,
      dateBasis: "fulfilled",
      fromDate,
      toDate,
      headerLine1: `Column:  ByMonth   /  Data:  $Value | Bus Dt : Enter Dates ${dateSpan}`,
      headerLine2: "Row: / List Cat1",
      columns,
      rows,
      grandTotalRow: ["總計", ...months.map((ym) => monthTotals[ym] ?? 0), grandAmt],
    };
  }

  if (params.reportId === "stock_office") {
    const whereParts = ["p.active = 1", "s.legacy_sn = 0"];
    const args: Array<string | number> = [];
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

    const [svRows] = await pool.query<SqlRow[]>(
      `SELECT
         s.name_en AS shop_name,
         COALESCE(NULLIF(c.name_en, ''), NULLIF(c.name_zh, ''), CONCAT('Category ', p.legacy_c1)) AS cat_name,
         p.barcode,
         p.ubc,
         p.size_name,
         p.name_en,
         p.name_zh,
         sb.on_hand_qty,
         p.sell_price,
         COALESCE(NULLIF(sb.moving_avg_cost, 0), NULLIF(p.avg_cost, 0), p.last_purchase_cost, 0) AS unit_cost
       FROM stock_balances sb
       INNER JOIN products p ON p.id = sb.product_id
       INNER JOIN shops s ON s.id = sb.shop_id
       LEFT JOIN categories c ON c.legacy_c1 = p.legacy_c1
       WHERE ${whereParts.join(" AND ")}
       ORDER BY s.name_en ASC, cat_name ASC, COALESCE(NULLIF(p.ubc, ''), p.barcode) ASC, p.barcode ASC`,
      args,
    );

    let sumQty = 0;
    let sumSalesVal = 0;
    let sumCostVal = 0;

    const rows = svRows.map((r) => {
      const bc = str(r.barcode);
      const ubc = str(r.ubc) || bc;
      const desc = str(r.size_name) || str(r.name_en) || str(r.name_zh) || bc;
      const qty = round2(num(r.on_hand_qty));
      const salesVal = round2(qty * num(r.sell_price));
      const costVal = round2(qty * num(r.unit_cost));
      sumQty = round2(sumQty + qty);
      sumSalesVal = round2(sumSalesVal + salesVal);
      sumCostVal = round2(sumCostVal + costVal);
      return [
        str(r.shop_name),
        str(r.cat_name),
        `${ubc} - ${desc}`,
        bc,
        qty !== 0 ? qty : "-",
        salesVal !== 0 ? salesVal : "-",
        costVal !== 0 ? costVal : "-",
      ] as Array<string | number | null>;
    });

    return {
      reportId: "stock_office",
      fileBaseName: "Stock Office",
      titleZh: "寫字樓/貨倉存貨報表 (Stock Office)",
      titleEn: "Stock (Office)",
      requiresDateRange: false,
      supportsDateBasis: false,
      dateBasis: "order",
      fromDate,
      toDate,
      headerLine1: "Column:  Detail   /  Data:  Detail",
      headerLine2: "Row:   Kwun Tong Office / List Cat1(Show Product)",
      columns: [
        { key: "shop", label: "Shop", kind: "dimension", widthChars: 12, align: "left" },
        { key: "category1", label: "Category1", kind: "dimension", widthChars: 22, align: "left" },
        { key: "product", label: "Product", kind: "dimension", widthChars: 44, align: "left" },
        { key: "barcode", label: "Barcode", kind: "dimension", widthChars: 12, align: "left" },
        { key: "stock", label: "Stock", kind: "integer", widthChars: 8, align: "right" },
        { key: "salesVal", label: "Sales Value $", kind: "currency", widthChars: 14, align: "right" },
        { key: "avgCost", label: "Avg Cost", kind: "currency", widthChars: 12, align: "right" },
      ],
      rows,
      grandTotalRow: [null, null, null, null, sumQty, sumSalesVal, sumCostVal],
    };
  }

  if (params.reportId === "sales_with_product") {
    const whereParts = [
      "b.shop_id = ?",
      COMPLETED_SALES_SQL,
      `${EFF_FULFILLED_SQL} BETWEEN ? AND ?`,
      "bl.cancelled = 0",
      "bl.legacy_dk > 0",
    ];
    const args: Array<string | number> = [shopId, fromDate, toDate];
    if (params.categoryC1 !== undefined && Number.isFinite(params.categoryC1)) {
      whereParts.push("bl.category_c1 = ?");
      args.push(params.categoryC1);
    }
    const cleanQ = params.q?.trim();
    if (cleanQ) {
      const pat = `%${cleanQ}%`;
      whereParts.push("(bl.sku LIKE ? OR p.ubc LIKE ? OR bl.name_zh LIKE ? OR bl.name_en LIKE ?)");
      args.push(pat, pat, pat, pat);
    }

    const [swpRows] = await pool.query<SqlRow[]>(
      `SELECT
         ${EFF_FULFILLED_SQL} AS eff_date,
         b.invoice_no,
         COALESCE(NULLIF(c.name_zh, ''), NULLIF(c.name_en, ''), CONCAT('Category ', bl.category_c1)) AS cat_name,
         COALESCE(NULLIF(p.name_en, ''), NULLIF(p.name_zh, ''), NULLIF(bl.name_en, ''), bl.name_zh, bl.sku) AS prod_name,
         COALESCE(SUM(CASE WHEN b.doc_type = 'SALES_RETURN' THEN -bl.quantity ELSE bl.quantity END), 0) AS qty,
         COALESCE(SUM(CASE WHEN b.doc_type = 'SALES_RETURN' THEN -bl.line_total ELSE bl.line_total END), 0) AS sales_amt,
         COALESCE(SUM(CASE WHEN b.doc_type = 'SALES_RETURN' THEN -(bl.quantity * bl.unit_price - bl.line_total) ELSE (bl.quantity * bl.unit_price - bl.line_total) END), 0) AS disc_given,
         COALESCE(SUM((CASE WHEN b.doc_type = 'SALES_RETURN' THEN -bl.quantity ELSE bl.quantity END) * COALESCE(NULLIF(sb.moving_avg_cost, 0), NULLIF(p.avg_cost, 0), 0)), 0) AS cost_amt
       FROM bill_lines bl
       INNER JOIN bills b ON b.id = bl.bill_id
       LEFT JOIN categories c ON c.legacy_c1 = bl.category_c1
       LEFT JOIN products p ON p.id = bl.product_id
       LEFT JOIN stock_balances sb ON sb.product_id = bl.product_id AND sb.shop_id = b.shop_id
       WHERE ${whereParts.join(" AND ")}
       GROUP BY eff_date, b.invoice_no, cat_name, prod_name
       ORDER BY eff_date ASC, b.invoice_no ASC, cat_name ASC, prod_name ASC`,
      args,
    );

    let sumQty = 0;
    let sumSales = 0;
    let sumDisc = 0;
    let sumCost = 0;
    let sumMargin = 0;

    const rows = swpRows.map((r) => {
      const qty = round2(num(r.qty));
      const sales = round2(num(r.sales_amt));
      const disc = round2(num(r.disc_given));
      const cost = round2(num(r.cost_amt));
      const margin = round2(sales - cost);
      sumQty = round2(sumQty + qty);
      sumSales = round2(sumSales + sales);
      sumDisc = round2(sumDisc + disc);
      sumCost = round2(sumCost + cost);
      sumMargin = round2(sumMargin + margin);
      return [
        str(r.eff_date),
        formatLegacyByBill(str(r.invoice_no)),
        str(r.cat_name),
        str(r.prod_name),
        qty,
        sales,
        disc,
        0,
        sales,
        margin,
        cost,
      ] as Array<string | number | null>;
    });

    return {
      reportId: "sales_with_product",
      fileBaseName: "Sales with Product",
      titleZh: "貨品銷售明細報表 (Sales with Product)",
      titleEn: "Sales with Product",
      requiresDateRange: true,
      supportsDateBasis: false,
      dateBasis: "fulfilled",
      fromDate,
      toDate,
      headerLine1: `欄標題:  詳細資料   /  內容:  詳細資料 | 營業日 : ${dateSpan}`,
      headerLine2: `列標題: / ${params.categoryC1 !== undefined ? `分類 ${params.categoryC1}` : "所有分類"}(顯示貨品) / 按日`,
      columns: [
        { key: "byDay", label: "ByDay", kind: "dimension_date", widthChars: 11, align: "left" },
        { key: "byBill", label: "ByBill", kind: "dimension", widthChars: 14, align: "left" },
        { key: "category1", label: "Category1", kind: "dimension", widthChars: 20, align: "left" },
        { key: "product", label: "Product", kind: "dimension", widthChars: 38, align: "left" },
        { key: "qty", label: "Quantity", kind: "integer", widthChars: 9, align: "right" },
        { key: "sales", label: "Sales $", kind: "currency", widthChars: 13, align: "right" },
        { key: "discGiven", label: "Disc Given", kind: "currency", widthChars: 11, align: "right" },
        { key: "discProrata", label: "Disc Prorata", kind: "currency", widthChars: 11, align: "right" },
        { key: "postDisc", label: "Post Disc Val", kind: "currency", widthChars: 13, align: "right" },
        { key: "margin", label: "Margin(fx) $", kind: "currency", widthChars: 13, align: "right" },
        { key: "cost", label: "Cost(fx) $", kind: "currency", widthChars: 11, align: "right" },
      ],
      rows,
      grandTotalRow: [null, null, null, null, sumQty, sumSales, sumDisc, null, sumSales, sumMargin, sumCost],
    };
  }

  if (params.reportId === "delivery_address") {
    const [daRows] = await pool.query<SqlRow[]>(
      `SELECT
         COALESCE(NULLIF(d.delivery_no, ''), CONCAT('DLY-', b.invoice_no)) AS delivery_bill,
         COALESCE(NULLIF(d.legacy_orl, ''), b.invoice_no) AS invoice_no,
         COALESCE(NULLIF(c.name_zh, ''), NULLIF(c.name_en, ''), '一般顧客') AS cust_name,
         COALESCE(NULLIF(d.recipient_phone, ''), NULLIF(c.phone, ''), '') AS phone,
         COALESCE(NULLIF(d.remarks, ''), NULLIF(b.notes, ''), '') AS remark,
         COALESCE(NULLIF(d.address_line1, ''), d.delivery_address, '') AS addr1,
         COALESCE(d.address_line2, '') AS addr2,
         COALESCE(d.address_line3, '') AS addr3
       FROM delivery_orders d
       INNER JOIN bills b ON b.id = d.bill_id
       LEFT JOIN customers c ON c.id = b.customer_id
       WHERE b.shop_id = ?
         AND b.status <> 'cancelled'
         AND COALESCE(d.delivered_date, DATE_FORMAT(d.scheduled_date, '%Y-%m-%d'), b.business_date) BETWEEN ? AND ?
       ORDER BY delivery_bill ASC, invoice_no ASC`,
      [shopId, fromDate, toDate],
    );

    const rows = daRows.map((r) => [
      str(r.delivery_bill),
      str(r.invoice_no),
      str(r.cust_name),
      str(r.phone) || null,
      str(r.remark) || null,
      str(r.addr1) || null,
      str(r.addr2) || null,
      str(r.addr3) || null,
    ]);

    return {
      reportId: "delivery_address",
      fileBaseName: "Delivery Address",
      titleZh: "送貨地址列表 (Delivery Address)",
      titleEn: "Delivery Address",
      requiresDateRange: true,
      supportsDateBasis: false,
      dateBasis: "order",
      fromDate,
      toDate,
      headerLine1: `Column:  List Detail   /  Data:  Bill Count | Bus Dt : ${dateSpan}`,
      headerLine2: "Row: / By Customer / By Bill",
      columns: [
        { key: "deliveryBill", label: "Delivery Bill", kind: "dimension", widthChars: 15, align: "left" },
        { key: "invoice", label: "Invoice", kind: "dimension", widthChars: 16, align: "left" },
        { key: "customer", label: "Customer", kind: "dimension", widthChars: 22, align: "left" },
        { key: "phone", label: "Phone", kind: "dimension", widthChars: 14, align: "left" },
        { key: "remark", label: "Remark", kind: "dimension", widthChars: 24, align: "left" },
        { key: "addr1", label: "Address1", kind: "dimension", widthChars: 34, align: "left" },
        { key: "addr2", label: "Address2", kind: "dimension", widthChars: 22, align: "left" },
        { key: "addr3", label: "Address3", kind: "dimension", widthChars: 22, align: "left" },
      ],
      rows,
      grandTotalRow: ["總計", `${rows.length} 筆`, null, null, null, null, null, null],
    };
  }

  if (
    params.reportId === "txn_qty" ||
    params.reportId === "txn_amt" ||
    params.reportId === "txn_qty_by_shop" ||
    params.reportId === "txn_amt_by_shop"
  ) {
    const byShop = params.reportId === "txn_qty_by_shop" || params.reportId === "txn_amt_by_shop";
    const isAmt = params.reportId === "txn_amt" || params.reportId === "txn_amt_by_shop";

    const DOC_TYPE_LABELS: Readonly<Record<string, string>> = {
      RETAIL_SALE: "零售",
      SALES_INVOICE: "發票",
      SALES_RETURN: "退貨",
      PETTY_PAYOUT: "支出",
      GOODS_RECEIPT: "入貨",
      PURCHASE_RETURN: "退廠",
      TRANSFER_OUT: "調出",
      TRANSFER_IN: "調入",
      STOCK_ADJUST: "調整",
      STOCKTAKE: "盤點",
      DELIVERY_NOTE: "送貨",
    };

    const shopWhere = byShop ? "" : "AND b.shop_id = ?";
    const args: Array<string | number> = byShop ? [fromDate, toDate] : [shopId, fromDate, toDate];
    const [txRows] = await pool.query<SqlRow[]>(
      `SELECT
         s.name_en AS shop_name,
         DATE_FORMAT(STR_TO_DATE(COALESCE(b.fulfilled_business_date, b.business_date), '%Y-%m-%d'), '%Y/%m') AS ym,
         COALESCE(NULLIF(c.name_en, ''), NULLIF(c.name_zh, ''), CONCAT('Category ', bl.category_c1)) AS cat_name,
         b.doc_type,
         COALESCE(SUM(${isAmt ? "bl.line_total * b.legacy_sd" : "bl.quantity * b.legacy_sd"}), 0) AS val
       FROM bill_lines bl
       INNER JOIN bills b ON b.id = bl.bill_id
       INNER JOIN shops s ON s.id = b.shop_id
       LEFT JOIN categories c ON c.legacy_c1 = bl.category_c1
       WHERE b.status NOT IN ('cancelled', 'held')
         AND bl.cancelled = 0
         ${shopWhere}
         AND COALESCE(b.fulfilled_business_date, b.business_date) BETWEEN ? AND ?
       GROUP BY s.name_en, ym, cat_name, b.doc_type`,
      args,
    );

    const activeTypes = new Set<string>();
    const rowMap = new Map<
      string,
      { shopName: string; ym: string; catName: string; byType: Record<string, number> }
    >();

    for (const r of txRows) {
      const shopName = str(r.shop_name);
      const ym = str(r.ym);
      const catName = str(r.cat_name);
      const docType = str(r.doc_type);
      const val = round2(num(r.val));
      if (val === 0) continue;
      activeTypes.add(docType);
      const key = byShop ? `${shopName}|${ym}|${catName}` : `${ym}|${catName}`;
      const bkt = rowMap.get(key) ?? { shopName, ym, catName, byType: {} };
      bkt.byType[docType] = round2((bkt.byType[docType] ?? 0) + val);
      rowMap.set(key, bkt);
    }

    const typeCols = Array.from(activeTypes).sort((a, b) =>
      (DOC_TYPE_LABELS[a] ?? a).localeCompare(DOC_TYPE_LABELS[b] ?? b, "zh-Hant"),
    );
    const sortedBuckets = Array.from(rowMap.values()).sort(
      (a, b) =>
        (byShop ? a.shopName.localeCompare(b.shopName) : 0) ||
        a.ym.localeCompare(b.ym) ||
        a.catName.localeCompare(b.catName, "en-US", { sensitivity: "base" }),
    );

    const colTotals: Record<string, number> = {};
    let grandTotal = 0;

    const rows = sortedBuckets.map((bkt) => {
      let rowSum = 0;
      const cells: Array<string | number | null> = byShop
        ? [bkt.shopName, bkt.ym, bkt.catName]
        : [bkt.ym, bkt.catName];
      for (const dt of typeCols) {
        const v = round2(bkt.byType[dt] ?? 0);
        if (v !== 0) {
          cells.push(v);
          colTotals[dt] = round2((colTotals[dt] ?? 0) + v);
          rowSum = round2(rowSum + v);
        } else {
          cells.push(null);
        }
      }
      grandTotal = round2(grandTotal + rowSum);
      cells.push(rowSum);
      return cells;
    });

    const dimCols: LegacySheetColumn[] = byShop
      ? [
          { key: "shop", label: "Shop", kind: "dimension", widthChars: 11, align: "left" },
          { key: "byMonth", label: "ByMonth", kind: "dimension", widthChars: 10, align: "left" },
          { key: "category1", label: "Category1", kind: "dimension", widthChars: 24, align: "left" },
        ]
      : [
          { key: "byMonth", label: "ByMonth", kind: "dimension", widthChars: 10, align: "left" },
          { key: "category1", label: "Category1", kind: "dimension", widthChars: 24, align: "left" },
        ];

    const titleMap: Record<typeof params.reportId, { file: string; zh: string; en: string }> = {
      txn_qty: { file: "Transaction Qty", zh: "交易數量樞紐報表 (Transaction Qty)", en: "Transaction (Qty)" },
      txn_amt: { file: "Transaction Amt", zh: "交易金額樞紐報表 (Transaction Amt)", en: "Transaction (Amt)" },
      txn_qty_by_shop: {
        file: "Transaction Qty by shop",
        zh: "各店交易數量報表 (Qty by shop)",
        en: "Transaction (Qty by shop)",
      },
      txn_amt_by_shop: {
        file: "Transaction Amt by shop",
        zh: "各店交易金額報表 (Amt by shop)",
        en: "Transaction (Amt by shop)",
      },
    };
    const meta = titleMap[params.reportId];

    return {
      reportId: params.reportId,
      fileBaseName: meta.file,
      titleZh: meta.zh,
      titleEn: meta.en,
      requiresDateRange: true,
      supportsDateBasis: false,
      dateBasis: "fulfilled",
      fromDate,
      toDate,
      headerLine1: `Column:  By Transaction   /  Data:  ${isAmt ? "$Value" : "Quantity"} | Bus Dt : ${dateSpan}`,
      headerLine2: `Row: ${byShop ? "List Shop / " : ""}/ List Cat1 / ByMonth`,
      columns: [
        ...dimCols,
        ...typeCols.map((dt) => ({
          key: dt,
          label: DOC_TYPE_LABELS[dt] ?? dt,
          kind: (isAmt ? "currency" : "integer") as LegacyColKind,
          widthChars: isAmt ? 13 : 9,
          align: "right" as const,
        })),
        {
          key: "total",
          label: "總計",
          kind: isAmt ? "total_currency" : "total_integer",
          widthChars: isAmt ? 14 : 10,
          align: "right",
        },
      ],
      rows,
      grandTotalRow: [
        "總計",
        ...(byShop ? [null, null] : [null]),
        ...typeCols.map((dt) => colTotals[dt] ?? null),
        grandTotal,
      ],
    };
  }

  if (params.reportId === "delivery_detail_report" || params.reportId === "harp_delivery") {
    const isHarpOnly = params.reportId === "harp_delivery";
    const whereParts = [
      "b.shop_id = ?",
      "b.status <> 'cancelled'",
      "bl.cancelled = 0",
      "COALESCE(d.delivered_date, DATE_FORMAT(d.scheduled_date, '%Y-%m-%d'), b.business_date) BETWEEN ? AND ?",
    ];
    const args: Array<string | number> = [shopId, fromDate, toDate];
    if (isHarpOnly) {
      whereParts.push("bl.category_c1 = 3");
    }
    const cleanQ = params.q?.trim();
    if (cleanQ) {
      const pat = `%${cleanQ}%`;
      whereParts.push("(d.delivery_no LIKE ? OR b.invoice_no LIKE ? OR c.name_zh LIKE ? OR c.name_en LIKE ? OR bl.name_zh LIKE ? OR bl.name_en LIKE ?)");
      args.push(pat, pat, pat, pat, pat, pat);
    }

    const [ddRows] = await pool.query<SqlRow[]>(
      `SELECT
         s.name_en AS shop_name,
         COALESCE(NULLIF(d.delivery_no, ''), CONCAT('DLY-', b.invoice_no)) AS delivery_no,
         COALESCE(NULLIF(c.name_zh, ''), NULLIF(c.name_en, ''), '一般顧客') AS cust_name,
         COALESCE(NULLIF(d.recipient_phone, ''), NULLIF(c.phone, ''), '') AS phone,
         COALESCE(NULLIF(d.address_line1, ''), d.delivery_address, '') AS addr,
         b.business_date AS by_day,
         COALESCE(d.delivered_date, DATE_FORMAT(d.scheduled_date, '%Y-%m-%d'), '') AS dly_date,
         COALESCE(NULLIF(d.legacy_orl, ''), b.invoice_no) AS by_bill,
         COALESCE(NULLIF(p.name_en, ''), NULLIF(p.name_zh, ''), NULLIF(bl.name_en, ''), bl.name_zh, bl.sku) AS prod_name,
         COALESCE(p.color_name, '') AS color_name,
         COALESCE(NULLIF(d.remarks, ''), NULLIF(b.notes, ''), '') AS remark,
         COALESCE(st.display_name, '') AS staff_name,
         COALESCE(SUM(bl.quantity), 0) AS qty
       FROM delivery_orders d
       INNER JOIN bills b ON b.id = d.bill_id
       INNER JOIN bill_lines bl ON bl.bill_id = b.id
       INNER JOIN shops s ON s.id = b.shop_id
       LEFT JOIN customers c ON c.id = b.customer_id
       LEFT JOIN products p ON p.id = bl.product_id
       LEFT JOIN staff st ON st.id = b.staff_id
       WHERE ${whereParts.join(" AND ")}
       GROUP BY s.name_en, delivery_no, cust_name, phone, addr, by_day, dly_date, by_bill, prod_name, color_name, remark, staff_name
       ORDER BY by_day ASC, delivery_no ASC, prod_name ASC`,
      args,
    );

    let sumQty = 0;
    const rows = ddRows.map((r) => {
      const qty = round2(num(r.qty));
      sumQty = round2(sumQty + qty);
      return [
        str(r.shop_name),
        str(r.delivery_no),
        str(r.cust_name),
        str(r.phone) || null,
        str(r.addr) || null,
        str(r.by_day),
        str(r.dly_date) || null,
        str(r.by_bill),
        str(r.prod_name),
        str(r.color_name) || null,
        str(r.remark) || null,
        str(r.staff_name) || null,
        qty,
      ] as Array<string | number | null>;
    });

    return {
      reportId: params.reportId,
      fileBaseName: isHarpOnly ? "Harp Delivery" : "Delivery Report",
      titleZh: isHarpOnly ? "豎琴送貨明細報表 (Harp Delivery)" : "送貨貨品明細報表 (Delivery Report)",
      titleEn: isHarpOnly ? "Harp Delivery" : "Delivery Report",
      requiresDateRange: true,
      supportsDateBasis: false,
      dateBasis: "order",
      fromDate,
      toDate,
      headerLine1: `Column:  List Detail   /  Data:  Detail | Bus Dt : ${dateSpan}`,
      headerLine2: isHarpOnly ? "Row: / Harp (C1=3) / ByMonth" : "Row: / ByMonth",
      columns: [
        { key: "shop", label: "分店", kind: "dimension", widthChars: 9, align: "left" },
        { key: "dlyNo", label: "送貨單號", kind: "dimension", widthChars: 14, align: "left" },
        { key: "customer", label: "客戶", kind: "dimension", widthChars: 18, align: "left" },
        { key: "phone", label: "電話號碼", kind: "dimension", widthChars: 13, align: "left" },
        { key: "addr", label: "送貨地址", kind: "dimension", widthChars: 28, align: "left" },
        { key: "byDay", label: "按日", kind: "dimension_date", widthChars: 11, align: "left" },
        { key: "dlyDate", label: "送貨日期", kind: "dimension_date", widthChars: 11, align: "left" },
        { key: "byBill", label: "按單", kind: "dimension", widthChars: 15, align: "left" },
        { key: "product", label: "貨品", kind: "dimension", widthChars: 28, align: "left" },
        { key: "color", label: "顏色", kind: "dimension", widthChars: 10, align: "left" },
        { key: "remark", label: "備註", kind: "dimension", widthChars: 20, align: "left" },
        { key: "staff", label: "職員", kind: "dimension", widthChars: 10, align: "left" },
        { key: "qty", label: "總數", kind: "integer", widthChars: 8, align: "right" },
      ],
      rows,
      grandTotalRow: ["總計", null, null, null, null, null, null, null, null, null, null, null, sumQty],
    };
  }

  if (params.reportId === "bill_check") {
    const whereParts = [
      "b.shop_id = ?",
      COMPLETED_SALES_SQL,
      `${EFF_FULFILLED_SQL} BETWEEN ? AND ?`,
      "bl.cancelled = 0",
      "bl.legacy_dk > 0",
    ];
    const args: Array<string | number> = [shopId, fromDate, toDate];
    const cleanQ = params.q?.trim();
    if (cleanQ) {
      const pat = `%${cleanQ}%`;
      whereParts.push("(bl.sku LIKE ? OR p.ubc LIKE ? OR p.barcode LIKE ? OR bl.name_zh LIKE ? OR bl.name_en LIKE ?)");
      args.push(pat, pat, pat, pat, pat);
    }

    const [bcRows] = await pool.query<SqlRow[]>(
      `SELECT
         ${EFF_FULFILLED_SQL} AS eff_date,
         b.invoice_no,
         COALESCE(NULLIF(p.ubc, ''), bl.sku) AS ubc,
         COALESCE(NULLIF(p.name_en, ''), NULLIF(p.name_zh, ''), NULLIF(bl.name_en, ''), bl.name_zh, bl.sku) AS prod_name,
         COALESCE(SUM(CASE WHEN b.doc_type = 'SALES_RETURN' THEN -bl.quantity ELSE bl.quantity END), 0) AS qty,
         COALESCE(SUM(CASE WHEN b.doc_type = 'SALES_RETURN' THEN -bl.line_total ELSE bl.line_total END), 0) AS sales_amt
       FROM bill_lines bl
       INNER JOIN bills b ON b.id = bl.bill_id
       LEFT JOIN products p ON p.id = bl.product_id
       WHERE ${whereParts.join(" AND ")}
       GROUP BY eff_date, b.invoice_no, ubc, prod_name
       ORDER BY eff_date ASC, b.invoice_no ASC, ubc ASC`,
      args,
    );

    let sumQty = 0;
    let sumSales = 0;
    const rows = bcRows.map((r) => {
      const qty = round2(num(r.qty));
      const sales = round2(num(r.sales_amt));
      sumQty = round2(sumQty + qty);
      sumSales = round2(sumSales + sales);
      return [
        str(r.eff_date),
        formatLegacyByBill(str(r.invoice_no)),
        str(r.ubc),
        str(r.prod_name),
        qty,
        sales,
      ] as Array<string | number | null>;
    });

    return {
      reportId: "bill_check",
      fileBaseName: "Bill Check",
      titleZh: "貨品單據核對報表 (Bill Check)",
      titleEn: "Bill Check",
      requiresDateRange: true,
      supportsDateBasis: false,
      dateBasis: "fulfilled",
      fromDate,
      toDate,
      headerLine1: `欄標題:  詳細資料   /  內容:  詳細資料 | 營業日 : ${dateSpan}${cleanQ ? ` | 貨碼/關鍵字: ${cleanQ}` : ""}`,
      headerLine2: "列標題: / 按單(顯示貨品) / 按日",
      columns: [
        { key: "byDay", label: "按日", kind: "dimension_date", widthChars: 11, align: "left" },
        { key: "byBill", label: "按單", kind: "dimension", widthChars: 14, align: "left" },
        { key: "ubc", label: "貨碼", kind: "dimension", widthChars: 16, align: "left" },
        { key: "product", label: "貨品", kind: "dimension", widthChars: 42, align: "left" },
        { key: "qty", label: "數量", kind: "integer", widthChars: 8, align: "right" },
        { key: "sales", label: "營業額 $", kind: "currency", widthChars: 13, align: "right" },
      ],
      rows,
      grandTotalRow: ["總計", null, null, null, sumQty, sumSales],
    };
  }

  if (params.reportId === "payment_by_bill") {
    const billDateFilter =
      dateBasis === "paid"
        ? "DATE_FORMAT(bp.paid_at, '%Y-%m-%d') BETWEEN ? AND ?"
        : "COALESCE(b.fulfilled_business_date, b.business_date) BETWEEN ? AND ?";

    const [pmtRows] = await pool.query<SqlRow[]>(
      `SELECT
         DATE_FORMAT(bp.paid_at, '%Y-%m-%d') AS pay_day,
         b.invoice_no,
         bp.tender_code,
         COALESCE(SUM(CASE WHEN b.doc_type = 'SALES_RETURN' THEN -bp.amount ELSE bp.amount END), 0) AS amt
       FROM bill_payments bp
       INNER JOIN bills b ON b.id = bp.bill_id
       WHERE b.shop_id = ?
         AND ${COMPLETED_SALES_SQL}
         AND bp.voided = 0
         AND ${billDateFilter}
       GROUP BY pay_day, b.invoice_no, bp.tender_code
       ORDER BY pay_day ASC, b.invoice_no ASC`,
      [shopId, fromDate, toDate],
    );

    const activeCodes = new Set<string>();
    const rowMap = new Map<string, { byDay: string; byBill: string; tenders: Record<string, number> }>();
    for (const r of pmtRows) {
      const byDay = str(r.pay_day);
      const byBill = formatLegacyByBill(str(r.invoice_no));
      const code = str(r.tender_code);
      const amt = round2(num(r.amt));
      if (amt !== 0) activeCodes.add(code);
      const key = `${byDay}|${byBill}`;
      const bkt = rowMap.get(key) ?? { byDay, byBill, tenders: {} };
      bkt.tenders[code] = round2((bkt.tenders[code] ?? 0) + amt);
      rowMap.set(key, bkt);
    }

    const tenderCols =
      activeCodes.size > 0
        ? sortTenderCodes(activeCodes, ZH_TENDER_LABELS)
        : ["BANK_XFER", "VISA", "OCTOPUS", "CASH"];
    const sortedBuckets = Array.from(rowMap.values()).sort(
      (a, b) => a.byDay.localeCompare(b.byDay) || a.byBill.localeCompare(b.byBill),
    );

    const colTotals: Record<string, number> = {};
    let grandTotal = 0;

    const rows = sortedBuckets.map((bkt) => {
      let rowSum = 0;
      const cells: Array<string | number | null> = [bkt.byDay, bkt.byBill];
      for (const code of tenderCols) {
        const val = round2(bkt.tenders[code] ?? 0);
        if (val !== 0) {
          cells.push(val);
          colTotals[code] = round2((colTotals[code] ?? 0) + val);
          rowSum = round2(rowSum + val);
        } else {
          cells.push(null);
        }
      }
      grandTotal = round2(grandTotal + rowSum);
      cells.push(rowSum);
      return cells;
    });

    const columns: LegacySheetColumn[] = [
      { key: "byDay", label: "按日", kind: "dimension_date", widthChars: 11, align: "left" },
      { key: "byBill", label: "按單", kind: "dimension", widthChars: 14, align: "left" },
      ...tenderCols.map((code) => ({
        key: code,
        label: ZH_TENDER_LABELS[code] ?? code,
        kind: "currency" as const,
        widthChars: Math.max(9, (ZH_TENDER_LABELS[code] ?? code).length + 3),
        align: "right" as const,
      })),
      { key: "total", label: "總計", kind: "total_currency", widthChars: 13, align: "right" },
    ];

    return {
      reportId: "payment_by_bill",
      fileBaseName: "Payment by bill",
      titleZh: "按單收款報表 (Payment by bill)",
      titleEn: "Payment by bill",
      requiresDateRange: true,
      supportsDateBasis: true,
      dateBasis,
      fromDate,
      toDate,
      headerLine1: `欄標題:  付款方法   /  內容:  金額 | 營業日 : ${dateSpan}`,
      headerLine2: "列標題: / 按單 / 按日",
      columns,
      rows,
      grandTotalRow: [
        "總計",
        null,
        ...tenderCols.map((code) => (colTotals[code] ? colTotals[code] : null)),
        grandTotal,
      ],
    };
  }

  // yearly_sales
  const [yrRows] = await pool.query<SqlRow[]>(
    `SELECT
       LEFT(b.business_date, 4) AS by_year,
       COALESCE(NULLIF(c.name_en, ''), NULLIF(c.name_zh, ''), CONCAT('Category ', bl.category_c1)) AS cat_name,
       COALESCE(SUM(CASE WHEN b.doc_type = 'SALES_RETURN' THEN -bl.quantity ELSE bl.quantity END), 0) AS qty,
       COALESCE(SUM(CASE WHEN b.doc_type = 'SALES_RETURN' THEN -bl.line_total ELSE bl.line_total END), 0) AS sales_amt,
       COALESCE(SUM(CASE WHEN b.doc_type = 'SALES_RETURN' THEN -(bl.quantity * bl.unit_price - bl.line_total) ELSE (bl.quantity * bl.unit_price - bl.line_total) END), 0) AS disc_given,
       COALESCE(SUM((CASE WHEN b.doc_type = 'SALES_RETURN' THEN -bl.quantity ELSE bl.quantity END) * COALESCE(NULLIF(sb.moving_avg_cost, 0), NULLIF(p.avg_cost, 0), 0)), 0) AS cost_amt
     FROM bill_lines bl
     INNER JOIN bills b ON b.id = bl.bill_id
     LEFT JOIN categories c ON c.legacy_c1 = bl.category_c1
     LEFT JOIN products p ON p.id = bl.product_id
     LEFT JOIN stock_balances sb ON sb.product_id = bl.product_id AND sb.shop_id = b.shop_id
     WHERE b.shop_id = ?
       AND ${COMPLETED_SALES_SQL}
       AND ${EFF_FULFILLED_SQL} BETWEEN ? AND ?
       AND bl.cancelled = 0
       AND bl.legacy_dk > 0
     GROUP BY by_year, cat_name
     ORDER BY by_year ASC, cat_name ASC`,
    [shopId, fromDate, toDate],
  );

  let sumQty = 0;
  let sumSales = 0;
  let sumDisc = 0;
  let sumCost = 0;
  let sumMargin = 0;

  const rows = yrRows.map((r) => {
    const qty = round2(num(r.qty));
    const sales = round2(num(r.sales_amt));
    const disc = round2(num(r.disc_given));
    const cost = round2(num(r.cost_amt));
    const margin = round2(sales - cost);
    sumQty = round2(sumQty + qty);
    sumSales = round2(sumSales + sales);
    sumDisc = round2(sumDisc + disc);
    sumCost = round2(sumCost + cost);
    sumMargin = round2(sumMargin + margin);
    return [str(r.by_year), str(r.cat_name), qty, sales, disc, 0, sales, margin, cost] as Array<
      string | number | null
    >;
  });

  return {
    reportId: "yearly_sales",
    fileBaseName: "Yearly Sales",
    titleZh: "按年分類銷售毛利報表 (Yearly Sales)",
    titleEn: "Yearly Sales",
    requiresDateRange: true,
    supportsDateBasis: false,
    dateBasis: "fulfilled",
    fromDate,
    toDate,
    headerLine1: `Column:  List Detail   /  Data:  Detail | Bus Dt ${dateSpan}`,
    headerLine2: "Row: / List Cat1 / ByYear",
    columns: [
      { key: "byYear", label: "ByYear", kind: "dimension", widthChars: 8, align: "left" },
      { key: "category1", label: "Category1", kind: "dimension", widthChars: 24, align: "left" },
      { key: "qty", label: "Quantity", kind: "integer", widthChars: 10, align: "right" },
      { key: "sales", label: "Sales $", kind: "currency", widthChars: 13, align: "right" },
      { key: "discGiven", label: "Disc Given", kind: "currency", widthChars: 11, align: "right" },
      { key: "discProrata", label: "Disc Prorata", kind: "currency", widthChars: 11, align: "right" },
      { key: "postDisc", label: "Post Disc Val", kind: "currency", widthChars: 13, align: "right" },
      { key: "margin", label: "Margin(fx) $", kind: "currency", widthChars: 13, align: "right" },
      { key: "cost", label: "Cost(fx) $", kind: "currency", widthChars: 11, align: "right" },
    ],
    rows,
    grandTotalRow: [null, null, sumQty, sumSales, sumDisc, null, sumSales, sumMargin, sumCost],
  };
}

// ---------------------------------------------------------------------------
// 6 Post-Day-End Closing Reports (POS330G* A4 Portrait)
// ---------------------------------------------------------------------------

export interface SimpleDayEndTenderLine {
  code: string;
  label: string;
  txCount: number;
  amountHkd: number | null;
  isDlyBal?: boolean;
}

export interface DayEndScopeReport {
  scope: "m1s" | "whole_shop";
  scopeLabel: string;
  simpleSummary: {
    dateFormattedEn: string;
    totalSalesIncomeHkd: number;
    newDepositsHkd: number;
    subTotalHkd: number;
    priorDepositsAppliedHkd: number;
    otherExpensesHkd: number;
    unpaidCompletedHkd: number;
    netTotalHkd: number;
    totalItemQty: number;
    tenders: SimpleDayEndTenderLine[];
  };
  fullDayEnd: {
    title: string;
    dateSlash: string;
    hourlyBands: Array<{
      rows: Array<{ hourLabel: string; billCount: number; amountHkd: number }>;
      subBillCount: number;
      subAmountHkd: number;
    }>;
    totalSalesBillCount: number;
    totalSalesIncomeHkd: number;
    cashDrawer: {
      openingFloatHkd: number;
      cashIncomeHkd: number;
      drawerCashHkd: number;
      activeTenders: Array<{ label: string; txCount: number; amountHkd: number }>;
      totalCollectedHkd: number;
      totalDrawerCountHkd: number;
      varianceHkd: number;
      nonCashHkd: number;
      bankInCashHkd: number;
      nextFloatHkd: number;
      firstCountHkd: number;
      secondCountHkd: number;
    };
    businessAccount: {
      grossSalesHkd: number;
      itemDiscountCount: number;
      itemDiscountHkd: number;
      netSalesAfterItemDiscHkd: number;
      billDiscountCount: number;
      billDiscountHkd: number;
      totalSalesIncomeHkd: number;
      newDepositsHkd: number;
      priorDepositsAppliedHkd: number;
      overpayForfeitHkd: number;
      otherIncomeCount: number;
      otherIncomeHkd: number;
      otherExpenseCount: number;
      otherExpenseHkd: number;
      totalIncomeHkd: number;
    };
    orderStats: {
      newOrdersTotal: { count: number; amountHkd: number };
      newOrdersCompleted: { count: number; amountHkd: number };
      newOrdersPending: { count: number; amountHkd: number };
      newOrdersDepositPaidHkd: number;
      newOrdersBalanceHkd: number;
      oldOrdersTotal: { count: number; amountHkd: number };
      oldOrdersCompleted: { count: number; amountHkd: number };
      oldOrdersPending: { count: number; amountHkd: number };
      oldOrdersDepositPaidHkd: number;
      oldOrdersBalanceHkd: number;
      totalBalance: { count: number; amountHkd: number };
    };
    otherInfo: {
      billDiscountTotal: { count: number; amountHkd: number };
      cancelledBills: { count: number; amountHkd: number };
      cancelledLines: { count: number; amountHkd: number };
    };
    expenseDetails: Array<{ typeLabel: string; itemName: string; count: number; signedAmountHkd: number }>;
    txStats: Array<{ label: string; count: number; amountHkd: number }>;
  };
  itemSalesByPickup: {
    dateSlash: string;
    categories: Array<{
      categoryTitle: string;
      items: Array<{ sku: string; productName: string; quantity: number; amountHkd: number; sharePct: number }>;
      subQty: number;
      subAmountHkd: number;
      subSharePct: number;
    }>;
    totalQty: number;
    salesAmountHkd: number;
    billDiscountCount: number;
    billDiscountHkd: number;
    memberDiscountCount: number;
    memberDiscountHkd: number;
    totalSalesIncomeHkd: number;
  };
}

export interface LegacyDayEndBundle {
  businessDate: string;
  shopNameEn: string;
  shopLabel: string;
  printedAtStamp: string;
  staffName: string;
  staffCode: string;
  m1s: DayEndScopeReport;
  wholeShop: DayEndScopeReport;
}

const SIMPLE_DAY_END_TENDER_SLOTS: ReadonlyArray<{ code: string; label: string; isDlyBal?: boolean }> = [
  { code: "CASH", label: "現金" },
  { code: "OCTOPUS", label: "八達通" },
  { code: "VISA", label: "Visa" },
  { code: "MASTERCARD", label: "MasterCard" },
  { code: "ALIPAY", label: "支付寶" },
  { code: "WECHAT_PAY", label: "WeChat Pay" },
  { code: "UNIONPAY", label: "銀聯" },
  { code: "BANK_XFER", label: "Bank Transfer" },
  { code: "AMEX", label: "AE" },
  { code: "CHEQUE", label: "Cheque" },
  { code: "DLY_BAL", label: "送貨尾數", isDlyBal: true },
  { code: "JCB", label: "JCB" },
  { code: "EPS", label: "eps" },
  { code: "POINTS", label: "積分" },
];

const EFF_PMT_DATE_SQL =
  "(CASE WHEN bp.client_idempotency_key IS NOT NULL THEN bp.business_date ELSE DATE_FORMAT(bp.paid_at, '%Y-%m-%d') END)";

async function buildScopeReport(params: {
  businessDate: string;
  shopId: number;
  terminalId?: number;
  scope: "m1s" | "whole_shop";
}): Promise<DayEndScopeReport> {
  const { pool } = requireSharedDb();
  const { businessDate, shopId, terminalId, scope } = params;
  const termFilter = scope === "m1s" && terminalId !== undefined ? " AND b.terminal_id = ?" : "";
  const baseArgs: Array<string | number> =
    scope === "m1s" && terminalId !== undefined ? [shopId, terminalId] : [shopId];

  const [
    [fulfilledBills],
    [hourlyRows],
    [itemRows],
    [payoutRows],
    [todayPmtRows],
    [priorPmtRows],
    [newOrderRows],
    [oldOrderRows],
    [cancelledBillRows],
    [cancelledLineRows],
    [dlyAdjRows],
    [dlyDocRows],
    resolvedFloat,
    bankInCashHkd,
    [batchRows],
  ] = await Promise.all([
    // 1. Fulfilled sales bills on businessDate
    pool.query<SqlRow[]>(
      `SELECT
         b.id,
         b.doc_type,
         b.is_deposit_order,
         b.gross_amount,
         b.discount_amount,
         b.net_amount,
         b.paid_amount,
         b.balance_due
       FROM bills b
       WHERE b.shop_id = ?${termFilter}
         AND ${COMPLETED_SALES_SQL}
         AND ${EFF_FULFILLED_SQL} = ?`,
      [...baseArgs, businessDate],
    ),
    // 2. Hourly breakdown of fulfilled sales
    pool.query<SqlRow[]>(
      `SELECT
         HOUR(b.issued_at) AS hr,
         COUNT(*) AS bill_count,
         COALESCE(SUM(CASE WHEN b.doc_type = 'SALES_RETURN' THEN -b.net_amount ELSE b.net_amount END), 0) AS net_amt
       FROM bills b
       WHERE b.shop_id = ?${termFilter}
         AND ${COMPLETED_SALES_SQL}
         AND ${EFF_FULFILLED_SQL} = ?
       GROUP BY HOUR(b.issued_at)
       ORDER BY hr ASC`,
      [...baseArgs, businessDate],
    ),
    // 3. Item sales by pickup/fulfillment date
    pool.query<SqlRow[]>(
      `SELECT
         bl.sku,
         MAX(COALESCE(NULLIF(bl.name_zh, ''), bl.name_en, bl.sku)) AS prod_name,
         bl.category_c1,
         MAX(COALESCE(NULLIF(c.name_en, ''), NULLIF(c.name_zh, ''), CONCAT('C1=', bl.category_c1))) AS cat_name,
         MAX(COALESCE(c.sort_order, bl.category_c1)) AS cat_sort,
         COALESCE(SUM(CASE WHEN b.doc_type = 'SALES_RETURN' THEN -bl.quantity ELSE bl.quantity END), 0) AS qty,
         COALESCE(SUM(CASE WHEN b.doc_type = 'SALES_RETURN' THEN -(bl.quantity * bl.unit_price) ELSE (bl.quantity * bl.unit_price) END), 0) AS gross_amt,
         COALESCE(SUM(CASE WHEN b.doc_type = 'SALES_RETURN' THEN -bl.line_total ELSE bl.line_total END), 0) AS net_amt,
         SUM(CASE WHEN bl.line_discount_amount > 0 THEN 1 ELSE 0 END) AS disc_lines
       FROM bill_lines bl
       INNER JOIN bills b ON b.id = bl.bill_id
       LEFT JOIN categories c ON c.legacy_c1 = bl.category_c1
       WHERE b.shop_id = ?${termFilter}
         AND ${COMPLETED_SALES_SQL}
         AND ${EFF_FULFILLED_SQL} = ?
         AND bl.cancelled = 0
         AND bl.legacy_dk > 0
       GROUP BY bl.category_c1, bl.sku
       ORDER BY cat_sort ASC, bl.category_c1 ASC, bl.sku ASC`,
      [...baseArgs, businessDate],
    ),
    // 4. Petty cash payouts on businessDate
    pool.query<SqlRow[]>(
      `SELECT
         COALESCE(NULLIF(bl.name_en, ''), NULLIF(bl.name_zh, ''), 'Petty Cash') AS item_name,
         COUNT(*) AS cnt,
         COALESCE(SUM(b.net_amount), 0) AS amt
       FROM bills b
       LEFT JOIN bill_lines bl ON bl.bill_id = b.id AND bl.line_no = 1
       WHERE b.shop_id = ?${termFilter}
         AND b.doc_type = 'PETTY_PAYOUT'
         AND b.status NOT IN ('cancelled', 'held')
         AND b.business_date = ?
       GROUP BY item_name`,
      [...baseArgs, businessDate],
    ),
    // 5. Payments collected today (effective payment business date = businessDate) on sales/deposit bills
    pool.query<SqlRow[]>(
      `SELECT
         bp.tender_code,
         COUNT(*) AS tx_cnt,
         COALESCE(SUM(CASE WHEN b.doc_type = 'SALES_RETURN' THEN -bp.amount ELSE bp.amount END), 0) AS amt,
         COALESCE(SUM(CASE WHEN b.is_deposit_order = 1 AND (${EFF_FULFILLED_SQL} IS NULL OR ${EFF_FULFILLED_SQL} <> ?) THEN (CASE WHEN b.doc_type = 'SALES_RETURN' THEN -bp.amount ELSE bp.amount END) ELSE 0 END), 0) AS dep_amt
       FROM bill_payments bp
       INNER JOIN bills b ON b.id = bp.bill_id
       WHERE b.shop_id = ?${termFilter}
         AND ${COMPLETED_SALES_SQL}
         AND bp.voided = 0
         AND ${EFF_PMT_DATE_SQL} = ?
       GROUP BY bp.tender_code`,
      [businessDate, ...baseArgs, businessDate],
    ),
    // 6. Prior deposits applied to orders fulfilled today
    pool.query<SqlRow[]>(
      `SELECT
         COALESCE(SUM(CASE WHEN b.doc_type = 'SALES_RETURN' THEN -bp.amount ELSE bp.amount END), 0) AS prior_amt
       FROM bill_payments bp
       INNER JOIN bills b ON b.id = bp.bill_id
       WHERE b.shop_id = ?${termFilter}
         AND ${COMPLETED_SALES_SQL}
         AND ${EFF_FULFILLED_SQL} = ?
         AND bp.voided = 0
         AND ${EFF_PMT_DATE_SQL} < ?`,
      [...baseArgs, businessDate, businessDate],
    ),
    // 7. New deposit orders created on businessDate
    pool.query<SqlRow[]>(
      `SELECT
         COUNT(*) AS total_cnt,
         COALESCE(SUM(b.net_amount), 0) AS total_amt,
         SUM(CASE WHEN b.fulfilled_business_date = ? THEN 1 ELSE 0 END) AS comp_cnt,
         COALESCE(SUM(CASE WHEN b.fulfilled_business_date = ? THEN b.net_amount ELSE 0 END), 0) AS comp_amt,
         COALESCE(SUM(CASE WHEN b.fulfilled_business_date IS NULL OR b.fulfilled_business_date <> ? THEN COALESCE(pmt.paid_to_date, 0) ELSE 0 END), 0) AS pending_dep_paid
       FROM bills b
       LEFT JOIN (
         SELECT bp.bill_id, SUM(bp.amount) AS paid_to_date
         FROM bill_payments bp
         WHERE bp.voided = 0 AND ${EFF_PMT_DATE_SQL} <= ?
         GROUP BY bp.bill_id
       ) pmt ON pmt.bill_id = b.id
       WHERE b.shop_id = ?${termFilter}
         AND ${COMPLETED_SALES_SQL}
         AND b.is_deposit_order = 1
         AND b.business_date = ?`,
      [businessDate, businessDate, businessDate, businessDate, ...baseArgs, businessDate],
    ),
    // 8. Old deposit orders (placed before businessDate, still open or completed today)
    pool.query<SqlRow[]>(
      `SELECT
         COUNT(*) AS total_cnt,
         COALESCE(SUM(b.net_amount), 0) AS total_amt,
         SUM(CASE WHEN b.fulfilled_business_date = ? THEN 1 ELSE 0 END) AS comp_cnt,
         COALESCE(SUM(CASE WHEN b.fulfilled_business_date = ? THEN b.net_amount ELSE 0 END), 0) AS comp_amt,
         COALESCE(SUM(CASE WHEN b.fulfilled_business_date IS NULL OR b.fulfilled_business_date <> ? THEN COALESCE(pmt.paid_to_date, 0) ELSE 0 END), 0) AS pending_dep_paid
       FROM bills b
       LEFT JOIN (
         SELECT bp.bill_id, SUM(bp.amount) AS paid_to_date
         FROM bill_payments bp
         WHERE bp.voided = 0 AND ${EFF_PMT_DATE_SQL} <= ?
         GROUP BY bp.bill_id
       ) pmt ON pmt.bill_id = b.id
       WHERE b.shop_id = ?${termFilter}
         AND ${COMPLETED_SALES_SQL}
         AND b.is_deposit_order = 1
         AND b.business_date < ?
         AND (b.fulfilled_business_date IS NULL OR b.fulfilled_business_date >= ?)`,
      [businessDate, businessDate, businessDate, businessDate, ...baseArgs, businessDate, businessDate],
    ),
    // 9. Cancelled bills on businessDate
    pool.query<SqlRow[]>(
      `SELECT COUNT(*) AS cnt, COALESCE(SUM(b.net_amount), 0) AS amt
       FROM bills b
       WHERE b.shop_id = ?${termFilter}
         AND b.business_date = ?
         AND b.status = 'cancelled'
         AND b.doc_type IN ('RETAIL_SALE', 'SALES_INVOICE', 'SALES_RETURN')`,
      [...baseArgs, businessDate],
    ),
    // 10. Cancelled lines on businessDate
    pool.query<SqlRow[]>(
      `SELECT COUNT(*) AS cnt, COALESCE(SUM(bl.line_total), 0) AS amt
       FROM bill_lines bl
       INNER JOIN bills b ON b.id = bl.bill_id
       WHERE b.shop_id = ?${termFilter}
         AND b.business_date = ?
         AND b.doc_type IN ('RETAIL_SALE', 'SALES_INVOICE', 'SALES_RETURN')
         AND (b.status = 'cancelled' OR bl.cancelled = 1)`,
      [...baseArgs, businessDate],
    ),
    // 11. Deposit/delivery adjustments count on businessDate (送貨尾數 / 送貨調整)
    pool.query<SqlRow[]>(
      `SELECT COUNT(*) AS cnt
       FROM bills b
       WHERE b.shop_id = ?${termFilter}
         AND ${COMPLETED_SALES_SQL}
         AND b.is_deposit_order = 1
         AND b.business_date = ?
         AND (b.fulfilled_business_date IS NULL OR b.fulfilled_business_date <> ?)`,
      [...baseArgs, businessDate, businessDate],
    ),
    // 12. Delivery notes (送貨單 XC=23 or delivery_orders created today)
    pool.query<SqlRow[]>(
      `SELECT COUNT(*) AS cnt
       FROM delivery_orders d
       INNER JOIN bills b ON b.id = d.bill_id
       WHERE b.shop_id = ?${termFilter}
         AND b.status <> 'cancelled'
         AND COALESCE(d.delivered_date, DATE_FORMAT(d.scheduled_date, '%Y-%m-%d'), b.business_date) = ?`,
      [...baseArgs, businessDate],
    ),
    // 13. Opening float (carried forward from prior day closing drawer cash if not explicitly set today)
    resolveOpeningFloatForDate(shopId, businessDate),
    // 13b. Day-end bank-in cash (入銀行 Cash)
    resolveBankInCashForDate(shopId, businessDate),
    // 14. Day-end batch (for counted variance if closed)
    pool.query<SqlRow[]>(
      `SELECT id, collected_payments_total, closed
       FROM day_end_batches b
       WHERE b.shop_id = ?${termFilter} AND b.business_date = ?
       ORDER BY b.batch_no DESC LIMIT 1`,
      [...baseArgs, businessDate],
    ),
  ]);

  const openingFloatHkd = round2(resolvedFloat.amountHkd);

  const totalSalesBillCount = fulfilledBills.length;
  let grossSalesHkd = 0;
  let totalSalesIncomeHkd = 0;
  let unpaidCompletedHkd = 0;
  for (const b of fulfilledBills) {
    const sign = str(b.doc_type) === "SALES_RETURN" ? -1 : 1;
    grossSalesHkd = round2(grossSalesHkd + num(b.gross_amount) * sign);
    totalSalesIncomeHkd = round2(totalSalesIncomeHkd + num(b.net_amount) * sign);
    if (sign > 0 && num(b.balance_due) > 0) {
      unpaidCompletedHkd = round2(unpaidCompletedHkd + num(b.balance_due));
    }
  }

  let totalItemQty = 0;
  let itemGrossSum = 0;
  let itemNetSum = 0;
  let itemDiscountCount = 0;
  for (const it of itemRows) {
    totalItemQty = round2(totalItemQty + num(it.qty));
    itemGrossSum = round2(itemGrossSum + num(it.gross_amt));
    itemNetSum = round2(itemNetSum + num(it.net_amt));
    itemDiscountCount += num(it.disc_lines);
  }
  const itemDiscountHkd = round2(Math.max(0, itemGrossSum - itemNetSum));
  const billDiscountHkd = round2(Math.max(0, itemNetSum - totalSalesIncomeHkd));
  const billDiscountCount = billDiscountHkd > 0 ? 1 : 0;

  let otherExpensesHkd = 0;
  let otherExpenseCount = 0;
  const expenseDetails = payoutRows.map((p) => {
    const cnt = num(p.cnt);
    const amt = round2(num(p.amt));
    otherExpenseCount += cnt;
    otherExpensesHkd = round2(otherExpensesHkd + amt);
    return {
      typeLabel: "支出",
      itemName: str(p.item_name),
      count: cnt,
      signedAmountHkd: round2(-amt),
    };
  });

  let newDepositsHkd = 0;
  const pmtByCode = new Map<string, { txCount: number; amountHkd: number }>();
  for (const p of todayPmtRows) {
    const code = str(p.tender_code);
    const cnt = num(p.tx_cnt);
    const amt = round2(num(p.amt));
    newDepositsHkd = round2(newDepositsHkd + num(p.dep_amt));
    pmtByCode.set(code, { txCount: cnt, amountHkd: amt });
  }

  const priorDepositsAppliedHkd = round2(num(priorPmtRows[0]?.prior_amt));
  const subTotalHkd = round2(totalSalesIncomeHkd + newDepositsHkd);
  const netTotalHkd = round2(subTotalHkd - priorDepositsAppliedHkd - otherExpensesHkd - unpaidCompletedHkd);

  const dlyAdjCount = num(dlyAdjRows[0]?.cnt);
  const dlyDocCount = num(dlyDocRows[0]?.cnt);

  // Build tender lines (CASH net of petty cash payout)
  const simpleTenders: SimpleDayEndTenderLine[] = SIMPLE_DAY_END_TENDER_SLOTS.map((slot) => {
    if (slot.isDlyBal) {
      return {
        code: slot.code,
        label: slot.label,
        txCount: dlyAdjCount,
        amountHkd: null,
        isDlyBal: true,
      };
    }
    const raw = pmtByCode.get(slot.code);
    if (slot.code === "CASH") {
      const cashAmt = round2((raw?.amountHkd ?? 0) - otherExpensesHkd);
      const txCount = raw?.txCount ?? 0;
      return {
        code: slot.code,
        label: slot.label,
        txCount,
        amountHkd: txCount > 0 || cashAmt !== 0 ? cashAmt : null,
      };
    }
    return {
      code: slot.code,
      label: slot.label,
      txCount: raw?.txCount ?? 0,
      amountHkd: raw && (raw.txCount > 0 || raw.amountHkd !== 0) ? raw.amountHkd : null,
    };
  });

  // Hourly bands
  const hrMap = new Map<number, { billCount: number; amountHkd: number }>();
  for (const r of hourlyRows) {
    hrMap.set(num(r.hr), { billCount: num(r.bill_count), amountHkd: round2(num(r.net_amt)) });
  }
  const hasEarlyHours = Array.from(hrMap.keys()).some((h) => h < 6);
  const bandHourGroups = hasEarlyHours
    ? [[0, 1, 2, 3, 4, 5], [6, 7, 8, 9, 10], [11, 12, 13, 14], [15, 16, 17], [18, 19, 20, 21, 22, 23]]
    : [[6, 7, 8, 9, 10], [11, 12, 13, 14], [15, 16, 17], [18, 19, 20, 21, 22, 23]];

  const hourlyBands = bandHourGroups.map((hrs) => {
    const rows = hrs.map((h) => {
      const entry = hrMap.get(h);
      return {
        hourLabel: `${String(h).padStart(2, "0")}:00`,
        billCount: entry?.billCount ?? 0,
        amountHkd: entry?.amountHkd ?? 0,
      };
    });
    return {
      rows,
      subBillCount: rows.reduce((s, r) => s + r.billCount, 0),
      subAmountHkd: round2(rows.reduce((s, r) => s + r.amountHkd, 0)),
    };
  });

  const cashIncomeHkd = round2((pmtByCode.get("CASH")?.amountHkd ?? 0) - otherExpensesHkd);
  const drawerCashHkd = round2(openingFloatHkd + cashIncomeHkd);
  const activeTenders = simpleTenders
    .filter((t) => !t.isDlyBal && (t.txCount > 0 || (t.amountHkd !== null && t.amountHkd !== 0)))
    .map((t) => ({ label: t.label, txCount: t.txCount, amountHkd: t.amountHkd ?? 0 }));
  const totalCollectedHkd = round2(activeTenders.reduce((s, t) => s + t.amountHkd, 0));
  const totalDrawerCountHkd = round2(openingFloatHkd + totalCollectedHkd);
  const nonCashHkd = round2(totalCollectedHkd - cashIncomeHkd);
  let varianceHkd = 0;
  let cashVarianceHkd = 0;
  const batch = batchRows[0];
  if (batch?.closed) {
    const [tcRows] = await pool.query<SqlRow[]>(
      `SELECT
         COALESCE(SUM(variance_amount), 0) AS var_sum,
         COALESCE(SUM(CASE WHEN tender_code = 'CASH' THEN variance_amount ELSE 0 END), 0) AS cash_var_sum
       FROM day_end_tender_counts
       WHERE batch_id = ?`,
      [num(batch.id)],
    );
    varianceHkd = round2(num(tcRows[0]?.var_sum));
    cashVarianceHkd = round2(num(tcRows[0]?.cash_var_sum));
  }
  const countedTotalDrawer = round2(totalDrawerCountHkd + varianceHkd);
  const nextFloatHkd = round2(drawerCashHkd + cashVarianceHkd - bankInCashHkd);

  // Order stats
  const no = newOrderRows[0];
  const newTotalCnt = num(no?.total_cnt);
  const newTotalAmt = round2(num(no?.total_amt));
  const newCompCnt = num(no?.comp_cnt);
  const newCompAmt = round2(num(no?.comp_amt));
  const newPendCnt = newTotalCnt - newCompCnt;
  const newPendAmt = round2(newTotalAmt - newCompAmt);
  const newDepPaid = round2(num(no?.pending_dep_paid));
  const newBalAmt = round2(newPendAmt - newDepPaid);

  const oo = oldOrderRows[0];
  const oldTotalCnt = num(oo?.total_cnt);
  const oldTotalAmt = round2(num(oo?.total_amt));
  const oldCompCnt = num(oo?.comp_cnt);
  const oldCompAmt = round2(num(oo?.comp_amt));
  const oldPendCnt = oldTotalCnt - oldCompCnt;
  const oldPendAmt = round2(oldTotalAmt - oldCompAmt);
  const oldDepPaid = round2(num(oo?.pending_dep_paid));
  const oldBalAmt = round2(oldPendAmt - oldDepPaid);

  // Item sales by pickup grouped by category
  const catOrder: string[] = [];
  const catBucketMap = new Map<
    string,
    {
      items: Array<{ sku: string; productName: string; quantity: number; amountHkd: number; sharePct: number }>;
      subQty: number;
      subAmountHkd: number;
    }
  >();

  for (const r of itemRows) {
    const catTitle = str(r.cat_name);
    if (!catBucketMap.has(catTitle)) {
      catOrder.push(catTitle);
      catBucketMap.set(catTitle, { items: [], subQty: 0, subAmountHkd: 0 });
    }
    const bkt = catBucketMap.get(catTitle)!;
    const qty = round2(num(r.qty));
    const amt = round2(num(r.net_amt));
    bkt.subQty = round2(bkt.subQty + qty);
    bkt.subAmountHkd = round2(bkt.subAmountHkd + amt);
    bkt.items.push({
      sku: str(r.sku),
      productName: str(r.prod_name),
      quantity: qty,
      amountHkd: amt,
      sharePct: itemNetSum !== 0 ? round2((amt / itemNetSum) * 100) : 0,
    });
  }

  const categories = catOrder.map((title) => {
    const bkt = catBucketMap.get(title)!;
    return {
      categoryTitle: title,
      items: bkt.items,
      subQty: bkt.subQty,
      subAmountHkd: bkt.subAmountHkd,
      subSharePct: itemNetSum !== 0 ? round2((bkt.subAmountHkd / itemNetSum) * 100) : 0,
    };
  });

  return {
    scope,
    scopeLabel: scope === "m1s" ? "(M1S)" : "(全舖)",
    simpleSummary: {
      dateFormattedEn: fmtEnglishDate(businessDate),
      totalSalesIncomeHkd,
      newDepositsHkd,
      subTotalHkd,
      priorDepositsAppliedHkd,
      otherExpensesHkd,
      unpaidCompletedHkd,
      netTotalHkd,
      totalItemQty,
      tenders: simpleTenders,
    },
    fullDayEnd: {
      title: scope === "m1s" ? "清機日結(M1S)" : "時計",
      dateSlash: fmtSlashDate(businessDate),
      hourlyBands,
      totalSalesBillCount,
      totalSalesIncomeHkd,
      cashDrawer: {
        openingFloatHkd,
        cashIncomeHkd,
        drawerCashHkd,
        activeTenders,
        totalCollectedHkd,
        totalDrawerCountHkd,
        varianceHkd,
        nonCashHkd,
        bankInCashHkd,
        nextFloatHkd,
        firstCountHkd: countedTotalDrawer,
        secondCountHkd: countedTotalDrawer,
      },
      businessAccount: {
        grossSalesHkd: itemGrossSum || grossSalesHkd,
        itemDiscountCount,
        itemDiscountHkd,
        netSalesAfterItemDiscHkd: round2((itemGrossSum || grossSalesHkd) - itemDiscountHkd),
        billDiscountCount,
        billDiscountHkd,
        totalSalesIncomeHkd,
        newDepositsHkd,
        priorDepositsAppliedHkd,
        overpayForfeitHkd: 0,
        otherIncomeCount: 0,
        otherIncomeHkd: 0,
        otherExpenseCount,
        otherExpenseHkd: otherExpensesHkd,
        totalIncomeHkd: netTotalHkd,
      },
      orderStats: {
        newOrdersTotal: { count: newTotalCnt, amountHkd: newTotalAmt },
        newOrdersCompleted: { count: newCompCnt, amountHkd: newCompAmt },
        newOrdersPending: { count: newPendCnt, amountHkd: newPendAmt },
        newOrdersDepositPaidHkd: newDepPaid,
        newOrdersBalanceHkd: newBalAmt,
        oldOrdersTotal: { count: oldTotalCnt, amountHkd: oldTotalAmt },
        oldOrdersCompleted: { count: oldCompCnt, amountHkd: oldCompAmt },
        oldOrdersPending: { count: oldPendCnt, amountHkd: oldPendAmt },
        oldOrdersDepositPaidHkd: oldDepPaid,
        oldOrdersBalanceHkd: oldBalAmt,
        totalBalance: {
          count: newPendCnt + oldPendCnt,
          amountHkd: round2(newBalAmt + oldBalAmt),
        },
      },
      otherInfo: {
        billDiscountTotal: { count: billDiscountCount, amountHkd: billDiscountHkd },
        cancelledBills: {
          count: num(cancelledBillRows[0]?.cnt),
          amountHkd: round2(num(cancelledBillRows[0]?.amt)),
        },
        cancelledLines: {
          count: num(cancelledLineRows[0]?.cnt),
          amountHkd: round2(num(cancelledLineRows[0]?.amt)),
        },
      },
      expenseDetails,
      txStats: [
        { label: "支出", count: otherExpenseCount, amountHkd: otherExpensesHkd },
        { label: "送貨調整", count: dlyAdjCount, amountHkd: 0 },
        { label: "送貨單", count: dlyDocCount, amountHkd: 0 },
        { label: "零售", count: totalSalesBillCount, amountHkd: totalSalesIncomeHkd },
      ],
    },
    itemSalesByPickup: {
      dateSlash: fmtSlashDate(businessDate),
      categories,
      totalQty: totalItemQty,
      salesAmountHkd: itemNetSum,
      billDiscountCount,
      billDiscountHkd,
      memberDiscountCount: 0,
      memberDiscountHkd: 0,
      totalSalesIncomeHkd,
    },
  };
}

export async function getLegacyDayEndBundle(params: {
  businessDate?: string;
  shopId?: number;
  terminalId?: number;
  staffName?: string;
  staffCode?: string;
}): Promise<LegacyDayEndBundle> {
  const ctx = await resolveActiveStoreContext();
  const shopId = params.shopId ?? ctx.shopId;
  const terminalId = params.terminalId ?? ctx.terminalId;
  const businessDate = params.businessDate ?? formatHktBusinessDate();
  const { shopNameEn, shopLabel } = await resolveShopInfo(shopId);

  const [m1s, wholeShop] = await Promise.all([
    buildScopeReport({ businessDate, shopId, terminalId, scope: "m1s" }),
    buildScopeReport({ businessDate, shopId, scope: "whole_shop" }),
  ]);

  const now = new Date();
  const hktParts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Hong_Kong",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).formatToParts(now);
  const part = (type: string) => hktParts.find((p) => p.type === type)?.value ?? "";
  const printedAtStamp = `${part("year")}/${part("month")}/${part("day")} ${part("hour")}:${part("minute")}:${part("second")}`;

  return {
    businessDate,
    shopNameEn,
    shopLabel,
    printedAtStamp,
    staffName: params.staffName ?? "ManKit",
    staffCode: params.staffCode ?? "5001",
    m1s,
    wholeShop,
  };
}
