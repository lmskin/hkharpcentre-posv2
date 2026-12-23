import { execFile } from "node:child_process";
import crypto from "node:crypto";
import net from "node:net";
import { promisify } from "node:util";
import { test, expect, type APIRequestContext } from "@playwright/test";
import { BridgeEventSchema } from "@hkharp/contracts";
import type { Connection } from "mysql2/promise";
import {
  captureDbSnapshot,
  openE2eMysqlConnection,
  restoreDbSnapshot,
  temporarilyUnsealTodayForE2e,
  type DbSnapshot,
} from "./helpers/cleanup";
import { loadRootDotEnv } from "./helpers/env";

const execFileAsync = promisify(execFile);
const BRIDGE_URL = "http://127.0.0.1:17889";
const BRIDGE_TOKEN = "e2e-bridge-token";

async function loginApi(request: APIRequestContext, payload: { pin?: string; staffCode?: string; password?: string }) {
  const res = await request.post("/api/auth/login", { data: payload });
  return res;
}

function readSingleWebSocketFrame(urlStr: string): Promise<string> {
  const url = new URL(urlStr);
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: url.hostname, port: Number(url.port) }, () => {
      const key = crypto.randomBytes(16).toString("base64");
      socket.write(
        [
          `GET ${url.pathname} HTTP/1.1`,
          `Host: ${url.host}`,
          "Upgrade: websocket",
          "Connection: Upgrade",
          `Sec-WebSocket-Key: ${key}`,
          "Sec-WebSocket-Version: 13",
          "\r\n",
        ].join("\r\n"),
      );
    });
    const chunks: Buffer[] = [];
    socket.on("data", (d) => chunks.push(d));
    socket.on("end", () => {
      const buf = Buffer.concat(chunks);
      const headerEnd = buf.indexOf("\r\n\r\n");
      if (headerEnd < 0) return reject(new Error("Missing HTTP upgrade header"));
      const frame = buf.subarray(headerEnd + 4);
      const lenByte = frame[1]! & 0x7f;
      const offset = lenByte === 126 ? 4 : 2;
      const payloadLen = lenByte === 126 ? frame.readUInt16BE(2) : lenByte;
      resolve(frame.subarray(offset, offset + payloadLen).toString("utf8"));
    });
    socket.on("error", reject);
  });
}

