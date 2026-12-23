import { and, eq, sql } from "drizzle-orm";
import type { BillDocType } from "@hkharp/contracts";
import { shops, terminals } from "./schema/org-auth";
import { billSequences } from "./schema/sales-ar";
import type { HarpDb } from "./client";

/**
 * Legacy eRun ByBill document prefixes:
 *   R + 2-digit XC for retail / return
 *   T + 2-digit XC for invoice / office / payout / stock / CRM
 * Combined format (11 chars, matching legacy UI & receipts):
 *   <R|T><XC:2><legacy_sn:2><legacy_mn:1><seq:5+>
 * Example: RETAIL_SALE (xc=99, shop=1, terminal=1, seq=30027) -> R9901130027
 */
export const LEGACY_DOC_PREFIX: Record<BillDocType, string> = {
  RETAIL_SALE: "R99",
  SALES_RETURN: "R09",
  SALES_INVOICE: "T23",
  PETTY_PAYOUT: "T12",
  GOODS_RECEIPT: "T01",
  PURCHASE_RETURN: "T04",
  STOCK_TRANSFER_OUT: "T13",
  STOCK_TRANSFER_IN: "T14",
  WRITE_OFF: "T10",
  STOCK_ADJUSTMENT: "T15",
  STOCKTAKE: "T93",
  CRM_POINT_TXN: "T54",
};

export function formatLegacyDocumentNumber(params: {
  docType: BillDocType;
  fallbackPrefix?: string;
  legacySn: number;
  legacyMn: number;
  seq: number;
  businessDate?: string;
}): string {
  const docPrefix = LEGACY_DOC_PREFIX[params.docType] ?? params.fallbackPrefix ?? "R99";
  const sn = String(params.legacySn).padStart(2, "0");
  // Keep single-digit terminal format identical to legacy (e.g. R9901130027), while disambiguating 2+ digit Mn
  const mn = params.legacyMn >= 10 ? `M${String(params.legacyMn).padStart(2, "0")}` : String(params.legacyMn);
  const seqStr = String(params.seq).padStart(5, "0");
  return `${docPrefix}${sn}${mn}${seqStr}`;
}

type TxOrDb = Pick<HarpDb, "execute" | "select" | "update">;

export async function allocateNextDocumentNumberInTx(
  tx: TxOrDb,
  params: { shopId: number; terminalId: number; docType: BillDocType; prefix: string; businessDate?: string },
): Promise<string> {
  await tx.execute(
    sql`INSERT IGNORE INTO bill_sequences (shop_id, terminal_id, doc_type, next_seq) VALUES (${params.shopId}, ${params.terminalId}, ${params.docType}, 1)`,
  );
  const existing = await tx
    .select()
    .from(billSequences)
    .where(
      and(
        eq(billSequences.shopId, params.shopId),
        eq(billSequences.terminalId, params.terminalId),
        eq(billSequences.docType, params.docType),
      ),
    )
    .for("update");

  const seq = existing[0]?.nextSeq ?? 1;
  if (existing[0]) {
    await tx
      .update(billSequences)
      .set({ nextSeq: sql`${billSequences.nextSeq} + 1`, updatedAt: new Date() })
      .where(eq(billSequences.id, existing[0].id));
  }

  const [shopRow] = await tx
    .select({ legacySn: shops.legacySn })
    .from(shops)
    .where(eq(shops.id, params.shopId))
    .limit(1);
  const [terminalRow] = await tx
    .select({ legacyMn: terminals.legacyMn })
    .from(terminals)
    .where(eq(terminals.id, params.terminalId))
    .limit(1);

  return formatLegacyDocumentNumber({
    docType: params.docType,
    fallbackPrefix: params.prefix,
    legacySn: shopRow?.legacySn ?? params.shopId,
    legacyMn: terminalRow?.legacyMn ?? params.terminalId,
    seq,
    businessDate: params.businessDate,
  });
}

/**
 * Allocates the next monotonic legacy-format invoice/receipt number (e.g. R992612230110030027)
 * using atomic INSERT IGNORE + MySQL row-level locking (SELECT ... FOR UPDATE inside db.transaction).
 */
export async function allocateNextDocumentNumber(
  db: HarpDb,
  params: { shopId: number; terminalId: number; docType: BillDocType; prefix: string; businessDate?: string },
): Promise<string> {
  return db.transaction((tx) => allocateNextDocumentNumberInTx(tx, params));
}