test.describe("Modules 1-12: Full-Stack API, Hardware Bridge & Legacy V47 Parity", () => {
  let conn: Connection;
  let snapshot: DbSnapshot;

  test.beforeAll(async () => {
    conn = await openE2eMysqlConnection();
    snapshot = await captureDbSnapshot(conn);
    await temporarilyUnsealTodayForE2e(conn, snapshot);
    await fetch(`${BRIDGE_URL}/test/reset`, { method: "POST" });
  });

  test.afterAll(async () => {
    if (conn && snapshot) {
      await restoreDbSnapshot(conn, snapshot);
      await conn.end();
    }
    await fetch(`${BRIDGE_URL}/test/reset`, { method: "POST" }).catch(() => {});
  });

  test("Module 1 & 2: Legacy V47 XC/PM parity & Central store/catalog scoping", async ({ request }) => {
    const healthRes = await request.get("/api/health");
    expect(healthRes.status()).toBe(200);
    const health = (await healthRes.json()) as {
      ok: boolean;
      mysql: { connected: boolean; tableCount: number; productCount: number };
    };
    expect(health.ok).toBe(true);
    expect(health.mysql.connected).toBe(true);
    expect(health.mysql.tableCount).toBe(42);
    expect(health.mysql.productCount).toBe(1984);

    // Compare MySQL bills.doc_type counts directly against SQL Server DataGXHarpS1V47 when sqlcmd is available
    let sqlcmdStdout: string | null = null;
    try {
      const { stdout } = await execFileAsync("sqlcmd", [
        "-S",
        process.env.LEGACY_MSSQL_SERVER ?? "tcp:localhost,2343",
        "-d",
        process.env.LEGACY_GX_DATABASE ?? "DataGXHarpS1V47",
        "-E",
        "-C",
        "-h",
        "-1",
        "-W",
        "-s",
        "|",
        "-Q",
        `SET NOCOUNT ON;
         SELECT XC, COUNT(*) FROM (
           SELECT RL, XC FROM dbo.HistHeader
           UNION ALL
           SELECT O.RL, O.XC FROM dbo.OfficeXHeader O WHERE NOT EXISTS (SELECT 1 FROM dbo.HistHeader H WHERE H.RL = O.RL)
         ) T GROUP BY XC ORDER BY XC;`,
      ]);
      sqlcmdStdout = stdout;
    } catch {
      sqlcmdStdout = null;
    }
    if (sqlcmdStdout !== null) {
      const mssqlByXc = new Map<number, number>();
      for (const line of sqlcmdStdout.split(/\r?\n/)) {
        const parts = line.trim().split("|");
        if (parts.length === 2) mssqlByXc.set(Number(parts[0]), Number(parts[1]));
      }

      const [mysqlDocRows] = await conn.query(
        "SELECT doc_type, COUNT(*) AS cnt FROM bills WHERE source_table IN ('HistHeader', 'OfficeXHeader') GROUP BY doc_type",
      );
      const mysqlByDoc = new Map<string, number>();
      for (const r of mysqlDocRows as Array<{ doc_type: string; cnt: number }>) {
        mysqlByDoc.set(r.doc_type, Number(r.cnt));
      }

      expect(mysqlByDoc.get("RETAIL_SALE")).toBe(mssqlByXc.get(99));
      expect(mysqlByDoc.get("SALES_INVOICE")).toBe((mssqlByXc.get(22) ?? 0) + (mssqlByXc.get(23) ?? 0));
      expect(mysqlByDoc.get("GOODS_RECEIPT")).toBe(mssqlByXc.get(1));
      expect(mysqlByDoc.get("PURCHASE_RETURN")).toBe(mssqlByXc.get(4));
      expect(mysqlByDoc.get("SALES_RETURN")).toBe(mssqlByXc.get(9));
      expect(mysqlByDoc.get("WRITE_OFF")).toBe(mssqlByXc.get(10));
      expect(mysqlByDoc.get("PETTY_PAYOUT")).toBe(mssqlByXc.get(12));
      expect(mysqlByDoc.get("STOCK_ADJUSTMENT")).toBe(mssqlByXc.get(15));
      expect(mysqlByDoc.get("CRM_POINT_TXN")).toBe(mssqlByXc.get(54));
      expect(mysqlByDoc.get("STOCKTAKE")).toBe(mssqlByXc.get(93));
    }

    const [pmCheck] = await conn.query(
      "SELECT COUNT(*) AS dlybal FROM bill_payments bp JOIN pay_methods pm ON pm.id = bp.pay_method_id WHERE pm.legacy_pm = 8",
    );
    expect(Number((pmCheck as Array<{ dlybal: number }>)[0]?.dlybal ?? -1)).toBe(0);

    // Staff login resolves Central shop_id=2 (SN=1) and sees all 1,983 master SKUs + Central stock
    const loginRes = await loginApi(request, { pin: "000000" });
    expect(loginRes.status()).toBe(200);
    const loginBody = (await loginRes.json()) as { user: { shopId: number; legacyId: string } };
    expect(loginBody.user.shopId).toBe(2);

    const stockView = await request.get("/api/catalog?view=stock&pageSize=10");
    expect(stockView.status()).toBe(200);
    const stockJson = (await stockView.json()) as { total: number; items: unknown[] };
    expect(stockJson.total).toBe(1984);
  });

  test("Module 6: Hardware Bridge WS/HTTP contract, 100022 recovery, & /api/octopus/settle", async ({ request }) => {
    const hRes = await fetch(`${BRIDGE_URL}/health`);
    expect(hRes.status).toBe(200);
    const hJson = await hRes.json();
    expect(BridgeEventSchema.parse(hJson).type).toBe("BRIDGE_STATUS");

    const wsText = await readSingleWebSocketFrame("ws://127.0.0.1:17889/ws");
    const wsEvent = BridgeEventSchema.parse(JSON.parse(wsText));
    expect(wsEvent.type).toBe("BRIDGE_STATUS");

    // Unauthorized rejection
    const unauthRes = await fetch(`${BRIDGE_URL}/octopus/deduct`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ requestId: "e2e-u1", billRef: "E2E-1", amountCents: 100 }),
    });
    expect(unauthRes.status).toBe(401);

    // 10-cent divisibility & HK$3000 max value checks
    const badCentRes = await fetch(`${BRIDGE_URL}/octopus/deduct`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Bridge-Token": BRIDGE_TOKEN },
      body: JSON.stringify({ requestId: "e2e-c1", billRef: "E2E-1", amountCents: 105 }),
    });
    expect(badCentRes.status).toBe(400);
    expect((await badCentRes.json()).errorCode).toBe(100099);

    const overMaxRes = await fetch(`${BRIDGE_URL}/octopus/deduct`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Bridge-Token": BRIDGE_TOKEN },
      body: JSON.stringify({ requestId: "e2e-m1", billRef: "E2E-1", amountCents: 300100 }),
    });
    expect(overMaxRes.status).toBe(400);
    expect((await overMaxRes.json()).errorCode).toBe(100098);

    // 100022 incomplete tap -> wrong card blocked -> same card recovered
    const lockRes = await fetch(`${BRIDGE_URL}/octopus/simulate`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Bridge-Token": BRIDGE_TOKEN },
      body: JSON.stringify({
        requestId: "e2e-l1",
        billRef: "E2E-OCTO-100022",
        amountCents: 11300,
        cardId: "99887766",
        simulateOutcome: "INCOMPLETE_100022",
      }),
    });
    expect(lockRes.status).toBe(409);

    const mismatchRes = await fetch(`${BRIDGE_URL}/octopus/simulate`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Bridge-Token": BRIDGE_TOKEN },
      body: JSON.stringify({
        requestId: "e2e-l2",
        billRef: "E2E-OCTO-100022",
        amountCents: 11300,
        cardId: "11112222",
        simulateOutcome: "APPROVE",
      }),
    });
    expect(mismatchRes.status).toBe(409);

    const recoverRes = await fetch(`${BRIDGE_URL}/octopus/deduct`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Bridge-Token": BRIDGE_TOKEN },
      body: JSON.stringify({
        requestId: "e2e-l3",
        billRef: "E2E-OCTO-100022",
        amountCents: 11300,
        expectedRetryCardId: "99887766",
      }),
    });
    expect(recoverRes.status).toBe(200);
    const recBody = (await recoverRes.json()) as { type: string; recoveredFrom100022: boolean };
    expect(recBody.type).toBe("OCTOPUS_APPROVED");
    expect(recBody.recoveredFrom100022).toBe(true);

    // Settle XFile through web API
    await loginApi(request, { pin: "000000" });
    const settleRes = await request.post("/api/octopus/settle", {
      data: { xfileName: "E2E-XFILE.DAT", runOsdxcExchange: false },
    });
    expect(settleRes.status()).toBe(201);
    const settleJson = (await settleRes.json()) as { xfileName: string; txnCount: number; totalCents: number };
    expect(settleJson.xfileName).toBe("E2E-XFILE.DAT");
    expect(settleJson.txnCount).toBe(1);
    expect(settleJson.totalCents).toBe(11300);
  });

  test("Module 3: Passwordless dev default L5 session, Auth audit, RBAC L1 vs L5, Supervisor managerPin override, & password/PIN update", async ({
    request,
    playwright,
    baseURL,
  }) => {
    // Login disabled by default for dev site: unauthenticated browser/API starts with L5 default session
    const anonCtx = await playwright.request.newContext({ baseURL: baseURL ?? "http://127.0.0.1:3100" });
    try {
      const meRes = await anonCtx.get("/api/auth/me");
      expect(meRes.status()).toBe(200);
      const meJson = (await meRes.json()) as { authenticated: boolean; user: { roleLevel: number; legacyId: string } | null };
      expect(meJson.authenticated).toBe(true);
      expect(meJson.user?.roleLevel).toBeGreaterThanOrEqual(5);
    } finally {
      await anonCtx.dispose();
    }

    const badLogin = await loginApi(request, { staffCode: "101", password: "wrong-password" });
    expect(badLogin.status()).toBe(401);
    expect((await badLogin.json()).code).toBe("003");

    // Sign in as L1 cashier (101)
    const l1Res = await loginApi(request, { pin: "111111" });
    expect(l1Res.status()).toBe(200);

    // L1 blocked from L4/L5 endpoints
    const prodDeny = await request.post("/api/products", {
      data: { barcode: "E2E-DENY", nameZh: "Denied", legacyC1: 1, sellPriceHkd: 10 },
    });
    expect(prodDeny.status()).toBe(403);

    const dayEndDeny = await request.post("/api/day-end", {
      data: { action: "CLOSE", businessDate: "2099-12-31", countedByTender: [] },
    });
    expect(dayEndDeny.status()).toBe(403);

    // L1 creates a retail sale and tries void without/with manager PIN
    const createRes = await request.post("/api/bills", {
      data: {
        clientIdempotencyKey: `e2e-rbac-${Date.now()}`,
        docType: "RETAIL_SALE",
        lines: [{ sku: "210810", nameZh: "CD", categoryC1: 0, quantity: 1, unitPriceHkd: 113 }],
        initialPayments: [{ clientIdempotencyKey: `e2e-pmt-${Date.now()}`, tenderCode: "CASH", amountHkd: 113 }],
        notes: "E2E RBAC void test",
      },
    });
    expect(createRes.status()).toBe(201);
    const created = (await createRes.json()) as { invoiceNo: string };

    const voidDeny = await request.post(`/api/bills/${encodeURIComponent(created.invoiceNo)}/void`, {
      data: { reason: "L1 unauthorized attempt" },
    });
    expect(voidDeny.status()).toBe(403);

    const voidOverride = await request.post(`/api/bills/${encodeURIComponent(created.invoiceNo)}/void`, {
      data: { reason: "L1 with manager PIN", managerPin: "000000" },
    });
    expect(voidOverride.status()).toBe(200);

    // L1 changes own password + 6-digit PIN and logs in with new PIN
    const chgRes = await request.post("/api/auth/change-password", {
      data: { oldPassword: "Cashier!101", newPassword: "Cashier!New1", newPin: "222222" },
    });
    expect(chgRes.status()).toBe(200);

    const newPinLogin = await loginApi(request, { pin: "222222" });
    expect(newPinLogin.status()).toBe(200);

    // Restore 101 credentials so subsequent/filtered specs can also log in with 111111
    const resetRes = await request.post("/api/auth/change-password", {
      data: { oldPassword: "Cashier!New1", newPassword: "Cashier!101", newPin: "111111" },
    });
    expect(resetRes.status()).toBe(200);
  });

  test("Module 4, 5, 7: UBC lookup, Promotions/Rounding/CRM calculate, Hold->Resume, Amend, & Delivery", async ({
    request,
  }) => {
    await loginApi(request, { pin: "000000" });

    // UBC lookup (930100 has UBC=HCAS045)
    const ubcRes = await request.get("/api/products?exactCode=HCAS045");
    expect(ubcRes.status()).toBe(200);
    const ubcJson = (await ubcRes.json()) as { item: { sku: string } | null };
    expect(ubcJson.item?.sku).toBe("930100");

    // Member card lookup
    const [custRows] = await conn.query("SELECT id FROM customers WHERE legacy_id='2261' LIMIT 1");
    const custId = (custRows as Array<{ id: number }>)[0]!.id;
    await conn.query("INSERT INTO member_cards (customer_id, card_no, active) VALUES (?, 'E2E-CARD-777', 1)", [
      custId,
    ]);
    const custSearch = await request.get("/api/customers?q=E2E-CARD-777");
    expect(custSearch.status()).toBe(200);
    const custJson = (await custSearch.json()) as { customers: Array<{ legacyId: string; cardNo: string }> };
    expect(custJson.customers.some((c) => c.legacyId === "2261" && c.cardNo === "E2E-CARD-777")).toBe(true);

    // Promotions + Rounding + CRM calculate
    const calcRes = await request.post("/api/bills/calculate", {
      data: {
        clientIdempotencyKey: `e2e-calc-${Date.now()}`,
        docType: "RETAIL_SALE",
        customerId: custId,
        customerCurrentPoints: 0,
        roundSpec: "1U",
        promotionRules: [
          {
            id: 1,
            code: "HARP10",
            name: "10% Off C1=0",
            priority: 1,
            stackable: true,
            targetCategoryC1: [0],
            action: { type: "PERCENT_OFF", percent: 10 },
          },
        ],
        lines: [
          { sku: "210810", nameZh: "CD", categoryC1: 0, quantity: 1, unitPriceHkd: 113 },
          { sku: "HCHP85", nameZh: "Harp", categoryC1: 3, quantity: 1, unitPriceHkd: 42120 },
        ],
      },
    });
    expect(calcRes.status()).toBe(200);
    const calcJson = (await calcRes.json()) as {
      promotions: { applied: Array<{ code: string }> };
      roundedNetAmountHkd: number;
      crm: { earnedPoints: number };
    };
    expect(calcJson.promotions.applied[0]?.code).toBe("HARP10");
    // 113 * 0.9 = 101.70 + 42120 = 42221.70 (already 10c aligned); RID=1 floor(101.7/10)=10 + RID=2 floor(42120/100)=421 => 431 pts
    expect(calcJson.roundedNetAmountHkd).toBe(42221.7);
    expect(calcJson.crm.earnedPoints).toBe(431);

    // Hold -> Resume -> Amend -> Delivery
    const holdRes = await request.post("/api/bills", {
      data: {
        clientIdempotencyKey: `e2e-hold-${Date.now()}`,
        docType: "RETAIL_SALE",
        status: "held",
        lines: [{ sku: "210810", nameZh: "CD", categoryC1: 0, quantity: 1, unitPriceHkd: 113 }],
        notes: "E2E Hold test",
      },
    });
    expect(holdRes.status()).toBe(201);
    const held = (await holdRes.json()) as { invoiceNo: string; status: string };
    expect(held.status).toBe("held");

    // Held bill appears under view=held and must NOT have stock movements
    const heldList = await (await request.get("/api/invoices?view=held")).json();
    expect((heldList.invoices as Array<{ invoiceNo: string }>).some((b) => b.invoiceNo === held.invoiceNo)).toBe(true);

    // Resume held bill & create delivery order
    const resumeRes = await request.post("/api/bills", {
      data: {
        clientIdempotencyKey: `e2e-res-${Date.now()}`,
        docType: "RETAIL_SALE",
        status: "completed",
        supersedeInvoiceNo: held.invoiceNo,
        createDeliveryOrder: true,
        lines: [{ sku: "210810", nameZh: "CD", categoryC1: 0, quantity: 2, unitPriceHkd: 113 }],
        initialPayments: [{ clientIdempotencyKey: `e2e-res-p-${Date.now()}`, tenderCode: "CASH", amountHkd: 226 }],
        notes: "E2E Resumed Delivery",
      },
    });
    expect(resumeRes.status()).toBe(201);
    const resumed = (await resumeRes.json()) as { invoiceNo: string };

    // Confirm delivery
    const delivRes = await request.post(`/api/bills/${encodeURIComponent(resumed.invoiceNo)}/delivery`);
    expect(delivRes.status()).toBe(200);
    expect((await delivRes.json()).deliveryStatus).toBe("delivered");
  });

  test("Module 9 & 10: All OfficeX docTypes, moving-avg cost, signed adjustment void, & Stocktake XC=93", async ({
    request,
  }) => {
    await loginApi(request, { pin: "000000" });

    const prodRes = await request.post("/api/products", {
      data: { barcode: "E2E-SKU-01", nameZh: "E2E 測試豎琴弦", nameEn: "E2E Harp String", legacyC1: 1, sellPriceHkd: 120 },
    });
    expect(prodRes.status()).toBe(201);
    const prodId = ((await prodRes.json()) as { id: number }).id;

    const postOffice = async (
      docType: string,
      qty: number,
      price: number,
      adjustmentDirection: 1 | -1 = 1,
    ) => {
      const r = await request.post("/api/office-txn", {
        data: {
          clientIdempotencyKey: `e2e-off-${docType}-${Date.now()}-${Math.random()}`,
          docType,
          reference: "E2E-REF",
          lines: [{ sku: "E2E-SKU-01", nameZh: "E2E 測試豎琴弦", categoryC1: 1, quantity: qty, unitPriceHkd: price, adjustmentDirection }],
        },
      });
      expect(r.status()).toBe(201);
      return (await r.json()) as { invoiceNo: string };
    };

    const getStockQtyCost = async () => {
      const r = await request.get("/api/stock?q=E2E-SKU-01");
      const d = (await r.json()) as { items: Array<{ productId: number; onHandQty: number; movingAvgCostHkd: number }> };
      return d.items.find((i) => i.productId === prodId)!;
    };

    await postOffice("GOODS_RECEIPT", 10, 50); // qty=10, avgCost=50
    await postOffice("GOODS_RECEIPT", 10, 70); // qty=20, avgCost=60
    expect((await getStockQtyCost()).onHandQty).toBe(20);
    expect((await getStockQtyCost()).movingAvgCostHkd).toBe(60);

    await postOffice("PURCHASE_RETURN", 2, 70); // qty=18
    await postOffice("STOCK_TRANSFER_OUT", 3, 60); // qty=15
    await postOffice("STOCK_TRANSFER_IN", 4, 60); // qty=19
    await postOffice("WRITE_OFF", 1, 60); // qty=18
    await postOffice("STOCK_ADJUSTMENT", 5, 60, 1); // qty=23
    const negAdj = await postOffice("STOCK_ADJUSTMENT", 2, 60, -1); // qty=21
    expect((await getStockQtyCost()).onHandQty).toBe(21);

    // Void negative adjustment -> restores +2 => 23
    const voidAdjRes = await request.post(`/api/bills/${encodeURIComponent(negAdj.invoiceNo)}/void`, {
      data: { reason: "E2E void neg adj" },
    });
    expect(voidAdjRes.status()).toBe(200);
    expect((await getStockQtyCost()).onHandQty).toBe(23);

    // Stocktake XC=93 -> set countedQty=20 (delta -3)
    const stRes = await request.post("/api/stock", {
      data: {
        operationType: "STOCKTAKE",
        remarks: "E2E Stocktake XC=93",
        lines: [{ productId: prodId, quantityOrCount: 20 }],
      },
    });
    expect(stRes.status()).toBe(201);
    expect((await getStockQtyCost()).onHandQty).toBe(20);

    // Petty payout voucher
    const payRes = await postOffice("PETTY_PAYOUT", 1, 35);
    expect(payRes.invoiceNo.startsWith("T12")).toBe(true);

    // Movement ledger check
    const movRes = await request.get(`/api/stock?productId=${prodId}`);
    expect(movRes.status()).toBe(200);
    const movJson = (await movRes.json()) as { movements: Array<{ movementType: string }> };
    expect(movJson.movements.some((m) => m.movementType === "STOCKTAKE")).toBe(true);
    expect(movJson.movements.some((m) => m.movementType === "PURCHASE_RETURN")).toBe(true);
    expect(movJson.movements.some((m) => m.movementType === "TRANSFER_IN")).toBe(true);
  });

  test("Module 11 & 12: Signed Day-End on 2099-12-31, sealed lockout, & Manager/Operational reports", async ({
    request,
  }) => {
    await loginApi(request, { pin: "000000" });
    const testDate = "2099-12-31";

    // Opening float
    const floatRes = await request.post("/api/day-end", {
      data: { action: "SET_FLOAT", businessDate: testDate, amountHkd: 1500 },
    });
    expect(floatRes.status()).toBe(200);

    // 1. Retail Sale $200 Cash
    await request.post("/api/bills", {
      data: {
        clientIdempotencyKey: `e2e-de-1-${Date.now()}`,
        docType: "RETAIL_SALE",
        businessDateOverride: testDate,
        lines: [{ sku: "210810", nameZh: "CD", categoryC1: 0, quantity: 2, unitPriceHkd: 100 }],
        initialPayments: [{ clientIdempotencyKey: `e2e-dep-1-${Date.now()}`, tenderCode: "CASH", amountHkd: 200 }],
      },
    });

    // 2. Sales Invoice $500 with $100 Bank Transfer deposit (AR balance $400)
    const invRes = await request.post("/api/bills", {
      data: {
        clientIdempotencyKey: `e2e-de-2-${Date.now()}`,
        docType: "SALES_INVOICE",
        businessDateOverride: testDate,
        lines: [{ sku: "210810", nameZh: "CD", categoryC1: 0, quantity: 5, unitPriceHkd: 100 }],
        initialPayments: [{ clientIdempotencyKey: `e2e-dep-2-${Date.now()}`, tenderCode: "BANK_XFER", amountHkd: 100 }],
      },
    });
    const invNo = ((await invRes.json()) as { invoiceNo: string }).invoiceNo;

    // 3. Sales Return $50 Cash refund
    await request.post("/api/bills", {
      data: {
        clientIdempotencyKey: `e2e-de-3-${Date.now()}`,
        docType: "SALES_RETURN",
        businessDateOverride: testDate,
        lines: [{ sku: "210810", nameZh: "CD", categoryC1: 0, quantity: 1, unitPriceHkd: 50 }],
        initialPayments: [{ clientIdempotencyKey: `e2e-dep-3-${Date.now()}`, tenderCode: "CASH", amountHkd: 50 }],
      },
    });

    // 4. Petty Payout $30 Cash
    await request.post("/api/office-txn", {
      data: {
        clientIdempotencyKey: `e2e-de-4-${Date.now()}`,
        docType: "PETTY_PAYOUT",
        businessDateOverride: testDate,
        reference: "E2E Taxi",
        lines: [{ sku: "TAXI", nameZh: "Courier", categoryC1: 0, quantity: 1, unitPriceHkd: 30 }],
      },
    });

    const previewRes = await request.get(`/api/day-end?date=${testDate}`);
    expect(previewRes.status()).toBe(200);
    const preview = (await previewRes.json()) as {
      openingFloatHkd: number;
      billCount: number;
      issuedSalesTotalHkd: number;
      unpaidIssuedBalanceHkd: number;
      collectedByTender: Array<{ tenderCode: string; collectedAmountHkd: number }>;
    };
    expect(preview.openingFloatHkd).toBe(1500);
    expect(preview.billCount).toBe(3); // excludes PETTY_PAYOUT
    expect(preview.issuedSalesTotalHkd).toBe(650); // 200 + 500 - 50
    expect(preview.unpaidIssuedBalanceHkd).toBe(400);
    const cashRow = preview.collectedByTender.find((t) => t.tenderCode === "CASH");
    const bankRow = preview.collectedByTender.find((t) => t.tenderCode === "BANK_XFER");
    expect(cashRow?.collectedAmountHkd).toBe(120); // 200 - 50 - 30
    expect(bankRow?.collectedAmountHkd).toBe(100);

    // Reports parity on 2099-12-31
    const [hourlyRes, itemRes, histRes, opsRes] = await Promise.all([
      request.get(`/api/reports/hourly?date=${testDate}`),
      request.get(`/api/reports/items?date=${testDate}`),
      request.get(`/api/reports/history?from=${testDate}&to=${testDate}`),
      request.get(`/api/reports?from=${testDate}&to=${testDate}`),
    ]);
    expect((await hourlyRes.json()).totalSalesHkd).toBe(650);
    expect((await itemRes.json()).totalSalesHkd).toBe(650);
    expect((await histRes.json()).days[0].netSalesHkd).toBe(650);
    const opsJson = (await opsRes.json()) as { salesByTender: Array<{ tenderCode: string; totalHkd: number }> };
    expect(opsJson.salesByTender.find((t) => t.tenderCode === "CASH")?.totalHkd).toBe(120);

    // Close Day-End batch (with $20 Bank-In Cash -> Next Cash Open = 1500 + 120 - 20 = 1600)
    const closeRes = await request.post("/api/day-end", {
      data: {
        action: "CLOSE",
        businessDate: testDate,
        bankInCashHkd: 20,
        countedByTender: [
          { tenderCode: "CASH", countedAmountHkd: 120 },
          { tenderCode: "BANK_XFER", countedAmountHkd: 100 },
        ],
      },
    });
    expect(closeRes.status()).toBe(201);
    const closeBody = (await closeRes.json()) as { nextFloatHkd?: number; bankInCashHkd?: number };
    expect(closeBody.bankInCashHkd).toBe(20);
    expect(closeBody.nextFloatHkd).toBe(1600);

    // Cash Open carries forward automatically to the next day (2100-01-01) without resetting
    const nextDay = "2100-01-01";
    const nextPreviewRes = await request.get(`/api/day-end?date=${nextDay}`);
    expect(nextPreviewRes.status()).toBe(200);
    const nextPreview = (await nextPreviewRes.json()) as {
      openingFloatHkd: number;
      openingFloatInfo?: { carriedForward: boolean; anchorDate: string | null };
    };
    expect(nextPreview.openingFloatHkd).toBe(1600);
    expect(nextPreview.openingFloatInfo?.carriedForward).toBe(true);
    expect(nextPreview.openingFloatInfo?.anchorDate).toBe(testDate);

    const nextHourlyRes = await request.get(`/api/reports/hourly?date=${nextDay}`);
    expect(((await nextHourlyRes.json()) as { openingFloatHkd: number }).openingFloatHkd).toBe(1600);

    const prevPackRes = await request.get(`/api/reports/day-end-pack?date=${testDate}`);
    const prevPack = (await prevPackRes.json()) as {
      m1s: { fullDayEnd: { cashDrawer: { bankInCashHkd: number; nextFloatHkd: number } } };
    };
    expect(prevPack.m1s.fullDayEnd.cashDrawer.bankInCashHkd).toBe(20);
    expect(prevPack.m1s.fullDayEnd.cashDrawer.nextFloatHkd).toBe(1600);

    const nextPackRes = await request.get(`/api/reports/day-end-pack?date=${nextDay}`);
    const nextPack = (await nextPackRes.json()) as {
      m1s: { fullDayEnd: { cashDrawer: { openingFloatHkd: number } } };
    };
    expect(nextPack.m1s.fullDayEnd.cashDrawer.openingFloatHkd).toBe(1600);

    // Even if 2100-01-01 is NOT closed at day-end, a $75 CASH sale carries forward to 2100-01-02 ($1,675)
    await request.post("/api/bills", {
      data: {
        clientIdempotencyKey: `e2e-de-carry-${Date.now()}`,
        docType: "RETAIL_SALE",
        businessDateOverride: nextDay,
        lines: [{ sku: "210810", nameZh: "CD", categoryC1: 0, quantity: 1, unitPriceHkd: 75 }],
        initialPayments: [{ clientIdempotencyKey: `e2e-de-carry-p-${Date.now()}`, tenderCode: "CASH", amountHkd: 75 }],
      },
    });
    const day2 = "2100-01-02";
    const day2Res = await request.get(`/api/day-end?date=${day2}`);
    expect(((await day2Res.json()) as { openingFloatHkd: number }).openingFloatHkd).toBe(1675);

    // Manual override on 2100-01-02 becomes the new anchor for 2100-01-02 and 2100-01-03
    const overrideRes = await request.post("/api/day-end", {
      data: { action: "SET_FLOAT", businessDate: day2, amountHkd: 2000 },
    });
    expect(overrideRes.status()).toBe(200);
    const day2After = (await (await request.get(`/api/day-end?date=${day2}`)).json()) as {
      openingFloatHkd: number;
      openingFloatInfo?: { carriedForward: boolean; anchorDate: string | null };
    };
    expect(day2After.openingFloatHkd).toBe(2000);
    expect(day2After.openingFloatInfo?.carriedForward).toBe(false);
    const day3After = (await (await request.get(`/api/day-end?date=2100-01-03`)).json()) as {
      openingFloatHkd: number;
      openingFloatInfo?: { carriedForward: boolean; anchorDate: string | null };
    };
    expect(day3After.openingFloatHkd).toBe(2000);
    expect(day3After.openingFloatInfo?.carriedForward).toBe(true);
    expect(day3After.openingFloatInfo?.anchorDate).toBe(day2);

    // Sealed date rejects new bills & voids
    const blockedBill = await request.post("/api/bills", {
      data: {
        clientIdempotencyKey: `e2e-de-sealed-${Date.now()}`,
        docType: "RETAIL_SALE",
        businessDateOverride: testDate,
        lines: [{ sku: "210810", nameZh: "CD", categoryC1: 0, quantity: 1, unitPriceHkd: 100 }],
        initialPayments: [{ clientIdempotencyKey: `e2e-de-sp-${Date.now()}`, tenderCode: "CASH", amountHkd: 100 }],
      },
    });
    expect(blockedBill.status()).toBe(422);

    const blockedVoid = await request.post(`/api/bills/${encodeURIComponent(invNo)}/void`, {
      data: { reason: "Should fail on sealed date" },
    });
    expect(blockedVoid.status()).toBe(422);
  });

  test("Second-Pass Parity: Suppliers master, extended Product/Card fields, Bill Query filters, Salesperson stats, & Worker check", async ({
    request,
  }) => {
    // 1. Suppliers GET (76 migrated V47 suppliers) + RBAC L1 403 vs L5 201
    await loginApi(request, { pin: "111111" });
    const supGet = await request.get("/api/suppliers");
    expect(supGet.status()).toBe(200);
    const supJson = (await supGet.json()) as { suppliers: Array<{ legacyId: string }>; total: number };
    expect(supJson.total).toBe(76);

    const supDeny = await request.post("/api/suppliers", {
      data: { nameZh: "E2E Denied Supplier" },
    });
    expect(supDeny.status()).toBe(403);

    await loginApi(request, { pin: "000000" });
    const supCreate = await request.post("/api/suppliers", {
      data: { legacyId: "E2E-SUP-99", nameZh: "E2E 測試供應商", nameEn: "E2E Supplier Co", phone: "25551234" },
    });
    expect(supCreate.status()).toBe(201);

    // 2. Product upsert with UBC, fixedPriceHkd, allowItemDiscount, excludeFromCrmBonus
    const prodPost = await request.post("/api/products", {
      data: {
        barcode: "E2E-EXT-01",
        ubc: "E2E-UBC-88",
        nameZh: "E2E 固定價配件",
        nameEn: "E2E Fixed Accessory",
        legacyC1: 1,
        sellPriceHkd: 320,
        fixedPriceHkd: 300,
        allowItemDiscount: false,
        excludeFromCrmBonus: true,
      },
    });
    expect(prodPost.status()).toBe(201);
    const exactUbc = await (await request.get("/api/products?exactCode=E2E-UBC-88")).json();
    expect(exactUbc.item.sku).toBe("E2E-EXT-01");
    expect(exactUbc.item.fixedPriceHkd).toBe(300);
    expect(exactUbc.item.isFixedPrice).toBe(true);
    expect(exactUbc.item.allowItemDiscount).toBe(false);
    expect(exactUbc.item.excludeFromCrmBonus).toBe(true);

    // 3. Customer cardNo assignment & lookup
    const [custRows] = await conn.query("SELECT id FROM customers WHERE legacy_id='2261' LIMIT 1");
    const custId = (custRows as Array<{ id: number }>)[0]!.id;
    const custUpdate = await request.post("/api/customers", {
      data: { id: custId, nameZh: "Yeung Kam Yan", cardNo: "E2E-MEMBER-888" },
    });
    expect(custUpdate.status()).toBe(201);
    const custCardSearch = await (await request.get("/api/customers?q=E2E-MEMBER-888")).json();
    expect(custCardSearch.customers.some((c: { legacyId: string; cardNo: string }) => c.legacyId === "2261" && c.cardNo === "E2E-MEMBER-888")).toBe(true);

    // 4. Salesperson attribution & extended Bill Query filters + Manager stats report
    const [staff101] = await conn.query("SELECT id FROM staff WHERE legacy_id='101' LIMIT 1");
    const salespersonId = (staff101 as Array<{ id: number }>)[0]!.id;
    const spBillRes = await request.post("/api/bills", {
      data: {
        clientIdempotencyKey: `e2e-sp-${Date.now()}`,
        docType: "RETAIL_SALE",
        businessDateOverride: "2099-12-30",
        salespersonId,
        customerId: custId,
        lines: [{ sku: "210810", nameZh: "CD", categoryC1: 0, quantity: 1, unitPriceHkd: 113 }],
        initialPayments: [{ clientIdempotencyKey: `e2e-spp-${Date.now()}`, tenderCode: "CASH", amountHkd: 113 }],
        notes: "E2E-SALESPERSON-QUERY",
      },
    });
    expect(spBillRes.status()).toBe(201);
    const spBill = (await spBillRes.json()) as { invoiceNo: string };

    // Deposit / Unpaid invoice for subFilter=deposit check
    const depInvRes = await request.post("/api/bills", {
      data: {
        clientIdempotencyKey: `e2e-depq-${Date.now()}`,
        docType: "SALES_INVOICE",
        businessDateOverride: "2099-12-30",
        lines: [{ sku: "210810", nameZh: "CD", categoryC1: 0, quantity: 2, unitPriceHkd: 113 }],
        initialPayments: [],
        notes: "E2E-DEPOSIT-QUERY",
      },
    });
    expect(depInvRes.status()).toBe(201);
    const depInv = (await depInvRes.json()) as { invoiceNo: string };

    const qMatch = await (
      await request.get("/api/invoices?view=today&date=2099-12-30&q=E2E-SALESPERSON-QUERY&subFilter=completed")
    ).json();
    expect((qMatch.invoices as Array<{ invoiceNo: string }>).some((b) => b.invoiceNo === spBill.invoiceNo)).toBe(true);

    const depMatch = await (
      await request.get("/api/invoices?view=today&date=2099-12-30&subFilter=deposit")
    ).json();
    expect((depMatch.invoices as Array<{ invoiceNo: string }>).some((b) => b.invoiceNo === depInv.invoiceNo)).toBe(true);

    const last30Match = await (
      await request.get("/api/invoices?view=today&date=ALL&subFilter=last30")
    ).json();
    expect((last30Match.invoices as unknown[]).length).toBeLessThanOrEqual(30);

    // Void one and check subFilter=cancelled
    expect(
      (await request.post(`/api/bills/${encodeURIComponent(depInv.invoiceNo)}/void`, { data: { reason: "客人取消" } })).status(),
    ).toBe(200);
    const cancelMatch = await (
      await request.get("/api/invoices?view=today&date=2099-12-30&subFilter=cancelled")
    ).json();
    expect((cancelMatch.invoices as Array<{ invoiceNo: string }>).some((b) => b.invoiceNo === depInv.invoiceNo)).toBe(true);

    // Manager stats report on 2099-12-30
    const statsRes = await request.get("/api/reports?view=stats&from=2099-12-30&to=2099-12-30");
    expect(statsRes.status()).toBe(200);
    const stats = (await statsRes.json()) as {
      customerStats: Array<{ legacyId: string; netSpendHkd: number }>;
      staffStats: Array<{ legacyId: string; netSalesHkd: number }>;
      docTypeStats: Array<{ docType: string; docCount: number }>;
    };
    expect(stats.customerStats.some((c) => c.legacyId === "2261" && c.netSpendHkd === 113)).toBe(true);
    expect(stats.staffStats.some((s) => s.legacyId === "101" && s.netSalesHkd === 113)).toBe(true);
    expect(stats.docTypeStats.some((d) => d.docType === "RETAIL_SALE" && d.docCount >= 1)).toBe(true);

    // 5. Worker scheduled health & check (real worker CLI execution)
    const dotEnv = loadRootDotEnv();
    const { stdout: workerStdout } = await execFileAsync(
      process.execPath,
      ["./node_modules/tsx/dist/cli.mjs", "apps/worker/src/index.ts"],
      {
        cwd: process.cwd(),
        env: {
          ...process.env,
          ...dotEnv,
          DATABASE_URL: dotEnv.DATABASE_URL ?? process.env.DATABASE_URL ?? "",
          MIGRATE_DATABASE_URL: dotEnv.MIGRATE_DATABASE_URL ?? dotEnv.DATABASE_URL ?? "",
        },
      },
    );
    const workerOut = JSON.parse(workerStdout) as {
      service: string;
      mysql: { connected: boolean; productCount: number };
      scheduledTasks: unknown[];
    };
    const [prodCountRows] = await conn.query("SELECT COUNT(*) AS cnt FROM products");
    const expectedProductCount = Number((prodCountRows as Array<{ cnt: number }>)[0]?.cnt ?? 0);
    expect(workerOut.service).toBe("@hkharp/worker");
    expect(workerOut.mysql.connected).toBe(true);
    expect(workerOut.mysql.productCount).toBe(expectedProductCount);
    expect(workerOut.scheduledTasks).toHaveLength(4);
  });

  test("Legacy Report Parity: All 11 ReportG & BOSMaint views, sub-totals, totals, & stock movement reconciliation", async ({
    request,
  }) => {
    await loginApi(request, { pin: "000000" });
    const repDate = "2099-12-29";

    const supListJson = (await (await request.get("/api/suppliers")).json()) as {
      suppliers: Array<{ legacyId: string; nameZh: string }>;
    };
    const sup = supListJson.suppliers[0]!;
    expect(sup.legacyId).toBeTruthy();

    // Opening float + Goods Receipt with supplierLegacyId + Retail Sale + Unpaid Invoice + Return + DayEnd Close
    expect(
      (await request.post("/api/day-end", { data: { action: "SET_FLOAT", businessDate: repDate, amountHkd: 1200 } })).status(),
    ).toBe(200);

    expect(
      (
        await request.post("/api/office-txn", {
          data: {
            clientIdempotencyKey: `e2e-rep-grc-${Date.now()}`,
            docType: "GOODS_RECEIPT",
            businessDateOverride: repDate,
            supplierLegacyId: sup.legacyId,
            reference: `${sup.legacyId} - ${sup.nameZh}`,
            lines: [{ sku: "210810", nameZh: "CD", categoryC1: 0, quantity: 5, unitPriceHkd: 60 }],
          },
        })
      ).status(),
    ).toBe(201);

    expect(
      (
        await request.post("/api/bills", {
          data: {
            clientIdempotencyKey: `e2e-rep-sl-${Date.now()}`,
            docType: "RETAIL_SALE",
            businessDateOverride: repDate,
            lines: [{ sku: "210810", nameZh: "CD", categoryC1: 0, quantity: 2, unitPriceHkd: 113 }],
            initialPayments: [{ clientIdempotencyKey: `e2e-rep-slp-${Date.now()}`, tenderCode: "CASH", amountHkd: 226 }],
          },
        })
      ).status(),
    ).toBe(201);

    expect(
      (
        await request.post("/api/bills", {
          data: {
            clientIdempotencyKey: `e2e-rep-inv-${Date.now()}`,
            docType: "SALES_INVOICE",
            businessDateOverride: repDate,
            lines: [{ sku: "210810", nameZh: "CD", categoryC1: 0, quantity: 1, unitPriceHkd: 113 }],
            initialPayments: [],
          },
        })
      ).status(),
    ).toBe(201);

    expect(
      (
        await request.post("/api/bills", {
          data: {
            clientIdempotencyKey: `e2e-rep-rtn-${Date.now()}`,
            docType: "SALES_RETURN",
            businessDateOverride: repDate,
            lines: [{ sku: "210810", nameZh: "CD", categoryC1: 0, quantity: 1, unitPriceHkd: 50 }],
            initialPayments: [{ clientIdempotencyKey: `e2e-rep-rtnp-${Date.now()}`, tenderCode: "CASH", amountHkd: 50 }],
          },
        })
      ).status(),
    ).toBe(201);

    expect(
      (
        await request.post("/api/day-end", {
          data: {
            action: "CLOSE",
            businessDate: repDate,
            countedByTender: [{ tenderCode: "CASH", countedAmountHkd: 176 }],
          },
        })
      ).status(),
    ).toBe(201);

    // 1. Hourly (24h + 4 periods + tenders)
    const hourly = await (await request.get(`/api/reports?view=hourly&date=${repDate}`)).json();
    expect(hourly.hours).toHaveLength(24);
    expect(hourly.periods).toHaveLength(4);
    expect(hourly.totalSalesHkd).toBe(289); // 226 + 113 - 50
    expect(hourly.tenderTotals.CASH).toBe(176); // 226 - 50
    expect(
      Number(hourly.periods.reduce((s: number, p: { netSalesHkd: number }) => s + p.netSalesHkd, 0).toFixed(2)),
    ).toBe(289);

    // 2. Shift & Day-End (fmshiftreport)
    const shift = await (await request.get(`/api/reports?view=shift&from=${repDate}&to=${repDate}&focusDate=${repDate}`)).json();
    expect(shift.selectedBatch).not.toBeNull();
    expect(shift.selectedBatch.openingFloatHkd).toBe(1200);
    expect(shift.selectedBatch.issuedSalesHkd).toBe(289);
    expect(shift.selectedBatch.unpaidArHkd).toBe(113);
    expect(shift.detailTenders.some((t: { tenderCode: string; countedAmountHkd: number }) => t.tenderCode === "CASH" && t.countedAmountHkd === 176)).toBe(true);

    // 3. Item Sales Report with cost & stock
    const items = await (await request.get(`/api/reports?view=items&from=${repDate}&to=${repDate}`)).json();
    expect(items.totalSalesHkd).toBe(289);
    const cdItem = items.items.find((i: { sku: string }) => i.sku === "210810");
    expect(cdItem).toBeDefined();
    expect(cdItem.quantity).toBe(2); // 2 + 1 - 1
    expect(cdItem.grossSalesHkd).toBe(289);

    // 4. History (day + month granularities)
    const histDay = await (await request.get(`/api/reports?view=history&from=${repDate}&to=${repDate}&granularity=day`)).json();
    expect(histDay.totals.netSalesHkd).toBe(289);
    expect(histDay.totals.returnHkd).toBe(50);
    expect(histDay.totals.cashHkd).toBe(176);

    const histMonth = await (await request.get(`/api/reports?view=history&from=${repDate}&to=${repDate}&granularity=month`)).json();
    expect(histMonth.days[0].periodKey).toBe("2099-12");

    // 5. All Purpose Statistics (fmAllStat)
    for (const grp of ["category", "product", "tender", "doctype", "supplier"] as const) {
      const stat = await (
        await request.get(`/api/reports?view=allstat&from=${repDate}&to=${repDate}&groupBy=${grp}&dateBucket=day`)
      ).json();
      expect(stat.rows.length).toBeGreaterThan(0);
      expect(stat.subTotals.length).toBeGreaterThan(0);
    }

    // 6. BOS 10403 Cost Report
    const cost = await (
      await request.get(`/api/reports?view=cost&from=${repDate}&to=${repDate}&dmy=month&showShop=1&showCategory=1&showUbc=1`)
    ).json();
    expect(cost.totals.salesNetHkd).toBe(289);
    expect(cost.totals.salesRspHkd).toBe(289);
    expect(cost.rows.length).toBeGreaterThan(0);

    // 7. BOS 10405 Stock Value, Last Sale, Reorder
    const stockVal = await (await request.get("/api/reports?view=stock_val&subView=valuation&positiveOnly=0&limit=2500")).json();
    expect(stockVal.rows.length).toBeGreaterThanOrEqual(1983);
    const stockReorder = await (await request.get("/api/reports?view=stock_val&subView=reorder&threshold=5&positiveOnly=0&limit=50")).json();
    expect(stockReorder.rows.length).toBeGreaterThan(0);

    // 8. BOS 10407 Stock Movement Matrix & Reconciliation
    const mov = await (await request.get(`/api/reports?view=movement&from=${repDate}&to=${repDate}`)).json();
    expect(mov.rows.length).toBeGreaterThan(0);
    for (const r of mov.rows as Array<{ openingQty: number; netDeltaQty: number; closingQty: number }>) {
      expect(Math.abs(r.openingQty + r.netDeltaQty - r.closingQty)).toBeLessThan(0.001);
    }
    const cdMov = mov.rows.find((r: { sku: string }) => r.sku === "210810");
    expect(cdMov.inGrcQty).toBe(5);
    expect(cdMov.inRtnQty).toBe(1);
    expect(cdMov.outSaleQty).toBe(-3);

    // 9. Check Ledger (headers / lines / payments + AR aging)
    const chkHdr = await (await request.get(`/api/reports?view=check_ledger&subView=headers&from=${repDate}&to=${repDate}`)).json();
    expect(chkHdr.totals.count).toBeGreaterThanOrEqual(4); // GRC + SL + INV + RTN
    const chkLines = await (await request.get(`/api/reports?view=check_ledger&subView=lines&from=${repDate}&to=${repDate}`)).json();
    expect(chkLines.totals.lineTotalHkd).toBe(589); // 300 (GRC) + 226 (SL) + 113 (INV) - 50 (RTN)
    const chkRetailLines = await (await request.get(`/api/reports?view=check_ledger&subView=lines&docType=RETAIL_SALE&from=${repDate}&to=${repDate}`)).json();
    expect(chkRetailLines.totals.lineTotalHkd).toBe(226);
    const chkPmt = await (await request.get(`/api/reports?view=check_ledger&subView=payments&from=${repDate}&to=${repDate}`)).json();
    expect(chkPmt.arAgingBuckets).toHaveLength(4);
    expect(chkPmt.totals.amountHkd).toBe(176);

    // 10. Other Transactions (OfficeXHeader / lines / stocktake)
    const offHdr = await (await request.get(`/api/reports?view=office_tx&subView=headers&from=${repDate}&to=${repDate}`)).json();
    expect(offHdr.rows.some((r: { supplierCode: string; docType: string }) => r.docType === "GOODS_RECEIPT" && r.supplierCode === sup.legacyId)).toBe(true);
    const offSt = await (await request.get(`/api/reports?view=office_tx&subView=stocktake&from=2000-01-01&to=2099-12-31`)).json();
    expect(offSt.totals).toBeDefined();

    // 11. Manager Stats (including supplierStats & activityLogs)
    const mgrStats = await (await request.get(`/api/reports?view=stats&from=${repDate}&to=${repDate}`)).json();
    expect(mgrStats.supplierStats.some((s: { legacyId: string; grcCount: number }) => s.legacyId === sup.legacyId && s.grcCount >= 1)).toBe(true);
    expect(mgrStats.activityLogs.length).toBeGreaterThan(0);

    // 12. Legacy 11 Excel Reports JSON + .xlsx binary export & 6-pack Day-End Bundle
    const legacyIds = [
      "daily_payment",
      "daily_sales_by_bill",
      "delivery",
      "deposit_report",
      "deposit_remark",
      "monthly_sales",
      "payment_with_remark",
      "payout_report",
      "stock_quantity",
      "stock_value",
      "yearly_sales",
    ] as const;
    for (const rId of legacyIds) {
      const jsonRes = await request.get(`/api/reports/legacy?report=${rId}&from=${repDate}&to=${repDate}`);
      expect(jsonRes.status()).toBe(200);
      const sheet = await jsonRes.json();
      expect(sheet.reportId).toBe(rId);
      expect(sheet.columns.length).toBeGreaterThan(0);
      expect(sheet.grandTotalRow.length).toBe(sheet.columns.length);
    }

    const xlsxRes = await request.get(`/api/reports/legacy?report=daily_payment&from=${repDate}&to=${repDate}&format=xlsx`);
    expect(xlsxRes.status()).toBe(200);
    expect(xlsxRes.headers()["content-type"]).toContain("spreadsheetml.sheet");
    const xlsxBuf = await xlsxRes.body();
    expect(xlsxBuf[0]).toBe(0x50);
    expect(xlsxBuf[1]).toBe(0x4b);

    const packRes = await request.get(`/api/reports/day-end-pack?date=${repDate}`);
    expect(packRes.status()).toBe(200);
    const pack = await packRes.json();
    for (const sc of [pack.m1s, pack.wholeShop]) {
      const s = sc.simpleSummary;
      expect(
        Number(
          (
            s.totalSalesIncomeHkd +
            s.newDepositsHkd -
            s.priorDepositsAppliedHkd -
            s.otherExpensesHkd -
            s.unpaidCompletedHkd
          ).toFixed(2),
        ),
      ).toBe(Number(s.netTotalHkd.toFixed(2)));
    }
  });

  test("Catalog, Categories, Subcategories & POS Quick-Pick Buttons CRUD + RBAC", async ({ request }) => {
    // 1. L1 cashier blocked without managerPin
    const l1Res = await loginApi(request, { pin: "111111" });
    expect(l1Res.status()).toBe(200);
    const catDeny = await request.post("/api/categories", {
      data: { action: "upsert_category", nameZh: "未授權分類" },
    });
    expect(catDeny.status()).toBe(403);
    const prodDelDeny = await request.delete("/api/products?barcode=210810");
    expect(prodDelDeny.status()).toBe(403);

    // 2. GET /api/categories returns all 29 legacy main categories & 91 BBGroup subcategories
    const catListRes = await request.get("/api/categories");
    expect(catListRes.status()).toBe(200);
    const catBody = (await catListRes.json()) as {
      categories: Array<{
        legacyC1: number;
        nameZh: string;
        subcategories: Array<{ legacyC1s1: number; nameZh: string }>;
      }>;
      posMenus: Array<{ id: number; code: string; tabs: Array<{ ft: number; labelZh: string }> }>;
    };
    expect(catBody.categories.length).toBeGreaterThanOrEqual(29);
    const pedalWire = catBody.categories.find((c) => c.legacyC1 === 11);
    expect(pedalWire?.subcategories.map((s) => s.nameZh)).toEqual(["5th", "6th", "7th"]);
    const harpCode = catBody.categories.find((c) => c.legacyC1 === 3);
    expect(harpCode?.subcategories.some((s) => s.nameZh === "Pedal Harp (Lyon &Healy)")).toBe(true);

    // 3. L4+ login -> create category + show in POS -> create subcategory -> create product & attach button -> delete
    await loginApi(request, { pin: "000000" });

    const newCatRes = await request.post("/api/categories", {
      data: {
        action: "upsert_category",
        nameZh: "E2E 測試分類",
        nameEn: "E2E Test Cat",
        showInPosMenu: true,
      },
    });
    expect(newCatRes.status()).toBe(201);
    const newCat = (await newCatRes.json()) as {
      id: number;
      legacyC1: number;
      posMenus: Array<{ id: number; code: string; titleZh: string }>;
    };
    const newMenu = newCat.posMenus.find((m) => m.code === `BBG_${newCat.legacyC1}`);
    expect(newMenu).toBeDefined();

    const newSubRes = await request.post("/api/categories", {
      data: {
        action: "upsert_subcategory",
        legacyC1: newCat.legacyC1,
        nameZh: "E2E 副頁",
        nameEn: "E2E Sub Tab",
      },
    });
    expect(newSubRes.status()).toBe(201);
    const newSub = (await newSubRes.json()) as { id: number; legacyC1s1: number };

    const newProdRes = await request.post("/api/products", {
      data: {
        barcode: "E2E-CAT-SKU1",
        ubc: "E2E-CAT-UBC1",
        nameZh: "E2E 整合測試貨品",
        nameEn: "E2E Integrated Product",
        shortName: "E2E測試品",
        brand: "Bow Brand",
        minStock: 3,
        remarks: "E2E Maint3.0 fields",
        legacyC1: newCat.legacyC1,
        legacyC1s1: newSub.legacyC1s1,
        sellPriceHkd: 188,
        lastPurchaseCostHkd: 95,
        avgCostHkd: 100,
        assignPosButton: {
          menuId: newMenu!.id,
          ft: newSub.legacyC1s1,
          bli: 1,
          labelZh: "E2E按鈕1",
          colorHex: "#dbeafe",
        },
      },
    });
    expect(newProdRes.status()).toBe(201);

    const verifyExact = await (await request.get("/api/products?exactCode=E2E-CAT-SKU1")).json();
    expect(verifyExact.item.shortName).toBe("E2E測試品");
    expect(verifyExact.item.brand).toBe("Bow Brand");
    expect(verifyExact.item.minStock).toBe(3);
    expect(verifyExact.item.categoryC1s1).toBe(newSub.legacyC1s1);

    // Deleting non-empty category must be rejected
    const denyCatDel = await request.post("/api/categories", {
      data: { action: "delete_category", id: newCat.id },
    });
    expect(denyCatDel.status()).toBe(422);

    // Remove button, delete unreferenced product -> permanent delete, then delete category
    const delBtnRes = await request.post("/api/categories", {
      data: { action: "delete_pos_button", menuId: newMenu!.id, ft: newSub.legacyC1s1, bli: 1 },
    });
    expect(delBtnRes.status()).toBe(200);

    const delProdRes = await request.delete("/api/products?barcode=E2E-CAT-SKU1");
    expect(delProdRes.status()).toBe(200);
    expect((await delProdRes.json()).mode).toBe("deleted");

    const delCatRes = await request.post("/api/categories", {
      data: { action: "delete_category", id: newCat.id },
    });
    expect(delCatRes.status()).toBe(200);

    // Deleting a historically referenced product (210810) must soft-deactivate instead of hard-deleting
    const deactRes = await request.delete("/api/products?barcode=210810");
    expect(deactRes.status()).toBe(200);
    expect((await deactRes.json()).mode).toBe("deactivated");
    const afterDeact = await (await request.get("/api/products?exactCode=210810")).json();
    expect(afterDeact.item.active).toBe(false);
    // Restore 210810 immediately for subsequent tests
    await conn.query("UPDATE products SET active = 1 WHERE barcode = '210810'");
  });

  test("Autocomplete & Autosuggestion API (/api/suggest) works passwordless in dev mode", async ({ playwright, baseURL }) => {
    const anonCtx = await playwright.request.newContext({ baseURL: baseURL ?? "http://127.0.0.1:3100" });
    try {
      for (const [kind, q] of [
        ["staff_login", "5002"],
        ["product", "210810"],
        ["customer", "2261"],
        ["supplier", "SUP"],
        ["invoice", ""],
        ["payment_ref", "HSBC"],
      ] as const) {
        const res = await anonCtx.get(`/api/suggest?kind=${kind}&q=${encodeURIComponent(q)}`);
        expect(res.status()).toBe(200);
        const body = (await res.json()) as { suggestions: Array<{ value: string }> };
        expect(body.suggestions.length).toBeGreaterThan(0);
      }
      const staffJson = (await (await anonCtx.get("/api/suggest?kind=staff_login&q=5002")).json()) as {
        suggestions: Array<{ value: string }>;
      };
      expect(staffJson.suggestions.some((s) => s.value === "5002")).toBe(true);
    } finally {
      await anonCtx.dispose();
    }
  });

  test("BOSMaint full parity APIs: Staff CRUD, bos-admin, adjust_points & all 12 new MyFavorites reports", async ({ request }) => {
    // 1. Staff CRUD & PIN login verification
    const adminStaffGet = await request.get("/api/staff?admin=1&includeInactive=1");
    expect(adminStaffGet.status()).toBe(200);
    const staffJson = (await adminStaffGet.json()) as {
      items: Array<{ id: number; legacyId: string }>;
      shops: Array<{ id: number }>;
    };
    expect(staffJson.items.length).toBeGreaterThanOrEqual(8);
    const centralShopId = staffJson.shops[0]!.id;

    const createStaffRes = await request.post("/api/staff", {
      data: {
        legacyId: "9988",
        displayName: "E2E Staff Parity",
        roleLevel: 1,
        shopId: centralShopId,
        phone: "91234567",
        cardNo: "CARD-9988",
        newPassword: "TempPassword!1",
        newPin: "246810",
      },
    });
    expect(createStaffRes.status()).toBe(201);
    const createdStaff = (await createStaffRes.json()) as { id: number };

    const deactStaffRes = await request.delete(`/api/staff?id=${createdStaff.id}`);
    expect(deactStaffRes.status()).toBe(200);

    // 2. bos-admin GET sections & C2/C3 CRUD + lookups + work template
    for (const sec of ["shops", "permissions", "lookups", "work", "secondary_categories"] as const) {
      const r = await request.get(`/api/bos-admin?section=${sec}`);
      expect(r.status(), `bos-admin GET ${sec}`).toBe(200);
    }

    const c2Res = await request.post("/api/bos-admin", {
      data: { action: "upsert_secondary_category", kind: "C2", nameZh: "E2E Composer", nameEn: "E2E Composer" },
    });
    expect(c2Res.status()).toBe(200);
    const c2Body = (await c2Res.json()) as { id: number; legacyKey: number };
    const delC2Res = await request.post("/api/bos-admin", {
      data: { action: "delete_secondary_category", id: c2Body.id },
    });
    expect(delC2Res.status()).toBe(200);

    const tplRes = await request.post("/api/bos-admin", {
      data: {
        action: "upsert_work_template",
        name: "E2E Work Template",
        docType: "GOODS_RECEIPT",
        reference: "PO-E2E",
        lines: [{ sku: "210810", nameZh: "Test String", quantity: 1, unitPriceHkd: 100 }],
      },
    });
    expect(tplRes.status()).toBe(200);
    const tplBody = (await tplRes.json()) as { id: string };
    const delTplRes = await request.post("/api/bos-admin", {
      data: { action: "delete_work_template", id: tplBody.id },
    });
    expect(delTplRes.status()).toBe(200);

    // 3. Manual customer point adjustment (XC=54)
    const custRes = await request.get("/api/customers?q=2261&pageSize=1");
    expect(custRes.status()).toBe(200);
    const custList = (await custRes.json()) as { customers: Array<{ id: number; pointsBalance: number }> };
    const sampleCust = custList.customers[0]!;
    const adjRes = await request.post("/api/customers", {
      data: { action: "adjust_points", customerId: sampleCust.id, deltaPoints: 25, reason: "E2E XC=54 test" },
    });
    expect(adjRes.status()).toBe(200);
    const adjJson = (await adjRes.json()) as { newPointsBalance: number };
    expect(adjJson.newPointsBalance).toBe(sampleCust.pointsBalance + 25);

    // 4. Stocktake lookup helper
    const stLookup = await request.get("/api/stock?view=stocktake_lookup");
    expect(stLookup.status()).toBe(200);
    const stBody = (await stLookup.json()) as { items: Array<{ productId: number; sku: string }> };
    expect(stBody.items.length).toBeGreaterThanOrEqual(1900);

    // 5. All 12 new MyFavorites legacy reports (JSON + XLSX)
    const newReports = [
      "monthly_sales_by_cat",
      "stock_office",
      "sales_with_product",
      "delivery_address",
      "txn_qty",
      "txn_amt",
      "txn_qty_by_shop",
      "txn_amt_by_shop",
      "delivery_detail_report",
      "harp_delivery",
      "bill_check",
      "payment_by_bill",
    ];
    for (const rep of newReports) {
      const jsonRes = await request.get(`/api/reports/legacy?report=${rep}&from=2025-01-01&to=2025-01-31`);
      expect(jsonRes.status(), `report JSON ${rep}`).toBe(200);
      const sheet = (await jsonRes.json()) as { reportId: string; columns: unknown[] };
      expect(sheet.reportId).toBe(rep);
      expect(sheet.columns.length).toBeGreaterThan(0);

      const xlsxRes = await request.get(`/api/reports/legacy?report=${rep}&from=2025-01-01&to=2025-01-31&format=xlsx`);
      expect(xlsxRes.status(), `report XLSX ${rep}`).toBe(200);
      expect(xlsxRes.headers()["content-type"]).toContain("spreadsheetml.sheet");
      const bytes = await xlsxRes.body();
      expect(bytes.length).toBeGreaterThan(100);
    }
  });

  test("eRunMaint full parity APIs: backfill fields, promos/coupons, bulk import/repricing, CRM detail, allstat C2/C3 & technical", async ({ request }) => {
    // 1. Backfilled suppliers extended fields (TL2 / MC)
    const supRes = await request.get("/api/suppliers?limit=100");
    expect(supRes.status()).toBe(200);
    const supJson = (await supRes.json()) as {
      suppliers: Array<{ phone2?: string; contactName?: string }>;
    };
    const withPhone2 = supJson.suppliers.filter((s) => (s.phone2 ?? "").trim() !== "").length;
    const withContact = supJson.suppliers.filter((s) => (s.contactName ?? "").trim() !== "").length;
    expect(withPhone2).toBeGreaterThanOrEqual(30);
    expect(withContact).toBeGreaterThanOrEqual(30);

    // 2. Config endpoint (fmSetup params, HK 18 districts, SCINFO schema, discount reasons)
    const cfgRes = await request.get("/api/erun-maint?section=config");
    expect(cfgRes.status()).toBe(200);
    const cfg = (await cfgRes.json()) as {
      posParams: { discountReasons: unknown[] };
      crmSchema: { districts: unknown[]; scInfoFields: unknown[] };
    };
    expect(cfg.crmSchema.districts.length).toBeGreaterThanOrEqual(18);
    expect(cfg.posParams.discountReasons.length).toBeGreaterThanOrEqual(6);

    // 3. Promotion rules (frmMixMatch)
    const promoRes = await request.post("/api/erun-maint", {
      data: {
        action: "save_promotion_rules",
        rules: [
          {
            id: 901,
            code: "E2E-MM",
            name: "E2E Mix Match 2 for 180",
            priority: 1,
            stackable: false,
            targetSkus: ["210810"],
            action: { type: "MIX_MATCH", requiredQuantity: 2, bundlePriceHkd: 180 },
          },
        ],
      },
    });
    expect(promoRes.status()).toBe(200);
    const promoBody = (await promoRes.json()) as { ok: boolean; count: number };
    expect(promoBody.ok).toBe(true);
    expect(promoBody.count).toBe(1);

    // 4. Coupons (frmCoupon) batch generate + status update
    const genRes = await request.post("/api/erun-maint", {
      data: {
        action: "generate_coupons",
        prefix: "E2ECPN",
        count: 2,
        title: "E2E Coupon",
        faceValueHkd: 50,
        minSpendHkd: 200,
        expiryDate: "2027-12-31",
      },
    });
    expect(genRes.status()).toBe(200);
    const genJson = (await genRes.json()) as { generated: Array<{ code: string }> };
    expect(genJson.generated).toHaveLength(2);
    const updRes = await request.post("/api/erun-maint", {
      data: { action: "update_coupon_status", code: genJson.generated[0]!.code, status: "redeemed" },
    });
    expect(updRes.status()).toBe(200);

    // 5. Bulk import products & apply scheduled prices (KY=59)
    const bulkRes = await request.post("/api/erun-maint", {
      data: {
        action: "bulk_import_products",
        rows: [
          {
            barcode: "E2E-BULK-01",
            nameZh: "E2E 批量匯入貨品",
            legacyC1: 1,
            sellPriceHkd: 100,
            shelfLocation: "A9-01",
            scheduledPriceHkd: 125,
            scheduledPriceDate: "2020-01-01",
          },
        ],
      },
    });
    expect(bulkRes.status()).toBe(200);
    const bulkJson = (await bulkRes.json()) as { created: number; updated: number; skipped: number };
    expect(bulkJson.created + bulkJson.updated).toBe(1);

    const applyRes = await request.post("/api/erun-maint", {
      data: { action: "apply_scheduled_prices", asOfDate: "2026-12-22" },
    });
    expect(applyRes.status()).toBe(200);
    const applyJson = (await applyRes.json()) as { appliedCount: number };
    expect(applyJson.appliedCount).toBeGreaterThanOrEqual(1);
    const checkProd = await (await request.get("/api/products?exactCode=E2E-BULK-01")).json();
    expect(checkProd.item.unitPriceHkd).toBe(125);
    expect(checkProd.item.shelfLocation).toBe("A9-01");

    // 6. Customer CRM detail (SCPartyDetail + RWCards)
    const custList = await (await request.get("/api/customers?q=2261&pageSize=1")).json();
    const cid = custList.customers[0].id as number;
    const crmRes = await request.get(`/api/erun-maint?section=customer_crm&customerId=${cid}`);
    expect(crmRes.status()).toBe(200);
    const crmJson = (await crmRes.json()) as { salesCount: number; last4Bills: unknown[]; cards: unknown[] };
    expect(typeof crmJson.salesCount).toBe("number");
    expect(Array.isArray(crmJson.last4Bills)).toBe(true);
    expect(Array.isArray(crmJson.cards)).toBe(true);

    // 7. All-purpose stat new dimensions (c2, c3, shop, district)
    for (const grp of ["c2", "c3", "shop", "district"] as const) {
      const statRes = await request.get(`/api/reports?view=allstat&groupBy=${grp}&from=2025-01-01&to=2025-12-31`);
      expect(statRes.status(), `allstat groupBy=${grp}`).toBe(200);
    }

    // 8. Technical maintenance endpoints (KY=83 recalc avg cost, KY=80 reload interim tables, technical info)
    const recalcRes = await request.post("/api/erun-maint", { data: { action: "recalculate_costs" } });
    expect(recalcRes.status()).toBe(200);
    const reloadRes = await request.post("/api/erun-maint", { data: { action: "reload_interim_tables" } });
    expect(reloadRes.status()).toBe(200);
    const techRes = await request.get("/api/erun-maint?section=technical");
    expect(techRes.status()).toBe(200);
    const techJson = (await techRes.json()) as { tableCount: number; backups: unknown[] };
    expect(techJson.tableCount).toBe(42);
    expect(Array.isArray(techJson.backups)).toBe(true);
  });

  test("Settings & configurations end-to-end wiring: runtime-config, permissions matrix, pay_methods active, CRM rules toggle, POS params & coupon redemption", async ({ request }) => {
    // 1. GET /api/runtime-config returns 200 with full resolved runtime config
    const rcRes = await request.get("/api/runtime-config");
    expect(rcRes.status()).toBe(200);
    const rc = (await rcRes.json()) as {
      posParams: { roundLevel: number; allowNegStockSelling: boolean; allowZeroDeposit: boolean };
      lookupPresets: { cancelReasons: string[]; deliveryDistricts: string[]; disposalReasons: string[] };
      payMethods: Array<{ id: number; code: string; active: boolean; mode: string; nameZh: string; nameEn: string }>;
      crmRules: Array<{ id: number; legacyRid: number; ruleName: string; descriptionEn: string; actionType: number; enabled: boolean; priority: number }>;
      effectivePermissions: Record<string, boolean>;
    };
    expect(rc.posParams.roundLevel).toBe(0);
    expect(rc.lookupPresets.cancelReasons.length).toBeGreaterThan(0);
    expect(rc.payMethods.length).toBeGreaterThanOrEqual(10);
    expect(rc.crmRules.length).toBeGreaterThanOrEqual(3);
    expect(rc.effectivePermissions.MANAGE_SETTINGS).toBe(true);

    // 2. Toggle crm_rules RID=1 enabled=false -> 0 earned points on C1=0 -> re-enable restores points
    const rid1 = rc.crmRules.find((r) => r.legacyRid === 1)!;
    const calcPayload = {
      clientIdempotencyKey: `e2e-crm-chk-${Date.now()}`,
      docType: "RETAIL_SALE",
      lines: [{ sku: "210810", nameZh: "CD", categoryC1: 0, quantity: 1, unitPriceHkd: 113 }],
      initialPayments: [],
    };
    const beforePts = ((await (await request.post("/api/bills/calculate", { data: calcPayload })).json()) as { crm: { earnedPoints: number } }).crm.earnedPoints;
    expect(beforePts).toBe(11);

    await request.post("/api/bos-admin", {
      data: { action: "upsert_crm_rule", ...rid1, enabled: false },
    });
    const offPts = ((await (await request.post("/api/bills/calculate", { data: calcPayload })).json()) as { crm: { earnedPoints: number } }).crm.earnedPoints;
    expect(offPts).toBe(0);
    await request.post("/api/bos-admin", {
      data: { action: "upsert_crm_rule", ...rid1, enabled: true },
    });

    // 3. Deactivate CHEQUE pay_method -> blocks CHEQUE payment with 422 -> re-enable restores
    const chequePm = rc.payMethods.find((p) => p.code === "CHEQUE")!;
    await request.post("/api/bos-admin", {
      data: { action: "upsert_pay_method", id: chequePm.id, code: chequePm.code, mode: chequePm.mode, nameZh: chequePm.nameZh, nameEn: chequePm.nameEn, active: false },
    });
    const blockedCheque = await request.post("/api/bills", {
      data: {
        clientIdempotencyKey: `e2e-chq-off-${Date.now()}`,
        docType: "RETAIL_SALE",
        lines: [{ sku: "210810", nameZh: "CD", categoryC1: 0, quantity: 1, unitPriceHkd: 113 }],
        initialPayments: [{ clientIdempotencyKey: `e2e-chqp-${Date.now()}`, tenderCode: "CHEQUE", amountHkd: 113 }],
      },
    });
    expect(blockedCheque.status()).toBe(422);
    await request.post("/api/bos-admin", {
      data: { action: "upsert_pay_method", id: chequePm.id, code: chequePm.code, mode: chequePm.mode, nameZh: chequePm.nameZh, nameEn: chequePm.nameEn, active: true },
    });

    // 4. erun_pos_params enforcement: roundLevel=2 (billTotalRound='10U'), allowZeroDeposit=false, allowNegStockSelling=false
    const origCfg = ((await (await request.get("/api/erun-maint?section=config")).json()) as { posParams: Record<string, unknown> }).posParams;
    await request.post("/api/erun-maint", {
      data: {
        action: "save_pos_params",
        posParams: {
          ...origCfg,
          roundLevel: 2,
          billItemRound: "1U",
          billTotalRound: "10U",
          allowZeroDeposit: false,
          allowNegStockSelling: false,
        },
      },
    });

    // roundLevel=2 rounds 101.70 up to 102
    const roundRes = await request.post("/api/bills/calculate", {
      data: {
        clientIdempotencyKey: `e2e-rnd-${Date.now()}`,
        docType: "RETAIL_SALE",
        lines: [{ sku: "210810", nameZh: "CD", categoryC1: 0, quantity: 1, unitPriceHkd: 113, discountRate: 0.1 }],
        initialPayments: [],
      },
    });
    expect(roundRes.status()).toBe(200);
    expect(((await roundRes.json()) as { roundedNetAmountHkd: number }).roundedNetAmountHkd).toBe(102);

    // allowZeroDeposit=false rejects $0 deposit invoice
    const zeroDepRes = await request.post("/api/bills", {
      data: {
        clientIdempotencyKey: `e2e-zdep-${Date.now()}`,
        docType: "SALES_INVOICE",
        lines: [{ sku: "210810", nameZh: "CD", categoryC1: 0, quantity: 1, unitPriceHkd: 100 }],
        initialPayments: [],
      },
    });
    expect(zeroDepRes.status()).toBe(422);

    // allowNegStockSelling=false rejects overselling a 0-stock product
    await request.post("/api/products", {
      data: { barcode: "E2E-NOSTOCK-01", nameZh: "零庫存測試品", legacyC1: 1, sellPriceHkd: 50 },
    });
    const negStockRes = await request.post("/api/bills", {
      data: {
        clientIdempotencyKey: `e2e-neg-${Date.now()}`,
        docType: "RETAIL_SALE",
        lines: [{ sku: "E2E-NOSTOCK-01", nameZh: "零庫存測試品", categoryC1: 1, quantity: 1, unitPriceHkd: 50 }],
        initialPayments: [{ clientIdempotencyKey: `e2e-negp-${Date.now()}`, tenderCode: "CASH", amountHkd: 50 }],
      },
    });
    expect(negStockRes.status()).toBe(422);

    // Restore original erun_pos_params
    await request.post("/api/erun-maint", {
      data: { action: "save_pos_params", posParams: origCfg },
    });

    // 5. Dynamic role_permissions matrix: grant VOID_BILL to L1 -> L1 voids -> revoke -> L1 blocked
    await loginApi(request, { pin: "000000" });
    const permData = (await (await request.get("/api/bos-admin?section=permissions")).json()) as {
      roles: Array<{ id: number; legacyAuthorityLevel: number }>;
    };
    const l1Role = permData.roles.find((r) => r.legacyAuthorityLevel === 1)!;

    await loginApi(request, { pin: "111111" });
    const l1Sale = (await (await request.post("/api/bills", {
      data: {
        clientIdempotencyKey: `e2e-rp-sale-${Date.now()}`,
        docType: "RETAIL_SALE",
        lines: [{ sku: "210810", nameZh: "CD", categoryC1: 0, quantity: 1, unitPriceHkd: 113 }],
        initialPayments: [{ clientIdempotencyKey: `e2e-rp-p-${Date.now()}`, tenderCode: "CASH", amountHkd: 113 }],
      },
    })).json()) as { invoiceNo: string };
    expect((await request.post(`/api/bills/${encodeURIComponent(l1Sale.invoiceNo)}/void`, { data: { reason: "L1 blocked" } })).status()).toBe(403);

    await loginApi(request, { pin: "000000" });
    await request.post("/api/bos-admin", {
      data: { action: "update_role_permissions", roleId: l1Role.id, permissions: { VOID_BILL: true } },
    });
    await loginApi(request, { pin: "111111" });
    expect((await request.post(`/api/bills/${encodeURIComponent(l1Sale.invoiceNo)}/void`, { data: { reason: "L1 granted" } })).status()).toBe(200);
    await loginApi(request, { pin: "000000" });
    await request.post("/api/bos-admin", {
      data: { action: "update_role_permissions", roleId: l1Role.id, permissions: { VOID_BILL: false } },
    });

    // 6. Coupon validate + redeem + prevent double redemption
    const genCpn = (await (await request.post("/api/erun-maint", {
      data: { action: "generate_coupons", prefix: "WIRE", count: 1, title: "Wiring Test $50", faceValueHkd: 50, minSpendHkd: 100, expiryDate: "2027-12-31" },
    })).json()) as { generated: Array<{ code: string }> };
    const code = genCpn.generated[0]!.code;
    const valOk = await request.get(`/api/erun-maint?section=validate_coupon&code=${encodeURIComponent(code)}&subtotal=113`);
    expect(valOk.status()).toBe(200);
    const valLow = await request.get(`/api/erun-maint?section=validate_coupon&code=${encodeURIComponent(code)}&subtotal=50`);
    expect(valLow.status()).toBe(422);

    const redeemBill = await request.post("/api/bills", {
      data: {
        clientIdempotencyKey: `e2e-cpn-${Date.now()}`,
        docType: "RETAIL_SALE",
        couponCode: code,
        lines: [{ sku: "210810", nameZh: "CD", categoryC1: 0, quantity: 1, unitPriceHkd: 113, lineDiscountAmountHkd: 50 }],
        initialPayments: [{ clientIdempotencyKey: `e2e-cpnp-${Date.now()}`, tenderCode: "CASH", amountHkd: 63 }],
      },
    });
    expect(redeemBill.status()).toBe(201);
    expect(((await redeemBill.json()) as { netAmountHkd: number }).netAmountHkd).toBe(63);

    const valDouble = await request.get(`/api/erun-maint?section=validate_coupon&code=${encodeURIComponent(code)}&subtotal=113`);
    expect(valDouble.status()).toBe(422);
  });

  test("Harp Inventory Customer Info: Held harp order promoted on deposit populates customerName & customerTel, and void clears them", async ({
    request,
  }) => {
    await loginApi(request, { pin: "000000" });
    const sn = `E2E-HARP-${Date.now()}`;

    // 1. Add an IN_STOCK harp inventory item
    const createHarpRes = await request.post("/api/harps", {
      data: {
        kind: "inventory_upsert",
        sku: "HCSVL141",
        brand: "Salvi",
        model: "M2",
        serialNo: sn,
        color: "Mahogany",
        inventoryStatus: "IN_STOCK",
        location: "Centre / Warehouse",
      },
    });
    expect(createHarpRes.status()).toBe(201);

    // 2. Create a new customer with name & phone
    const custRes = await request.post("/api/customers", {
      data: {
        nameZh: "測試豎琴客戶",
        nameEn: "E2E Harp Client",
        phone: "91112222",
      },
    });
    expect(custRes.status()).toBe(201);
    const cust = (await custRes.json()) as { id: number; legacyId: string };

    // 3. Create a HELD retail sale with that harp S/N and customer
    const heldRes = await request.post("/api/bills", {
      data: {
        clientIdempotencyKey: `e2e-harp-held-${Date.now()}`,
        docType: "RETAIL_SALE",
        status: "held",
        customerId: cust.id,
        lines: [
          {
            sku: "HCSVL141",
            nameZh: "Salvi M2",
            categoryC1: 0,
            quantity: 1,
            unitPriceHkd: 100000,
            serialNo: sn,
          },
        ],
        initialPayments: [],
      },
    });
    expect(heldRes.status()).toBe(201);
    const heldBill = (await heldRes.json()) as { invoiceNo: string };

    // 4. Promote the held bill with a partial deposit via /api/invoices/[invoiceNo]/payments
    const settleRes = await request.post(`/api/invoices/${encodeURIComponent(heldBill.invoiceNo)}/payments`, {
      data: {
        clientIdempotencyKey: `e2e-harp-dep-${Date.now()}`,
        tenderCode: "BANK_XFER",
        amountHkd: 10000,
        remarks: "Deposit",
      },
    });
    expect(settleRes.status()).toBe(200);

    // 5. Harplist inventory screen MUST display customerName (with legacyId) and customerTel
    const invRes = await request.get(`/api/harps?tab=list&q=${encodeURIComponent(sn)}`);
    expect(invRes.status()).toBe(200);
    const invBody = (await invRes.json()) as {
      items: Array<{
        serialNo: string;
        inventoryStatus: string;
        hInvoiceNo: string;
        customerId: number | null;
        customerName: string;
        customerTel: string;
      }>;
    };
    const row = invBody.items.find((r) => r.serialNo === sn);
    expect(row).toBeDefined();
    expect(row?.inventoryStatus).toBe("SOLD_PENDING_DELIVERY");
    expect(row?.hInvoiceNo).toBe(heldBill.invoiceNo);
    expect(row?.customerId).toBe(cust.id);
    expect(row?.customerName).toContain("E2E Harp Client");
    expect(row?.customerName).toContain(cust.legacyId);
    expect(row?.customerTel).toBe("91112222");

    // 6. Voiding the bill returns harp to IN_STOCK and clears customer info
    const voidRes = await request.post(`/api/bills/${encodeURIComponent(heldBill.invoiceNo)}/void`, {
      data: { reason: "E2E cleanup test" },
    });
    expect(voidRes.status()).toBe(200);

    const invAfterVoid = (await (await request.get(`/api/harps?tab=list&q=${encodeURIComponent(sn)}`)).json()) as {
      items: Array<{
        serialNo: string;
        inventoryStatus: string;
        hInvoiceNo: string;
        customerId: number | null;
        customerName: string;
        customerTel: string;
      }>;
    };
    const cleared = invAfterVoid.items.find((r) => r.serialNo === sn);
    expect(cleared?.inventoryStatus).toBe("IN_STOCK");
    expect(cleared?.hInvoiceNo).toBe("");
    expect(cleared?.customerId).toBeNull();
    expect(cleared?.customerName).toBe("");
    expect(cleared?.customerTel).toBe("");
  });

  test("Google Contacts OAuth 2 routes: start redirect, state validation, & test endpoint", async ({ request }) => {
    await loginApi(request, { pin: "000000" });

    // Save temporary OAuth Client ID + Secret in app_settings
    const saveRes = await request.post("/api/settings", {
      data: {
        key: "google_contacts",
        shopId: 0,
        value: {
          enabled: true,
          accountEmail: "hk.harpcentre@gmail.com",
          clientId: "e2e-test-client.apps.googleusercontent.com",
          clientSecret: "GOCSPX-e2e-test-secret",
          refreshToken: "",
        },
      },
    });
    expect(saveRes.status()).toBe(200);

    // /api/google-contacts/oauth/start returns 307/302 redirect to Google OAuth 2 consent URL with contacts scope
    const startRes = await request.get("/api/google-contacts/oauth/start", { maxRedirects: 0 });
    expect([302, 307]).toContain(startRes.status());
    const loc = startRes.headers()["location"] ?? "";
    expect(loc).toContain("https://accounts.google.com/o/oauth2/v2/auth");
    expect(loc).toContain("client_id=e2e-test-client.apps.googleusercontent.com");
    expect(loc).toContain("access_type=offline");
    expect(loc).toContain("prompt=consent");
    expect(loc).toContain("login_hint=hk.harpcentre%40gmail.com");
    expect(loc).toContain("api%2Fgoogle-contacts%2Foauth%2Fcallback");

    // /api/google-contacts/oauth/callback rejects mismatched state cleanly (redirects back to /backoffice/settings?google_oauth=error)
    const badCbRes = await request.get("/api/google-contacts/oauth/callback?code=fake&state=wrongstate", {
      maxRedirects: 0,
    });
    expect([302, 307]).toContain(badCbRes.status());
    expect(badCbRes.headers()["location"] ?? "").toContain("/backoffice/settings?google_oauth=error");

    // /api/google-contacts/test reports unconfigured cleanly (422) when no refresh token is saved yet
    const testRes = await request.post("/api/google-contacts/test");
    expect(testRes.status()).toBe(422);
    const testBody = (await testRes.json()) as { ok: boolean; error?: string };
    expect(testBody.ok).toBe(false);
    expect(testBody.error).toContain("Client ID");
  });
});
