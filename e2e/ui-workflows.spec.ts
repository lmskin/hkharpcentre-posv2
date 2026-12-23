import fs from "node:fs";
import { test, expect, type Page } from "@playwright/test";
import type { Connection } from "mysql2/promise";
import {
  captureDbSnapshot,
  openE2eMysqlConnection,
  restoreDbSnapshot,
  temporarilyUnsealTodayForE2e,
  type DbSnapshot,
} from "./helpers/cleanup";

const BRIDGE_URL = "http://127.0.0.1:17889";
const unloadHandledPages = new WeakSet<Page>();

async function openCashierHome(page: Page) {
  if (!unloadHandledPages.has(page)) {
    unloadHandledPages.add(page);
    page.on("dialog", (dialog) => {
      if (dialog.type() === "beforeunload") {
        void dialog.accept();
      }
    });
  }
  await page.goto("/");
  await expect(page.getByPlaceholder("條碼", { exact: true })).toBeVisible();
}

async function enterBarcodeOnPos(page: Page, code: string) {
  const input = page.getByPlaceholder("條碼", { exact: true });
  await input.fill(code);
  await input.press("Enter");
}

test.describe("UI Workflows: Classic POS, AR Invoices & Back Office (Real Chrome)", () => {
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

  test("UI 1: Startup Cashier Homepage (/) without login (no portal) -> /login redirect -> Barcode/UBC -> Split Tender & Drawer Kick", async ({
    page,
  }) => {
    await openCashierHome(page);
    await expect(page.getByText("Central(1)")).toBeVisible();
    await expect(page.getByText("Morris", { exact: true })).toBeVisible();
    await expect(page.getByText("Migrated Catalog SKUs")).toHaveCount(0);
    await expect(page.getByText("1. Open POS Counter")).toHaveCount(0);

    // /login redirects back to Cashier homepage (/) when login is disabled
    await page.goto("/login");
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByPlaceholder("條碼", { exact: true })).toBeVisible();

    // Unknown barcode -> 017 modal
    await enterBarcodeOnPos(page, "NO-SUCH-999");
    await expect(page.getByRole("dialog", { name: "系統訊息 - 017" })).toBeVisible();
    await page.getByRole("dialog", { name: "系統訊息 - 017" }).getByRole("button", { name: "離開" }).click();

    // Fixed-price SKU 350104-001 -> discount triggers 026 modal
    await enterBarcodeOnPos(page, "350104-001");
    await expect(page.locator("tbody tr", { hasText: "350104-001" })).toBeVisible();
    await page.getByRole("button", { name: /項折/ }).click();
    await expect(page.getByRole("dialog", { name: "系統訊息 - 026" })).toBeVisible();
    await page.getByRole("dialog", { name: "系統訊息 - 026" }).getByRole("button", { name: "離開" }).click();
    await page.getByRole("button", { name: "取消項目" }).click();

    // UBC lookup (HCAS045 -> 930100) + Ctrl+W price enquiry (025) + 數量 + 項折 + 改價 + 重選
    await enterBarcodeOnPos(page, "HCAS045");
    await expect(page.locator("tbody tr", { hasText: "930100" })).toBeVisible();
    await page.keyboard.press("Control+w");
    await expect(page.getByRole("dialog", { name: "系統訊息 - 025" })).toBeVisible();
    await page.getByRole("dialog", { name: "系統訊息 - 025" }).getByRole("button", { name: "離開" }).click();
    await page.getByPlaceholder("條碼", { exact: true }).fill("2");
    await page.getByRole("button", { name: /數量/ }).click();
    await expect(page.locator("tbody tr", { hasText: "930100" })).toContainText("2");
    await page.getByRole("button", { name: /項折/ }).click();
    await expect(page.locator("tbody tr", { hasText: "930100" })).toContainText("5");
    await page.getByRole("button", { name: "取消項目" }).click();

    // Split Tender: 210810 x2 ($226.00) -> Cash $100 split + MasterCard $126 -> Drawer kick + Receipt preview
    await enterBarcodeOnPos(page, "210810");
    await page.getByPlaceholder("條碼", { exact: true }).fill("2");
    await page.getByRole("button", { name: /數量/ }).click();
    await page.getByRole("button", { name: /方法/ }).click();
    await page.getByRole("button", { name: /現金/ }).click();
    await page.getByPlaceholder("條碼", { exact: true }).fill("100");
    await page.getByRole("button", { name: "落訂 / 部分付款 (付款二)", exact: true }).click();
    await expect(page.getByText("HK$126.00").first()).toBeVisible();

    await page.getByRole("button", { name: "MasterCard", exact: true }).click();
    await page.getByLabel("批核碼").fill("AUTH88");
    await page.getByLabel("卡號尾四位").fill("4321");
    await page.locator('button[title="完成"]').click();

    const okDialog = page.getByRole("dialog", { name: "系統訊息 - 000" });
    await expect(okDialog).toBeVisible();
    const bridgeState = await (await fetch(`${BRIDGE_URL}/test/state`)).json();
    expect(bridgeState.drawerOpens.some((d: { reason: string }) => d.reason === "CASH_SALE")).toBe(true);

    await okDialog.getByRole("button", { name: "收據預覽" }).click();
    await page.waitForURL("**/invoices/**/print");
    await expect(page.getByText("HCCD0061")).toBeVisible();
    await expect(page.getByText("MASTERCARD")).toBeVisible();
  });

  test("UI 2: Hold/Recall (暫停單), Amend (修改), & Delivery Order (送貨 -> 提貨)", async ({ page }) => {
    await openCashierHome(page);

    // Hold bill via legacy 重選 -> fmholdbill (擱置 / 取消功能) -> 擱置本單
    await enterBarcodeOnPos(page, "210810");
    await page.locator('button[title="重選"]').click();
    const holdDlg = page.getByRole("dialog", { name: "擱置 / 取消功能" });
    await expect(holdDlg).toBeVisible();
    await holdDlg.getByRole("button", { name: "擱置本單", exact: true }).click();
    await expect(page.getByText(/暫停單 .* 已儲存/)).toBeVisible();

    // Recall held bill via 查單 [暫停單] -> 修改 -> 送貨 -> 完成
    await page.locator('button[title="查單"]').first().click();
    const queryDlg = page.getByRole("dialog", { name: "查單" });
    await expect(queryDlg).toBeVisible();
    await queryDlg.getByRole("button", { name: "暫停單" }).click();
    await expect(queryDlg.locator("tbody tr", { hasText: /R99\d{8,}/ }).first()).toBeVisible();
    await queryDlg.getByRole("button", { name: "修改" }).click();
    await expect(page.locator("tbody tr", { hasText: "210810" })).toBeVisible();

    await page.getByRole("button", { name: /送貨/ }).click();
    await page.locator('button[title="完成"]').click();
    const okDlg = page.getByRole("dialog", { name: "系統訊息 - 000" });
    await expect(okDlg).toBeVisible();
    await okDlg.getByRole("button", { name: "離開" }).click();

    // Check 查單 [未處理單] -> 提貨
    await page.locator('button[title="查單"]').first().click();
    await expect(queryDlg).toBeVisible();
    await queryDlg.getByRole("button", { name: "未處理單" }).click();
    await expect(queryDlg.locator("tbody tr", { hasText: /R99\d{8,}/ }).first()).toBeVisible();
    await queryDlg.getByRole("button", { name: "選單接收" }).click();
    await expect(queryDlg.getByText("提貨狀態：已提貨")).toBeVisible();
    await queryDlg.getByRole("button", { name: "離開" }).click();
  });

  test("UI 3: CRM Member Voucher 044 guard & Octopus 100022 Lock -> Same-Card Recovery", async ({ page }) => {
    await openCashierHome(page);

    // Select 0-point customer 2261 (Yeung Kam Yan) + add HCOS001 -> triggers 044 modal
    await page.getByRole("button", { name: /會員/ }).click();
    await page.getByPlaceholder("搜尋", { exact: false }).fill("Yeung Kam Yan");
    await page.locator("tbody tr", { hasText: "Yeung Kam Yan" }).first().click();
    await enterBarcodeOnPos(page, "HCOS001");
    await page.locator('button[title="完成"]').click();
    await expect(page.getByRole("dialog", { name: "系統訊息 - 044" })).toBeVisible();
    await page.getByRole("dialog", { name: "系統訊息 - 044" }).getByRole("button", { name: "離開" }).click();

    // Clear voucher (already selected by addItem) & deselect member
    await page.getByRole("button", { name: "取消項目" }).click();
    await page.locator("tbody tr", { hasText: "Yeung Kam Yan" }).first().click();

    // Octopus 100022 UI flow
    await enterBarcodeOnPos(page, "210810");
    await page.getByRole("button", { name: /方法/ }).click();
    await page.getByRole("button", { name: /八達通/ }).click();
    await page.getByRole("button", { name: "測試 100022" }).click();
    await expect(page.getByText(/請勿取消交易/)).toBeVisible();

    // Attempting submit while locked triggers msg 100
    await page.locator('button[title="完成"]').click();
    await expect(page.getByRole("dialog", { name: "系統訊息 - 100" })).toBeVisible();
    await page.getByRole("dialog", { name: "系統訊息 - 100" }).getByRole("button", { name: "離開" }).click();

    // Retry same card -> approved -> submit succeeds
    await page.getByRole("button", { name: "拍卡收費" }).click();
    await expect(page.getByText(/已批准：卡/)).toBeVisible();
    await page.locator('button[title="完成"]').click();
    await expect(page.getByRole("dialog", { name: "系統訊息 - 000" })).toBeVisible();
  });

  test("UI 4: Issue Invoice (付款一) -> /invoices Partial Bank Transfer & Final Cheque -> Print", async ({
    page,
  }) => {
    await openCashierHome(page);
    await enterBarcodeOnPos(page, "210810");
    await page.getByPlaceholder("條碼", { exact: true }).fill("2");
    await page.getByRole("button", { name: /數量/ }).click();
    await page.getByRole("button", { name: /方法/ }).click();
    await page.getByRole("button", { name: /付款一/ }).click();
    await page.locator('button[title="完成"]').click();

    const okDlg = page.getByRole("dialog", { name: "系統訊息 - 000" });
    await expect(okDlg).toBeVisible();
    const dlgText = await okDlg.innerText();
    const match = dlgText.match(/T23\d{8,}/);
    expect(match).not.toBeNull();
    const invoiceNo = match![0];

    await page.goto("/invoices");
    await page.getByRole("button", { name: new RegExp(invoiceNo) }).click();
    await page.locator("select").selectOption("BANK_XFER");
    await page.locator('input[type="number"]').fill("100");
    await page.getByPlaceholder(/HSBC-TT/).fill("E2E-HSBC-01");
    await page.getByRole("button", { name: "Post Settlement Payment" }).click();
    await expect(page.getByText(/Status: PARTIAL/)).toBeVisible();

    await page.locator("select").selectOption("CHEQUE");
    await page.locator('input[type="number"]').fill("126");
    await page.getByPlaceholder(/HSBC-TT/).fill("E2E-CHQ-02");
    await page.getByRole("button", { name: "Post Settlement Payment" }).click();
    await expect(page.getByText(/Status: PAID/)).toBeVisible();

    await page.goto(`/invoices/${encodeURIComponent(invoiceNo)}/print`);
    await expect(page.getByText(invoiceNo).first()).toBeVisible();
    await expect(page.getByText(/E2E-HSBC-01/)).toBeVisible();
    await expect(page.getByText(/E2E-CHQ-02/)).toBeVisible();
  });

  test("UI 5: POS Modals (其他交易, 存貨+盤點+Excel, 收銀員, 經理 Reports+Excel) & Back Office Pages", async ({
    page,
  }) => {
    await openCashierHome(page);

    // 1. 其他交易 (legacy VMXact1 menu: 離開, 到貨, 退貨, 轉出, 報銷, 調整, Petty Cash -> open panel -> 轉入)
    await page.getByRole("button", { name: /其他交易/ }).click();
    for (const lbl of ["到貨", "退貨", "轉出", "報銷", "調整", "Petty Cash"]) {
      await expect(page.getByRole("button", { name: lbl, exact: true })).toBeVisible();
    }
    await page.getByRole("button", { name: "轉出", exact: true }).click();
    const officeDlg = page.getByRole("dialog", { name: "其他交易" });
    await expect(officeDlg).toBeVisible();
    await officeDlg.getByRole("button", { name: "轉入", exact: true }).click();
    await officeDlg.getByPlaceholder("搜尋條碼 / 貨品").fill("210810");
    await officeDlg.locator("button", { hasText: "210810" }).first().click();
    await officeDlg.getByRole("button", { name: "完成" }).click();
    await expect(officeDlg.getByText(/已完成並落庫/)).toBeVisible();
    await officeDlg.getByRole("button", { name: "離開" }).click();

    // 2. 存貨 -> 1,983 items, Excel export, movement modal, 盤點模式
    await page.locator('button[title="存貨"]').click();
    const stockDlg = page.getByRole("dialog", { name: "存貨" });
    await expect(stockDlg).toContainText("共 1984 項");
    const [stockDl] = await Promise.all([
      page.waitForEvent("download"),
      stockDlg.getByRole("button", { name: "產生 Excel", exact: true }).first().click(),
    ]);
    expect(stockDl.suggestedFilename()).toBe("stock-balances.xlsx");
    const stockDlPath = await stockDl.path();
    expect(stockDlPath).toBeTruthy();
    const stockBytes = fs.readFileSync(stockDlPath!);
    expect(stockBytes[0]).toBe(0x50);
    expect(stockBytes[1]).toBe(0x4b);
    await stockDlg.locator("tbody tr", { hasText: "210810" }).first().click();
    const movDlg = page.getByRole("dialog", { name: "存貨異動明細" });
    await expect(movDlg).toBeVisible();
    await movDlg.getByRole("button", { name: "關閉" }).click();
    await stockDlg.getByRole("button", { name: "輸入點存" }).click();
    await stockDlg.locator("tbody tr", { hasText: "210810" }).first().locator('input[type="number"]').fill("5");
    await stockDlg.getByRole("button", { name: "確認盤點 (XC=93)" }).click();
    await expect(stockDlg.getByText(/已完成 1 項盤點更新/)).toBeVisible();
    await stockDlg.getByRole("button", { name: "離開" }).click();

    // 3. 收銀員 (VMCash1: 離開, 銀頭, 開柜, 轉更/日結, 上數落價) & 經理 (VMMgr1: 離開, 印表機設定, 維修, 更改密碼)
    await page.locator('button[title="收銀員"]').click();
    await page.getByRole("button", { name: "開柜", exact: true }).click();
    await expect(page.getByText("錢柜已開啟（No Sale）")).toBeVisible();
    await page.getByRole("button", { name: "銀頭", exact: true }).click();
    const floatDlg = page.getByRole("dialog", { name: "銀頭設定" });
    await floatDlg.locator('input[type="number"]').fill("1800");
    await floatDlg.getByRole("button", { name: "儲存" }).click();
    await expect(page.getByText("今日銀頭已設定為 HK$1,800.00")).toBeVisible();
    await page.locator('button[title="經理"]').click();
    await page.getByRole("button", { name: "印表機設定", exact: true }).click();
    const prtDlg = page.getByRole("dialog", { name: "印表機設定" });
    await prtDlg.getByRole("button", { name: "套用", exact: true }).click();
    await expect(prtDlg.getByText("印表機設定已儲存")).toBeVisible();
    await prtDlg.getByRole("button", { name: "離開" }).click();

    // 4. 營業數據 (VMBData1) -> 時飛 inline + tabular 時報 Excel export
    await page.locator('button[title="營業數據"]').click();
    await page.getByRole("button", { name: "時飛", exact: true }).click();
    await expect(page.getByText("總銷售收入")).toBeVisible();
    await page.getByRole("button", { name: "報表圖示" }).click();
    const repDlg = page.getByRole("dialog", { name: "時報" });
    await expect(repDlg).toBeVisible();
    const [repDl] = await Promise.all([
      page.waitForEvent("download"),
      repDlg.getByRole("button", { name: "匯出 Excel" }).click(),
    ]);
    expect(repDl.suggestedFilename()).toMatch(/^hourly-.*\.xlsx$/);
    const repDlPath = await repDl.path();
    expect(repDlPath).toBeTruthy();
    const repBytes = fs.readFileSync(repDlPath!);
    expect(repBytes[0]).toBe(0x50);
    expect(repBytes[1]).toBe(0x4b);
    await repDlg.getByRole("button", { name: "離開" }).click();
    await page.locator('button[title="零售"]').click();

    // 5. Back Office pages
    await page.goto("/backoffice/customers");
    await expect(page.getByText("CRM Customers & Bonus Points")).toBeVisible();
    await page.locator("tbody tr").first().click();
    await expect(page.getByText("Recent Point Ledger")).toBeVisible();

    await page.goto("/backoffice/products");
    await expect(page.getByText("Catalog Masters")).toBeVisible();

    await page.goto("/backoffice/reports");
    await expect(page.getByText(/報表中心/)).toBeVisible();
    await expect(page.getByText(/Hong Kong Harp Centre POS v2 報表/)).toBeVisible();

    await page.goto("/backoffice/settings");
    await expect(page.getByText("Invoice & Terminal Settings")).toBeVisible();

    await page.goto("/backoffice/day-end");
    await page.locator('input[type="date"]').fill("2099-12-31");
    await page.getByRole("button", { name: "重新計算" }).click();
    await expect(page.getByText("開櫃銀頭")).toBeVisible();
  });

  test("UI 6: Open-Price 改價, Salesperson/Promo Presets, Offline Outbox Replay, Enhanced 查單, Manager 營業統計, Suppliers, Barcode Label & 80mm/A4 Print", async ({
    page,
  }) => {
    await openCashierHome(page);

    // 1. Open-price SKU HCHP69 ($0.00 -> 38000 via 改價) + fixed-price 350104-001 -> 026 modal
    await enterBarcodeOnPos(page, "HCHP69");
    await expect(page.locator("tbody tr", { hasText: "HCHP69" })).toBeVisible();
    await page.getByPlaceholder("條碼", { exact: true }).fill("38000");
    await page.getByRole("button", { name: /改價/ }).click();
    await expect(page.locator("tbody tr", { hasText: "HCHP69" })).toContainText("HK$38,000.00");
    await page.getByRole("button", { name: "取消項目" }).click();

    await enterBarcodeOnPos(page, "350104-001");
    await page.getByPlaceholder("條碼", { exact: true }).fill("200");
    await page.getByRole("button", { name: /改價/ }).click();
    await expect(page.getByRole("dialog", { name: "系統訊息 - 026" })).toBeVisible();
    await page.getByRole("dialog", { name: "系統訊息 - 026" }).getByRole("button", { name: "離開" }).click();
    await page.getByRole("button", { name: "取消項目" }).click();

    // 2. Select salesperson in 職員 panel & apply VIP 9折 (10%) preset in 優惠 panel
    await enterBarcodeOnPos(page, "210810");
    await page.getByRole("button", { name: /職員/ }).click();
    await expect(page.locator("tbody tr", { hasText: "101" }).first()).toBeVisible();
    await page.locator("tbody tr", { hasText: "101" }).first().click();
    await expect(page.getByText(/銷售員：/)).toBeVisible();

    await page.getByRole("button", { name: /優惠/ }).click();
    await page.getByRole("button", { name: "VIP 9折 (10%)" }).click();
    await expect(page.locator("tbody tr", { hasText: "210810" })).toContainText("HK$101.70");

    // 3. Offline Outbox queue (abort /api/bills -> 999 -> unroute -> 離線單據重送 (1))
    await page.route("**/api/bills", (route) => route.abort("failed"));
    await page.locator('button[title="完成"]').click();
    await expect(page.getByRole("dialog", { name: "系統訊息 - 999" })).toBeVisible();
    await page.getByRole("dialog", { name: "系統訊息 - 999" }).getByRole("button", { name: "離開" }).click();
    await page.unroute("**/api/bills");

    await page.locator('button[title="收銀員"]').click();
    await page.getByRole("button", { name: /離線單據重送 \(1\)/ }).click();
    await expect(page.getByText("已重送 1 筆離線單據，剩餘 0 筆")).toBeVisible();

    // 4. Enhanced 查單: search VIP, filter 完成單, void with 客人取消 preset -> filter 取消單
    await page.locator('button[title="查單"]').first().click();
    const queryDlg = page.getByRole("dialog", { name: "查單" });
    await expect(queryDlg).toBeVisible();
    await queryDlg.getByRole("button", { name: "搜尋", exact: true }).click();
    await queryDlg.getByPlaceholder("搜尋單號 / 會員 / 電話").fill("VIP");
    await queryDlg.getByRole("button", { name: "執行搜尋" }).click();
    await queryDlg.getByRole("button", { name: "返回", exact: true }).click();
    await queryDlg.getByRole("button", { name: "完成單", exact: true }).click();
    await expect(queryDlg.locator("tbody tr", { hasText: /R99\d{8,}/ }).first()).toBeVisible();

    await queryDlg.getByRole("button", { name: "取消", exact: true }).click();
    await queryDlg.getByRole("button", { name: "客人取消", exact: true }).click();
    await queryDlg.getByRole("button", { name: "確定取消單" }).click();
    await queryDlg.getByRole("button", { name: "取消單", exact: true }).click();
    await expect(queryDlg.locator("tbody tr", { hasText: "已取消" }).first()).toBeVisible();
    await queryDlg.getByRole("button", { name: "離開" }).click();

    // 5. 營業數據 -> 歷史數據 -> 職員統計 (inline stats + ManagerStatsReport modal) + Excel export
    await page.locator('button[title="營業數據"]').click();
    await page.getByRole("button", { name: "歷史數據", exact: true }).click();
    await page.getByRole("button", { name: "職員統計", exact: true }).click();
    await expect(page.getByText("職員統計 - 本店")).toBeVisible();
    await page.getByRole("button", { name: "明細表", exact: true }).click();
    const statsDlg = page.getByRole("dialog", { name: "營業統計" });
    await expect(statsDlg).toBeVisible();
    await statsDlg.getByRole("button", { name: "職員統計" }).click();
    await statsDlg.getByRole("button", { name: "交易及損耗紀錄" }).click();
    const [statsDl] = await Promise.all([
      page.waitForEvent("download"),
      statsDlg.getByRole("button", { name: "匯出 Excel" }).click(),
    ]);
    expect(statsDl.suggestedFilename()).toMatch(/^stats-.*\.xlsx$/);
    const statsDlPath = await statsDl.path();
    expect(statsDlPath).toBeTruthy();
    const statsBytes = fs.readFileSync(statsDlPath!);
    expect(statsBytes[0]).toBe(0x50);
    expect(statsBytes[1]).toBe(0x4b);
    await statsDlg.getByRole("button", { name: "離開" }).click();
    await page.locator('button[title="零售"]').click();

    // 6. 其他交易 -> 到貨 -> select migrated supplier -> post
    await page.getByRole("button", { name: /其他交易/ }).click();
    await page.getByRole("button", { name: "到貨", exact: true }).click();
    const officeDlg = page.getByRole("dialog", { name: "其他交易" });
    await expect(officeDlg).toBeVisible();
    await expect(officeDlg.locator('select[aria-label="供應商"] option')).not.toHaveCount(1);
    await officeDlg.getByLabel("供應商", { exact: true }).selectOption({ index: 1 });
    await officeDlg.getByPlaceholder("搜尋條碼 / 貨品").fill("210810");
    await officeDlg.locator("button", { hasText: "210810" }).first().click();
    await officeDlg.getByRole("button", { name: "完成" }).click();
    await expect(officeDlg.getByText(/已完成並落庫/)).toBeVisible();
    await officeDlg.getByRole("button", { name: "離開" }).click();

    // 7. Back Office pagination, barcode label preview, cardNo update, suppliers page & 80mm/A4 print toggle
    await page.goto("/backoffice/products");
    await expect(page.getByText(/Page 1\//)).toBeVisible();
    await page.getByRole("button", { name: "Next" }).click();
    await expect(page.getByText(/Page 2\//)).toBeVisible();
    await page.locator("tbody tr").first().click();
    await page.getByRole("button", { name: /列印條碼標籤/ }).click();
    await expect(page.getByRole("dialog", { name: "條碼標籤預覽" })).toContainText("HK HARP CENTRE");

    await page.goto("/backoffice/customers");
    await expect(page.getByText(/Page 1\//)).toBeVisible();
    await page.getByRole("button", { name: "Next" }).click();
    await expect(page.getByText(/Page 2\//)).toBeVisible();
    await page.getByPlaceholder(/Search ID, card/).fill("Yeung Kam Yan");
    await page.locator("tbody tr", { hasText: "2261" }).first().click();
    await page.getByPlaceholder("e.g. RWC-0001").fill("E2E-UI-CARD-9");
    await page.getByRole("button", { name: "Update Customer" }).click();
    await expect(page.getByText("Updated customer 2261")).toBeVisible();
    await page.getByPlaceholder(/Search ID, card/).fill("E2E-UI-CARD-9");
    await expect(page.locator("tbody tr", { hasText: "2261" }).first()).toBeVisible();

    await page.goto("/backoffice/suppliers");
    await expect(page.getByText("Total 76 suppliers")).toBeVisible();

    await page.goto("/invoices");
    await page.getByRole("button", { name: "All", exact: true }).click();
    await page.getByRole("link", { name: "Print" }).first().click();
    await page.waitForURL("**/invoices/**/print");
    await page.getByRole("button", { name: "80mm Thermal Receipt" }).click();
    await expect(page.getByText(/歡迎再次光臨/)).toBeVisible();
    await page.getByRole("button", { name: "A4 Formal Invoice" }).click();
    await expect(page.getByText("Bank Name: Hang Seng Bank LTD")).toBeVisible();
    await expect(page.getByText("Whatsapp: 9438 9605")).toBeVisible();
  });

  test("UI 7: Legacy Report Center (ReportG / BOSMaint) via POS 營業數據 & /backoffice/reports", async ({
    page,
  }) => {
    await openCashierHome(page);

    // 1. Top toolbar 營業數據 opens in-place VMBData1 menu -> 報表中心 modal in POS without leaving /
    await page.locator('button[title="營業數據"]').click();
    for (const lbl of ["離開", "時飛", "項飛", "歷史數據", "報表中心"]) {
      await expect(page.getByRole("button", { name: lbl, exact: true })).toBeVisible();
    }
    await page.getByRole("button", { name: "報表中心", exact: true }).click();
    const centerDlg = page.getByRole("dialog", { name: "報表中心" });
    await expect(centerDlg).toBeVisible();
    await expect(centerDlg.getByText(/編印 Printed:/)).toBeVisible();
    await expect(centerDlg.getByText(/Hong Kong Harp Centre POS v2 報表/)).toBeVisible();

    // Switch through all legacy report tabs inside the ReportG workbench
    for (const tabName of [
      "每日時飛 (時報)",
      "每日交更埋數",
      "項目銷售 (項報)",
      "歷史營業及月計",
      "10403 成本報表",
      "10405 存貨價值/呆貨",
      "10407 存貨變動",
      "查單/收款/AR帳齡",
      "其他交易及盤點",
      "會員/職員/供應商/日誌",
    ]) {
      await centerDlg.getByRole("button", { name: tabName, exact: true }).click();
      await expect(centerDlg.getByText(/總計|AR 帳齡|盤點紀錄|活動日誌/).first()).toBeVisible();
    }

    await centerDlg.getByRole("button", { name: "離開" }).click();
    await expect(centerDlg).not.toBeVisible();

    // 2. Back Office /backoffice/reports hosts full legacy workbench (11 Excel reports + 6 Day-End reports + Excel exports, zero CSV)
    await page.goto("/backoffice/reports");
    await expect(page.getByRole("button", { name: "匯出 Excel (.xlsx)", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: /CSV/i })).toHaveCount(0);
    await expect(page.getByText("欄標題:  付款方法")).toBeVisible();

    const [xlsxDl] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("button", { name: "匯出 Excel (.xlsx)", exact: true }).click(),
    ]);
    expect(xlsxDl.suggestedFilename()).toBe("Daily Payment.xlsx");

    await page.getByRole("button", { name: /Deposit Report/ }).click();
    await expect(page.getByText(/Column:\s+List Detail/)).toBeVisible();

    await page.getByRole("button", { name: "每日埋數報表 (6份)", exact: true }).click();
    await expect(page.getByText("簡單日結報表").first()).toBeVisible();
    await expect(page.getByText("清機日結(M1S)").first()).toBeVisible();
    await expect(page.getByText("(以提貨日計)").first()).toBeVisible();
    const [packDl] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("button", { name: "匯出 Excel (.xlsx)", exact: true }).click(),
    ]);
    expect(packDl.suggestedFilename()).toMatch(/^day-end-pack-.*\.xlsx$/);
    const packDlPath = await packDl.path();
    expect(packDlPath).toBeTruthy();
    const packBytes = fs.readFileSync(packDlPath!);
    expect(packBytes[0]).toBe(0x50);
    expect(packBytes[1]).toBe(0x4b);

    await page.getByRole("button", { name: "10403 成本報表", exact: true }).click();
    await expect(page.getByText("原價銷售額 SalesRSP")).toBeVisible();
    await expect(page.getByText("平均成本 CostAV")).toBeVisible();
    const [costDl] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("button", { name: "匯出 Excel" }).click(),
    ]);
    expect(costDl.suggestedFilename()).toMatch(/^bos-cost-10403-.*\.xlsx$/);
    const costDlPath = await costDl.path();
    expect(costDlPath).toBeTruthy();
    const costBytes = fs.readFileSync(costDlPath!);
    expect(costBytes[0]).toBe(0x50);
    expect(costBytes[1]).toBe(0x4b);

    // 3. Back Office /backoffice/day-end also opens the 6-report Day-End Pack dialog
    await page.goto("/backoffice/day-end");
    await page.getByRole("button", { name: "每日埋數報表 (6份)", exact: true }).click();
    const packDlg = page.getByRole("dialog", { name: "每日埋數報表 (6份)" });
    await expect(packDlg).toBeVisible();
    await expect(packDlg.getByText("簡單日結報表").first()).toBeVisible();
    await packDlg.getByRole("button", { name: "離開", exact: true }).click();
    await expect(packDlg).not.toBeVisible();
  });

  test("UI 8: Autocomplete attributes & live autosuggestions across Cashier (/), AR Invoices, & Back Office", async ({
    page,
  }) => {
    await openCashierHome(page);

    // 1. Cashier / 職員 panel: autoComplete & live staff_login suggestions with ArrowDown + Enter pick
    await page.getByRole("button", { name: /職員/ }).click();
    const staffSearch = page.getByPlaceholder("搜尋職員…");
    await expect(staffSearch).toHaveAttribute("autocomplete", "on");
    await staffSearch.click();
    await staffSearch.fill("10");
    const staffListbox = page.getByRole("listbox");
    await expect(staffListbox).toBeVisible();
    await expect(staffListbox.getByRole("option", { name: /101/ }).first()).toBeVisible();
    await staffSearch.press("ArrowDown");
    await staffSearch.press("Enter");
    await expect(staffSearch).toHaveValue("101");

    // 2. Cashier /: Item1 & Item2 expose autoComplete, live product suggestions, & Enter/selection cart + right-panel display
    const posSearch = page.getByPlaceholder("貨品編號 / 名稱");
    await expect(posSearch).toHaveAttribute("autocomplete", "on");
    await posSearch.click();
    await posSearch.fill("210810");
    const posListbox = page.getByRole("listbox");
    await expect(posListbox).toBeVisible();
    await posListbox.getByRole("option", { name: /210810/ }).first().click();
    await expect(posSearch).toHaveValue("210810");
    await expect(page.locator("tbody tr", { hasText: "210810" }).first()).toBeVisible();

    // Item2 pressing Enter directly on UBC/code adds item to cart
    await posSearch.fill("HCAS045");
    await posSearch.press("Enter");
    await expect(page.locator("tbody tr", { hasText: "930100" }).first()).toBeVisible();

    // Item1 pressing Enter on keyword opens right-hand 貨品 list, and ArrowDown + Enter on Item1 suggestion adds item
    const item1Input = page.getByPlaceholder("條碼", { exact: true });
    await item1Input.fill("Pedal");
    await item1Input.press("Enter");
    await expect(page.getByText(/找到 \d+ 項符合「Pedal」的貨品/)).toBeVisible();
    await expect(page.getByText(/貨品 \[\d+\/\d+\]/)).toBeVisible();
    await item1Input.click();
    await item1Input.fill("350104");
    await expect(page.getByRole("listbox")).toBeVisible();
    await item1Input.press("ArrowDown");
    await item1Input.press("Enter");
    await expect(page.locator("tbody tr", { hasText: "350104" }).first()).toBeVisible();

    // 3. /invoices: invoice search & HK bank ref suggestions
    await page.goto("/invoices");
    await expect(page.locator('input[name="invoiceSearch"]')).toHaveAttribute("autocomplete", "on");
    const refInput = page.locator('input[name="referenceNo"]');
    if ((await refInput.count()) > 0) {
      await expect(refInput).toHaveAttribute("autocomplete", "on");
      await refInput.click();
      await refInput.fill("HSBC");
      await expect(page.getByRole("listbox")).toContainText("HSBC-TT-");
    }

    // 4. /backoffice/customers: email domain autosuggestion & autocomplete="email"
    await page.goto("/backoffice/customers");
    const emailInput = page.locator('input[name="customerEmail"]');
    await expect(emailInput).toHaveAttribute("autocomplete", "email");
    await emailInput.click();
    await emailInput.fill("alice");
    const emailList = page.getByRole("listbox");
    await expect(emailList).toBeVisible();
    await emailList.getByRole("option", { name: /alice@gmail\.com/ }).click();
    await expect(emailInput).toHaveValue("alice@gmail.com");

    // 5. /backoffice/settings: bank preset & textarea template autosuggestion
    await page.goto("/backoffice/settings");
    await expect(page.locator('form[data-loaded="true"]')).toBeVisible();
    const bankInput = page.locator('input[name="bankName"]');
    await expect(bankInput).toHaveAttribute("autocomplete", "on");
    await bankInput.click();
    await bankInput.fill("HSBC");
    await expect(page.getByRole("listbox").getByRole("option", { name: /HSBC Hong Kong/ })).toBeVisible();
    await page.getByRole("listbox").getByRole("option", { name: /HSBC Hong Kong/ }).click();
    await expect(bankInput).toHaveValue("HSBC Hong Kong");

    const noteArea = page.locator('textarea[name="paymentTermsNote"]');
    await expect(noteArea).toHaveAttribute("autocomplete", "on");
    await noteArea.click();
    await noteArea.fill("");
    await expect(page.getByRole("listbox")).toBeVisible();
    await noteArea.press("ArrowDown");
    await noteArea.press("Enter");
    await expect(noteArea).not.toHaveValue("");
  });

  test("UI 9: All-Screens & All-Modals Live Remote MySQL Connectivity Sweep", async ({ page }) => {
    const pageErrors: string[] = [];
    const apiErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));
    page.on("response", (res) => {
      if (res.status() >= 400 && !res.url().includes("favicon.ico")) {
        apiErrors.push(`${res.status()} ${res.url()}`);
      }
    });

    // 1. Confirm backend is connected to remote Percona MySQL 8.4 (40 tables, 1983+ SKUs, 58112+ bills)
    const healthRes = await page.request.get("/api/health");
    expect(healthRes.status()).toBe(200);
    const health = (await healthRes.json()) as {
      ok: boolean;
      mysql: { connected: boolean; mysqlVersion: string; tableCount: number; productCount: number; billCount: number };
    };
    expect(health.ok).toBe(true);
    expect(health.mysql.connected).toBe(true);
    expect(health.mysql.mysqlVersion).toContain("8.4");
    expect(health.mysql.tableCount).toBe(42);
    expect(health.mysql.productCount).toBeGreaterThanOrEqual(1983);
    expect(health.mysql.billCount).toBeGreaterThanOrEqual(58112);

    // 2. Startup Cashier (/): legacy toolbar, keypad, & every right panel backed by live remote MySQL
    await openCashierHome(page);
    await expect(page.getByText("Central(1)")).toBeVisible();
    await expect(page.getByText("Morris", { exact: true })).toBeVisible();
    await expect(page.getByText("POS v2", { exact: true })).toBeVisible();
    await expect(page.getByLabel("介面語言")).toHaveCount(0);

    // Keypad "-" button appends hyphen & "C" clears buffer
    await page.getByRole("button", { name: "-", exact: true }).click();
    await expect(page.getByPlaceholder("條碼", { exact: true })).toHaveValue("-");
    await page.getByRole("button", { name: "C", exact: true }).click();
    await expect(page.getByPlaceholder("條碼", { exact: true })).toHaveValue("");

    // Right panels: 按鈕 shows ALL 17 retail Category1 groups (excluding PAYOUT) on a single page without pagination
    await page.locator('button[title="按鈕"]').click();
    await expect(page.getByRole("button", { name: "下一頁分類" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "上一頁分類" })).toHaveCount(0);
    for (const catName of [
      "BOW BRAND PEDAL GUT",
      "Burgundy",
      "Pedal Nylon",
      "Silkgut",
      "Lever Gut",
      "Lever Wire",
      "Pedal Wire",
      "OTHERS",
      "SILKGUT COPPER",
      "BIO LEVER",
      "BIO PEDAL",
      "GUT GOLD",
      "BioNylon",
      "SIPARIO PEDAL WIRE",
      "SIPARIO LEVER GUT",
      "SIPARIO LEVER WIRE",
      "Sipario Silkgut",
    ]) {
      await expect(page.getByRole("button", { name: catName, exact: true })).toBeVisible();
    }
    await expect(page.getByRole("button", { name: "PAYOUT", exact: true })).toHaveCount(0);
    for (const tabLbl of ["Top", "1st", "2nd", "3rd", "4th", "5th"]) {
      await expect(page.getByRole("button", { name: tabLbl, exact: true })).toBeVisible();
    }
    await expect(page.getByRole("button", { name: /Top Octave G - No\. 00/ })).toBeVisible();
    await page.getByRole("button", { name: "返回", exact: true }).click();

    await page.locator('button[title="貨品"]').click();
    await expect(page.getByText(/貨品 \[1\//)).toBeVisible();
    await page.getByRole("button", { name: "下一頁", exact: true }).click();
    await expect(page.getByText("貨品 [13/1984]")).toBeVisible();

    await page.locator('button[title="會員"]').click();
    await expect(page.getByText(/會員 \[1\//)).toBeVisible();
    await page.getByRole("button", { name: "下一頁", exact: true }).click();
    await expect(page.getByText(/會員 \[13\/\d+\]/)).toBeVisible();

    await page.locator('button[title="職員"]').click();
    await expect(page.getByText("職員 [1/8]")).toBeVisible();

    await page.locator('button[title="優惠"]').click();
    await expect(page.getByText(/本單賺取積分/)).toBeVisible();

    await page.locator('button[title="資訊"]').first().click();
    await expect(page.getByText("分店：Central(1)")).toBeVisible();

    await page.locator('button[title="支援"]').click();
    await expect(page.getByRole("button", { name: "系統支援" })).toBeVisible();

    // Modals on / (查單, 營業數據->項飛, 營業數據->歷史數據->本月生意, 經理->更改密碼)
    await page.locator('button[title="查單"]').first().click();
    const qDlg = page.getByRole("dialog", { name: "查單" });
    await expect(qDlg).toBeVisible();
    await qDlg.getByRole("button", { name: "最後30單", exact: true }).click();
    await expect(qDlg.locator("tbody tr").first()).toBeVisible();
    await qDlg.getByRole("button", { name: "離開" }).click();

    await page.locator('button[title="營業數據"]').click();
    await page.getByRole("button", { name: "項飛", exact: true }).click();
    await expect(page.getByText("銷售數量")).toBeVisible();
    await page.getByRole("button", { name: "報表圖示" }).click();
    const itemDlg = page.getByRole("dialog", { name: "項報" });
    await expect(itemDlg).toBeVisible();
    await expect(itemDlg.getByText(/編印 Printed:/)).toBeVisible();
    await itemDlg.getByRole("button", { name: "離開" }).click();
    await page.locator('button[title="零售"]').click();

    await page.locator('button[title="營業數據"]').click();
    await page.getByRole("button", { name: "歷史數據", exact: true }).click();
    await page.getByRole("button", { name: "本月生意", exact: true }).click();
    await expect(page.getByText("每月營業額")).toBeVisible();
    await page.getByRole("button", { name: "報表圖示" }).click();
    const histDlg = page.getByRole("dialog", { name: "歷史數據" });
    await expect(histDlg).toBeVisible();
    await expect(histDlg.getByText(/編印 Printed:/)).toBeVisible();
    await histDlg.getByRole("button", { name: "離開" }).click();
    await page.locator('button[title="零售"]').click();

    await page.locator('button[title="經理"]').click();
    await page.getByRole("button", { name: "更改密碼", exact: true }).click();
    const pwdDlg = page.getByRole("dialog", { name: "更改密碼" });
    await expect(pwdDlg).toBeVisible();
    await pwdDlg.getByRole("button", { name: "取消" }).click();

    // 3. /pos alias & /login -> / redirect
    await page.goto("/pos");
    await expect(page.getByPlaceholder("條碼", { exact: true })).toBeVisible();
    await expect(page.getByText("Central(1)")).toBeVisible();

    await page.goto("/login");
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByPlaceholder("條碼", { exact: true })).toBeVisible();

    // 4. /invoices & /invoices/[invoiceNo]/print
    await page.goto("/invoices");
    await page.getByRole("button", { name: "All", exact: true }).click();
    await expect(page.getByRole("link", { name: "Print" }).first()).toBeVisible();
    await page.getByRole("link", { name: "Print" }).first().click();
    await page.waitForURL("**/invoices/**/print");
    await expect(page.getByRole("button", { name: "80mm Thermal Receipt" })).toBeVisible();
    await expect(page.getByRole("button", { name: "A4 Formal Invoice" })).toBeVisible();

    // 5. All 8 /backoffice/* routes
    await page.goto("/backoffice/products");
    await expect(page.getByText("Catalog Masters")).toBeVisible();
    await expect(page.getByText(/Page 1\//)).toBeVisible();

    await page.goto("/backoffice/customers");
    await expect(page.getByText("CRM Customers & Bonus Points")).toBeVisible();
    await expect(page.getByText(/Page 1\//)).toBeVisible();

    await page.goto("/backoffice/suppliers");
    await expect(page.getByText("Total 76 suppliers")).toBeVisible();

    await page.goto("/backoffice/stock");
    const stockDlg = page.getByRole("dialog", { name: "存貨" });
    await expect(stockDlg).toBeVisible();
    await expect(stockDlg).toContainText("共 1984 項");
    await stockDlg.getByRole("button", { name: "離開" }).click();
    await expect(page).toHaveURL(/\/$/);

    await page.goto("/backoffice/other-transactions");
    const officeDlg = page.getByRole("dialog", { name: "其他交易" });
    await expect(officeDlg).toBeVisible();
    await expect(officeDlg.locator('select[aria-label="供應商"] option').first()).toContainText("(76)");
    await officeDlg.getByPlaceholder("搜尋條碼 / 貨品").fill("210810");
    await expect(officeDlg.locator("button", { hasText: "210810" }).first()).toBeVisible();
    await officeDlg.getByRole("button", { name: "離開" }).click();
    await expect(page).toHaveURL(/\/$/);

    await page.goto("/backoffice/day-end");
    await expect(page.getByText("開櫃銀頭")).toBeVisible();

    await page.goto("/backoffice/reports");
    await expect(page.getByText(/報表中心/)).toBeVisible();
    await expect(page.getByText(/編印 Printed:/)).toBeVisible();

    await page.goto("/backoffice/settings");
    await expect(page.getByText("Invoice & Terminal Settings")).toBeVisible();
    await expect(page.locator('input[name="bankName"]')).toHaveValue(/HSBC/i);

    expect(pageErrors).toEqual([]);
    expect(apiErrors).toEqual([]);
  });

  test("UI 10: Complete Legacy Interactions, Prefix Operators, Function Keys & Subscreens Parity", async ({ page }) => {
    await openCashierHome(page);

    // 1. retailsf prefix operators: *qty*barcode, =qty, [itemDisc%, >allDisc%, /change, x cancel line
    await enterBarcodeOnPos(page, "*3*210810");
    const row210810 = page.locator("tbody tr", { hasText: "210810" });
    await expect(row210810).toContainText("3");
    await enterBarcodeOnPos(page, "=2");
    await expect(row210810).toContainText("2");
    await enterBarcodeOnPos(page, "[10");
    await expect(row210810).toContainText("10");
    await enterBarcodeOnPos(page, ">15");
    await expect(row210810).toContainText("15");
    await enterBarcodeOnPos(page, "/500");
    await expect(page.getByText("應找")).toBeVisible();
    await enterBarcodeOnPos(page, "x");
    await expect(row210810).toHaveCount(0);

    // 2. Double-click row editor + Escape blocked + ↑/↓ selection + 重選 -> 取消本單
    await enterBarcodeOnPos(page, "210810");
    await row210810.dblclick();
    const editDlg = page.getByRole("dialog", { name: "修改項目" });
    await expect(editDlg).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(editDlg).toBeVisible();
    await editDlg.locator('input[name="editQty"]').fill("4");
    await editDlg.locator('input[name="editDiscPct"]').fill("5");
    await editDlg.getByRole("button", { name: "確定", exact: true }).click();
    await expect(editDlg).not.toBeVisible();
    await expect(row210810).toContainText("4");
    await expect(row210810).toContainText("5");

    await enterBarcodeOnPos(page, "930100");
    await page.locator('button[title="上一筆"]').click();
    await expect(row210810).toHaveClass(/bg-\[#316ac5\]/);
    await page.locator('button[title="下一筆"]').click();
    await expect(page.locator("tbody tr", { hasText: "930100" })).toHaveClass(/bg-\[#316ac5\]/);

    // 付款2 modal check before clearing (click 落訂 / 部分付款 (付款二) with empty LCD opens 付款2 modal)
    await page.getByRole("button", { name: "落訂 / 部分付款 (付款二)", exact: true }).click();
    const pay2Dlg = page.getByRole("dialog", { name: "付款2" });
    await expect(pay2Dlg).toBeVisible();
    await expect(pay2Dlg.getByText("銷售額")).toBeVisible();
    await pay2Dlg.getByRole("button", { name: "離開", exact: true }).click();
    await expect(pay2Dlg).not.toBeVisible();

    await page.locator('button[title="重選"]').click();
    const holdDlg = page.getByRole("dialog", { name: "擱置 / 取消功能" });
    await expect(holdDlg).toBeVisible();
    await holdDlg.getByRole("button", { name: "取消本單", exact: true }).click();
    await expect(row210810).toHaveCount(0);

    // 3. StockPanel VMStock1 sidebar: 預覽點存表, 列印條碼, 重計存貨
    await page.locator('button[title="存貨"]').click();
    const stockDlg = page.getByRole("dialog", { name: "存貨" });
    await expect(stockDlg).toBeVisible();
    await expect(stockDlg).toContainText("共 1984 項");
    await stockDlg.getByRole("button", { name: "預覽點存表", exact: true }).click();
    const takeDlg = page.getByRole("dialog", { name: "預覽點存表" });
    await expect(takeDlg).toBeVisible();
    await takeDlg.getByRole("button", { name: "離開", exact: true }).click();
    await stockDlg.getByRole("button", { name: "列印條碼", exact: true }).click();
    const lblDlg = page.getByRole("dialog", { name: "列印條碼" });
    await expect(lblDlg).toBeVisible();
    await lblDlg.getByRole("button", { name: "離開", exact: true }).click();
    await stockDlg.getByRole("button", { name: "重計存貨", exact: true }).click();
    await expect(stockDlg.getByText(/已完成重計即時存貨/)).toBeVisible();
    await stockDlg.getByRole("button", { name: "離開", exact: true }).click();

    // 4. 經理 -> 印表機設定 (編印細節設定 & 進階 tabs & 測試 button)
    await page.locator('button[title="經理"]').click();
    await page.getByRole("button", { name: "印表機設定", exact: true }).click();
    const prtDlg = page.getByRole("dialog", { name: "印表機設定" });
    await expect(prtDlg).toBeVisible();
    await prtDlg.getByRole("button", { name: "編印細節設定", exact: true }).click();
    await expect(prtDlg.getByText("單項單印", { exact: true })).toBeVisible();
    await expect(prtDlg.getByText("列印臨時收據")).toBeVisible();
    await prtDlg.getByRole("button", { name: "進階", exact: true }).click();
    await expect(prtDlg.getByText("時飛", { exact: true })).toBeVisible();
    await expect(prtDlg.getByText("簡化時飛")).toBeVisible();
    await prtDlg.getByRole("button", { name: "印表機設定", exact: true }).click();
    await prtDlg.getByRole("button", { name: "測試", exact: true }).first().click();
    await expect(prtDlg.getByText(/已傳送測試頁至 Printer101/)).toBeVisible();
    await prtDlg.getByRole("button", { name: "離開", exact: true }).click();

    // 5. 查單 -> Invoice preview (default) + Harp Invoice button -> 正式發票 A5 Invoice (Legacy)
    await page.locator('button[title="查單"]').first().click();
    const qDlg = page.getByRole("dialog", { name: "查單" });
    await expect(qDlg).toBeVisible();
    await qDlg.getByRole("button", { name: "最後30單", exact: true }).click();
    await expect(qDlg.getByText("Invoice", { exact: true }).first()).toBeVisible();
    await expect(qDlg.getByText(/395-417017-883/)).toBeVisible();
    await qDlg.getByRole("button", { name: "正式發票", exact: true }).click();
    await page.waitForURL("**/invoices/**/print");
    await page.getByRole("button", { name: "A5 Invoice (Legacy)", exact: true }).click();
    await page.getByRole("button", { name: "Harp Invoice", exact: true }).click();
    await expect(page.getByText("Harp Invoice", { exact: true }).first()).toBeVisible();
    await expect(page.getByText(/395-417017-883/)).toBeVisible();

    // 6. 收銀員 -> 轉更/日結 -> 離開 returns cleanly to /
    await openCashierHome(page);
    await page.locator('button[title="收銀員"]').click();
    await page.getByRole("button", { name: "轉更/日結", exact: true }).click();
    await page.waitForURL("**/backoffice/day-end");
    await expect(page.getByText("銀頭 Cash Open：")).toBeVisible();
    await page.getByRole("button", { name: "離開", exact: true }).click();
    await expect(page).toHaveURL(/\/$/);
  });

  test("UI 11: Complete 51-Screen & 9-Workflow Legacy Parity Sweep", async ({ page }) => {
    test.setTimeout(240_000);
    await openCashierHome(page);

    // 1. Screen 001: 6x4 keypad (Black LCD numeric input + 數量/條碼/項折/-/送貨/單折/C) & left-pane 6 function buttons
    const keypadLcd = page.getByTestId("keypad-lcd");
    await expect(keypadLcd).toBeVisible();
    await keypadLcd.fill("123abc.5");
    await expect(keypadLcd).toHaveValue("123.5");
    await page.getByRole("button", { name: "C", exact: true }).click();
    await expect(keypadLcd).toHaveValue("");
    for (const label of ["數量", "項折", "送貨", "單折"]) {
      await expect(page.getByRole("button", { name: new RegExp(label) })).toBeVisible();
    }
    await expect(page.getByRole("button", { name: "-", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "C", exact: true })).toBeVisible();
    await expect(page.locator('button[title="輸入條碼"]')).toBeVisible();
    await expect(page.locator('button[title="選價"]')).toHaveCount(0);
    for (const fnTitle of ["退售", "離開加訂", "改價", "方法", "重選", "完成"]) {
      await expect(page.locator(`button[title="${fnTitle}"]`)).toBeVisible();
    }

    // 2. Side menus keep 影像 (official HK Harp Centre logo, no legacy hotline) intact
    await page.locator('button[title="其他交易"]').click();
    await expect(page.getByRole("button", { name: "報銷", exact: true })).toBeVisible();
    await expect(page.getByAltText("Hong Kong Harp Centre").first()).toBeVisible();
    await expect(page.getByText("51 888 902")).toHaveCount(0);

    await page.locator('button[title="收銀員"]').click();
    await expect(page.getByRole("button", { name: "銀頭", exact: true })).toBeVisible();
    await expect(page.getByAltText("Hong Kong Harp Centre").first()).toBeVisible();

    await page.locator('button[title="經理"]').click();
    await expect(page.getByRole("button", { name: "印表機設定", exact: true })).toBeVisible();
    await expect(page.getByAltText("Hong Kong Harp Centre").first()).toBeVisible();

    await page.locator('button[title="營業數據"]').click();
    await expect(page.getByRole("button", { name: "時飛", exact: true })).toBeVisible();
    await expect(page.getByAltText("Hong Kong Harp Centre").first()).toBeVisible();

    await page.getByRole("button", { name: "歷史數據", exact: true }).click();
    await expect(page.getByRole("button", { name: "銷售統計", exact: true })).toBeVisible();
    await expect(page.getByAltText("Hong Kong Harp Centre").first()).toBeVisible();

    await page.locator('button[title="支援"]').click();
    await expect(page.getByRole("button", { name: "關於軟件", exact: true })).toBeVisible();
    await expect(page.getByAltText("Hong Kong Harp Centre").first()).toBeVisible();

    // Screen 038: 關於 HK Harp Centre POS v2
    await page.getByRole("button", { name: "關於軟件", exact: true }).click();
    const aboutDlg = page.getByRole("dialog", { name: "關於軟件" });
    await expect(aboutDlg.getByText("關於 HK Harp Centre POS v2")).toBeVisible();
    await expect(aboutDlg.getByText("Hong Kong Harp Centre Ltd.", { exact: true })).toBeVisible();
    await expect(aboutDlg.getByText("系統說明與責任免除")).toBeVisible();
    await aboutDlg.getByRole("button", { name: "離開", exact: true }).click();

    await page.locator('button[title="零售"]').click();

    // 3. Create a delivery bill and test 查單 Screens 002-018
    await enterBarcodeOnPos(page, "210810");
    await page.getByRole("button", { name: /送貨/ }).click();
    await page.locator('button[title="完成"]').click();
    const okDlg = page.getByRole("dialog", { name: "系統訊息 - 000" });
    await expect(okDlg).toBeVisible();
    const createdMsg = await okDlg.innerText();
    const invMatch = createdMsg.match(/R99\d{8,}|POS-[A-Za-z0-9-]+/);
    const createdInvNo = invMatch ? invMatch[0] : "R99";
    await okDlg.getByRole("button", { name: "離開", exact: true }).click();

    await page.locator('button[title="查單"]').first().click();
    const qDlg = page.getByRole("dialog", { name: "查單" });
    await expect(qDlg).toBeVisible();

    // Sub-filters on 今日銷售 (002-004)
    for (const sf of ["完成單", "取消單", "落訂單", "所有單", "最後30單"]) {
      await qDlg.getByRole("button", { name: sf, exact: true }).click();
    }

    // Calendar popup (Screen 015)
    await qDlg.locator('button[title="日期"]').click();
    const calPop = qDlg.getByTestId("bill-query-calendar");
    await expect(calPop).toBeVisible();
    await expect(calPop.getByText(/公元 \d{4} 年/)).toBeVisible();
    await expect(calPop.getByText("週日")).toBeVisible();
    await calPop.getByRole("button", { name: /今天:/ }).click();
    await expect(calPop).not.toBeVisible();

    // 未處理單 workflow (005-006, 011-014): 問題 -> 問題單 -> 拒收 -> 拒收單 -> 選單接收 -> 已收單 -> 所有單
    await qDlg.getByRole("button", { name: "未處理單", exact: true }).click();
    await expect(qDlg.getByText("Delivery Note")).toBeVisible();
    await expect(qDlg.locator("tbody tr", { hasText: createdInvNo }).first()).toBeVisible();
    await qDlg.locator("tbody tr", { hasText: createdInvNo }).first().click();

    await qDlg.getByRole("button", { name: "問題", exact: true }).click();
    await qDlg.getByPlaceholder("輸入拒收或問題詳情...").fill("UI11 問題測試");
    await qDlg.getByRole("button", { name: "確定", exact: true }).click();
    await expect(qDlg.getByText(/已標記問題單/)).toBeVisible();
    await qDlg.getByRole("button", { name: "問題單", exact: true }).click();
    await expect(qDlg.locator("tbody tr", { hasText: createdInvNo }).first()).toBeVisible();
    await qDlg.locator("tbody tr", { hasText: createdInvNo }).first().click();

    await qDlg.getByRole("button", { name: "拒收", exact: true }).click();
    await qDlg.getByPlaceholder("輸入拒收或問題詳情...").fill("UI11 拒收測試");
    await qDlg.getByRole("button", { name: "確定", exact: true }).click();
    await expect(qDlg.getByText(/已標記拒收/)).toBeVisible();
    await qDlg.getByRole("button", { name: "拒收單", exact: true }).click();
    await expect(qDlg.locator("tbody tr", { hasText: createdInvNo }).first()).toBeVisible();
    await qDlg.locator("tbody tr", { hasText: createdInvNo }).first().click();

    await qDlg.getByRole("button", { name: "選單接收", exact: true }).click();
    await expect(qDlg.getByText(/已提貨/).first()).toBeVisible();
    await qDlg.getByRole("button", { name: "已收單", exact: true }).click();
    await expect(qDlg.locator("tbody tr", { hasText: createdInvNo }).first()).toBeVisible();
    await qDlg.getByRole("button", { name: "所有單", exact: true }).click();
    await expect(qDlg.locator("tbody tr", { hasText: createdInvNo }).first()).toBeVisible();

    // Confirm 接收所有 opens confirmation dialog and cancels cleanly without mutating seeded orders
    await qDlg.getByRole("button", { name: "接收所有", exact: true }).click();
    await expect(qDlg.getByText(/確定將目前顯示的/)).toBeVisible();
    await qDlg.getByRole("button", { name: "取消", exact: true }).click();

    // Search mode (Screens 016-018)
    await qDlg.getByRole("button", { name: "搜尋", exact: true }).click();
    await qDlg.getByRole("button", { name: "ab...", exact: true }).click();
    await qDlg.getByRole("button", { name: "..ab..", exact: true }).click();
    await qDlg.getByPlaceholder("搜尋單號 / 會員 / 電話").fill("210810");
    await qDlg.getByRole("button", { name: "執行搜尋" }).click();
    await qDlg.getByRole("button", { name: "項資訊", exact: true }).click();
    await expect(qDlg.getByRole("columnheader", { name: "貨號" })).toBeVisible();
    await qDlg.getByRole("button", { name: "付款資訊", exact: true }).click();
    await expect(qDlg.getByRole("columnheader", { name: "付款" })).toBeVisible();
    await qDlg.getByRole("button", { name: "整單資訊", exact: true }).click();
    await qDlg.getByRole("button", { name: "返回", exact: true }).click();
    await qDlg.getByRole("button", { name: "離開", exact: true }).click();

    // 4. Screen 019: Embedded 存貨 workspace under top toolbar
    await page.locator('button[title="存貨"]').click();
    const stockArea = page.getByRole("dialog", { name: "存貨" });
    await expect(stockArea).toBeVisible();
    await expect(stockArea.getByRole("columnheader", { name: "待送" })).toBeVisible();
    await expect(stockArea.getByRole("columnheader", { name: "可用" })).toBeVisible();
    await expect(stockArea.getByRole("columnheader", { name: "最後銷售", exact: true })).toBeVisible();
    await expect(stockArea.getByRole("columnheader", { name: "最後購貨", exact: true })).toBeVisible();
    await stockArea.getByRole("button", { name: "存貨 GO" }).click();
    await expect(stockArea.getByText("共 1984 項", { exact: true })).toBeVisible();
    await stockArea.getByRole("button", { name: "離開", exact: true }).click();

    // 5. Screens 023-026: Printer setup (重寫咭 & persistence) & Change Password touch keypad (鎖訊)
    await page.locator('button[title="經理"]').click();
    await page.getByRole("button", { name: "印表機設定", exact: true }).click();
    const prtDlg = page.getByRole("dialog", { name: "印表機設定" });
    await expect(prtDlg.getByRole("button", { name: "重寫咭" })).toBeVisible();
    await prtDlg.getByRole("button", { name: "編印細節設定", exact: true }).click();
    const tempReceiptCb = prtDlg.getByLabel("列印臨時收據");
    const wasChecked = await tempReceiptCb.isChecked();
    await tempReceiptCb.setChecked(!wasChecked);
    await prtDlg.getByRole("button", { name: "套用", exact: true }).click();
    await expect(prtDlg.getByText("印表機設定已儲存")).toBeVisible();
    await prtDlg.getByRole("button", { name: "離開", exact: true }).click();

    await page.getByRole("button", { name: "印表機設定", exact: true }).click();
    await prtDlg.getByRole("button", { name: "編印細節設定", exact: true }).click();
    await expect(prtDlg.getByLabel("列印臨時收據")).toBeChecked({ checked: !wasChecked });
    await prtDlg.getByLabel("列印臨時收據").setChecked(wasChecked);
    await prtDlg.getByRole("button", { name: "套用", exact: true }).click();
    await prtDlg.getByRole("button", { name: "離開", exact: true }).click();

    await page.getByRole("button", { name: "更改密碼", exact: true }).click();
    const pwdDlg = page.getByRole("dialog", { name: "更改密碼" });
    await pwdDlg.getByRole("button", { name: "鎖訊", exact: true }).click();
    await expect(pwdDlg.getByText("舊密碼")).toBeVisible();
    await expect(pwdDlg.getByText("6位 PIN")).toBeVisible();
    await pwdDlg.getByRole("button", { name: "1", exact: true }).click();
    await pwdDlg.getByRole("button", { name: "2", exact: true }).click();
    await expect(pwdDlg.locator('input[name="newPassword"]')).toHaveValue("12");
    await pwdDlg.getByRole("button", { name: "取消", exact: true }).click();

    // 6. Screens 028-029, 031-036: Inline receipt & stats workspaces
    await page.locator('button[title="營業數據"]').click();
    await page.getByRole("button", { name: "時飛", exact: true }).click();
    await expect(page.getByText("總銷售收入")).toBeVisible();
    await page.getByRole("button", { name: "項飛", exact: true }).click();
    await expect(page.getByText("銷售數量")).toBeVisible();

    await page.getByRole("button", { name: "歷史數據", exact: true }).click();
    await page.getByRole("button", { name: "銷售統計", exact: true }).click();
    await expect(page.getByText("銷售統計 - 本店")).toBeVisible();
    await page.getByRole("button", { name: "GO", exact: true }).click();

    await page.getByRole("button", { name: "會員統計", exact: true }).click();
    await expect(page.getByText("會員統計 - 本店")).toBeVisible();
    await page.getByRole("button", { name: "職員統計", exact: true }).click();
    await expect(page.getByText("職員統計 - 本店")).toBeVisible();
    await page.getByRole("button", { name: "本月生意", exact: true }).click();
    await expect(page.getByText("每月營業額")).toBeVisible();
    await page.getByRole("button", { name: "本月項飛", exact: true }).click();
    await expect(page.getByText("每月銷售量")).toBeVisible();
    await page.locator('button[title="零售"]').click();

    // 7. Screens 049-050: 會員 (+/✏️/🪪 quick member modal) & 職員 (電話/卡號)
    await page.locator('button[title="會員"]').click();
    await page.locator('button[title="新增會員"]').click();
    const addMemDlg = page.getByRole("dialog", { name: "新增會員" });
    await addMemDlg.locator('input[name="memberNameZh"]').fill("UI11測試會員");
    await addMemDlg.locator('input[name="memberPhone"]').fill("91112222");
    await addMemDlg.getByRole("button", { name: "儲存", exact: true }).click();
    await expect(addMemDlg).not.toBeVisible();
    await expect(page.getByText(/會員：UI11測試會員/).first()).toBeVisible();

    await page.locator('button[title="會員積分詳情"]').click();
    const detDlg = page.getByRole("dialog", { name: "會員卡及積分明細" });
    await expect(detDlg.getByText("UI11測試會員")).toBeVisible();
    await detDlg.getByRole("button", { name: "離開", exact: true }).click();

    await page.locator('button[title="職員"]').click();
    await expect(page.getByRole("columnheader", { name: "電話" })).toBeVisible();
    await expect(page.getByRole("columnheader", { name: "卡號" })).toBeVisible();

    // 8. Screen 051: 零售 toggle -> 查價 mode -> lookup -> 零售 restore
    await page.locator('button[title="影像"]').click();
    await page.locator('button[title="零售"]').click();
    await expect(page.getByTestId("price-check-watermark")).toBeVisible();
    const pcBarcode = page.locator('input[name="priceCheckBarcode"]');
    await pcBarcode.fill("210810");
    await pcBarcode.press("Enter");
    await expect(page.getByText("標準售價")).toBeVisible();
    await page.locator('button[title="零售"]').click();
    await expect(page.getByTestId("price-check-watermark")).toHaveCount(0);
    await expect(page.getByPlaceholder("條碼", { exact: true })).toBeVisible();
  });

  test("UI 12: Reviewer Feedback — Product Color & UBC, Line Remarks/SN, 2nd Deposit Balance, Member Address & Auto Sequential ID", async ({
    page,
  }) => {
    await openCashierHome(page);

    // 1 & 2. Product picker shows primary 貨碼(*) (UBC) and 顏色 (e.g. Mia BioCarbon -> HCHP03 / Natural)
    await page.locator('button[title="貨品"]').click();
    await expect(page.getByRole("columnheader", { name: "貨碼(*)" })).toBeVisible();
    await expect(page.getByRole("columnheader", { name: "顏色" }).nth(1)).toBeVisible();
    const prodSearch = page.getByPlaceholder("搜尋貨品…");
    await prodSearch.fill("Mia (BioCarbon)");
    await prodSearch.press("Escape");
    const miaRow = page.locator("tbody tr", { hasText: "Natural" }).first();
    await expect(miaRow).toBeVisible();
    await expect(miaRow).toContainText("HCHP03");
    await miaRow.click();

    // Cart grid displays 貨碼 (HCHP03) and 顏色 (Natural)
    const cartTable = page.locator("table").first();
    await expect(cartTable.locator("tbody tr", { hasText: "Mia (BioCarbon)" })).toContainText("Natural");
    await expect(cartTable.locator("tbody tr", { hasText: "Mia (BioCarbon)" })).toContainText("HCHP03");

    // 3. 改價 with empty keypad opens 浮動價格輸入 / 修改項目 with 備註 & 序號 (S/N)
    await page.locator('button[title="改價"]').click();
    const editDlg = page.getByRole("dialog", { name: "修改項目" });
    await expect(editDlg).toBeVisible();
    await editDlg.locator('input[name="editSerialNo"]').fill("SN-MIA-2026");
    await editDlg.locator('textarea[name="editNotes"]').fill("租琴日期 Dec 2026");
    await editDlg.getByRole("button", { name: "備註顯示原價" }).click();
    await expect(editDlg.locator('textarea[name="editNotes"]')).toHaveValue(/原價/);
    await editDlg.getByRole("button", { name: "確定" }).click();
    await expect(editDlg).not.toBeVisible();
    await expect(cartTable).toContainText("S/N:SN-MIA-2026");
    await expect(cartTable).toContainText("租琴日期 Dec 2026");

    // Clear Mia and test deposit + 2nd deposit flow with 210810 (HK$113 x 2 = HK$226)
    await page.getByRole("button", { name: "取消項目" }).click();
    await enterBarcodeOnPos(page, "210810");

    // Set qty=2, line note & S/N on 210810 and issue invoice with HK$100 initial deposit
    await page.locator("tbody tr", { hasText: "210810" }).first().dblclick();
    await expect(editDlg).toBeVisible();
    await editDlg.locator('input[name="editQty"]').fill("2");
    await editDlg.locator('input[name="editSerialNo"]').fill("SN-HARP-888");
    await editDlg.locator('textarea[name="editNotes"]').fill("Dec 2026 租琴");
    await editDlg.getByRole("button", { name: "確定" }).click();

    // 5 & 6. Members: default sort newest numeric ID, auto sequential ID on add, address field, and scoped 號碼 search
    await page.locator('button[title="會員"]').click();
    await expect(page.getByRole("button", { name: "排序:最新編號" })).toBeVisible();
    await page.locator('button[title="新增會員"]').click();
    const addMemDlg = page.getByRole("dialog", { name: "新增會員" });
    await expect(addMemDlg).toBeVisible();
    const autoIdInput = addMemDlg.locator('input[name="memberLegacyId"]');
    await expect(autoIdInput).toHaveValue(/^\d+$/);
    const assignedLegacyId = await autoIdInput.inputValue();
    expect(Number(assignedLegacyId)).toBeGreaterThanOrEqual(4563);
    await addMemDlg.locator('input[name="memberNameZh"]').fill("UI12地址測試");
    await addMemDlg.locator('input[name="memberPhone"]').fill("98887777");
    await addMemDlg.locator('textarea[name="memberAddress"]').fill("Room 2016, United Centre, Admiralty");
    await addMemDlg.getByRole("button", { name: "儲存", exact: true }).click();
    await expect(addMemDlg).not.toBeVisible();

    // Scoped 號碼 search should match assignedLegacyId and NOT match phone digits
    await page.getByLabel("會員搜尋範圍").selectOption("id");
    await page.getByPlaceholder("搜尋會員…").fill("98887777");
    await expect(page.getByText("沒有記錄")).toBeVisible();
    await page.getByPlaceholder("搜尋會員…").fill(assignedLegacyId);
    await expect(page.locator("tbody tr", { hasText: "UI12地址測試" }).first()).toBeVisible();

    // Issue invoice with initial deposit HK$100 via 付款一
    await page.getByRole("button", { name: /方法/ }).click();
    await page.getByRole("button", { name: /付款一/ }).click();
    await page.getByLabel("訂金方式").selectOption("CASH");
    await page.getByLabel("訂金", { exact: true }).fill("100");
    await page.locator('button[title="完成"]').click();

    const okDlg = page.getByRole("dialog", { name: "系統訊息 - 000" });
    await expect(okDlg).toBeVisible();
    const dlgText = await okDlg.innerText();
    const match = dlgText.match(/T23\d{8,}/);
    expect(match).not.toBeNull();
    const invoiceNo = match![0];
    await okDlg.getByRole("button", { name: "離開" }).click();

    // 4. Open 查單 -> select the half-paid invoice -> 加訂/提貨 -> 加訂 / 續付尾數
    await page.locator('button[title="查單"]').first().click();
    const qDlg = page.getByRole("dialog", { name: "查單" });
    await expect(qDlg).toBeVisible();
    await qDlg.locator("tbody tr", { hasText: invoiceNo }).first().click();
    await qDlg.getByRole("button", { name: "加訂/提貨", exact: true }).click();
    await qDlg.getByRole("button", { name: "加訂 / 續付尾數", exact: true }).click();
    await expect(qDlg).not.toBeVisible();

    // Verify 2nd deposit mode recognizes HK$100 already paid and shows HK$126 remaining (NOT full HK$226!)
    await expect(page.getByTestId("deposit-topup-banner")).toContainText(invoiceNo);
    await expect(page.getByTestId("deposit-topup-banner")).toContainText("HK$100.00");
    await expect(page.getByText(/尚欠餘額：\s*HK\$126\.00/).first()).toBeVisible();

    // Enter 2nd partial deposit of HK$50 in the black keypad LCD and click 完成 -> settles same invoice to HK$76 balance
    await page.getByTestId("keypad-lcd").fill("50");
    await page.locator('button[title="完成"]').click();
    await expect(okDlg).toBeVisible();
    await expect(okDlg).toContainText(invoiceNo);
    await expect(okDlg).toContainText("HK$76.00");
    await okDlg.getByRole("button", { name: "收據預覽" }).click();

    // Print page shows line S/N and line remarks; customer address is hidden by default until Show Address is toggled
    await expect(page.getByText(invoiceNo).first()).toBeVisible();
    await expect(page.getByText("SN-HARP-888")).toBeVisible();
    await expect(page.getByText("Dec 2026 租琴")).toBeVisible();
    await expect(page.getByText("Room 2016, United Centre, Admiralty")).toHaveCount(0);
    await page.getByRole("button", { name: "Show Address", exact: true }).click();
    await expect(page.getByText("Room 2016, United Centre, Admiralty")).toBeVisible();
  });

  test("UI 13: Reviewer 20261126 — Close Confirm, 3-Step Deposit + Edit/Cancel Deposit, In-Place Amend Keeping Deposit & Invoice No, Delivery Date/Addr, Print Sheet & Item Reorder", async ({
    page,
  }) => {
    await openCashierHome(page);

    // 1. Add 2 items and test cart item reordering (上移 / 下移)
    await enterBarcodeOnPos(page, "HCSNG001"); // $70.00
    const cartRows = page.locator("table").first().locator("tbody tr");
    await expect(cartRows.nth(0)).toContainText("HCSNG001");
    await enterBarcodeOnPos(page, "210810");   // $113.00
    await expect(cartRows.nth(0)).toContainText("HCSNG001");
    await expect(cartRows.nth(1)).toContainText("210810");

    // 210810 is selected; click 上移 -> moves to row 0
    await page.locator('button[title="上移項目 (Alt+↑)"]').click();
    await expect(cartRows.nth(0)).toContainText("210810");
    await expect(cartRows.nth(1)).toContainText("HCSNG001");

    // 2. Close confirmation prompt on 登出 & global beforeunload handler when unsaved work is in cart
    const beforeUnloadPrevented = await page.evaluate(() => {
      const ev = new Event("beforeunload", { cancelable: true });
      return !window.dispatchEvent(ev);
    });
    expect(beforeUnloadPrevented).toBe(true);

    await page.locator('button[title="登出"]').click();
    const exitDlg = page.getByRole("dialog", { name: "確定離開" });
    await expect(exitDlg).toBeVisible();
    await exitDlg.getByRole("button", { name: "取消", exact: true }).click();
    await expect(exitDlg).not.toBeVisible();
    await expect(cartRows.nth(0)).toContainText("210810");

    // Remove 210810 so cart only has HCSNG001 ($70) for $40 + $20 + $10 deposit test
    await page.getByRole("button", { name: "取消項目" }).click();
    await expect(cartRows).toHaveCount(1);

    // 3. First deposit $40 via keypad + 落訂 / 部分付款 (付款二) -> 完成
    await page.getByRole("button", { name: /方法/ }).click();
    await page.getByTestId("keypad-lcd").fill("40");
    await page.getByRole("button", { name: "落訂 / 部分付款 (付款二)", exact: true }).click();
    await expect(page.getByText(/尚欠餘額：\s*HK\$30\.00/).first()).toBeVisible();
    await page.locator('button[title="完成"]').click();

    const okDlg = page.getByRole("dialog", { name: "系統訊息 - 000" });
    await expect(okDlg).toBeVisible();
    const firstDlgText = await okDlg.innerText();
    const invMatch = firstDlgText.match(/T23\d{8,}/);
    expect(invMatch).not.toBeNull();
    const invoiceNo = invMatch![0];
    await expect(okDlg).toContainText("PARTIAL");
    await expect(okDlg).toContainText("HK$30.00");
    await okDlg.getByRole("button", { name: "離開" }).click();

    // 4. Second partial deposit $20 via 加訂 + 落訂 / 部分付款 (付款二) -> leaves $10 remaining (NOT full paid!)
    await page.locator('button[title="查單"]').first().click();
    const qDlg = page.getByRole("dialog", { name: "查單" });
    await expect(qDlg).toBeVisible();
    await qDlg.locator("tbody tr", { hasText: invoiceNo }).first().click();
    await qDlg.getByRole("button", { name: "加訂/提貨", exact: true }).click();
    await qDlg.getByRole("button", { name: "加訂 / 續付尾數", exact: true }).click();

    await page.getByTestId("keypad-lcd").fill("20");
    await page.getByRole("button", { name: "落訂 / 部分付款 (付款二)", exact: true }).click();
    await expect(page.getByText(/尚欠餘額：\s*HK\$10\.00/).first()).toBeVisible();
    await page.locator('button[title="完成"]').click();
    await expect(okDlg).toBeVisible();
    await expect(okDlg).toContainText(invoiceNo);
    await expect(okDlg).toContainText("PARTIAL");
    await expect(okDlg).toContainText("HK$10.00");
    await okDlg.getByRole("button", { name: "離開" }).click();

    // 5. Open DepositPaymentDialog from 查單 -> test 改訂 (Bank Transfer $15) + 尾數付款 + 取消訂
    await page.locator('button[title="查單"]').first().click();
    await expect(qDlg).toBeVisible();
    await qDlg.locator("tbody tr", { hasText: invoiceNo }).first().click();
    await qDlg.getByRole("button", { name: "加訂/提貨", exact: true }).click();
    await qDlg.getByRole("button", { name: "加訂/改訂/取消訂", exact: true }).click();

    const depDlg = page.getByRole("dialog", { name: "付款 / 落訂管理" });
    await expect(depDlg).toBeVisible();
    await expect(depDlg.getByTestId("deposit-dlg-paid")).toHaveText("HK$60.00");
    await expect(depDlg.getByTestId("deposit-dlg-balance")).toHaveText("HK$10.00");

    // Edit 2nd payment ($20) -> Bank Transfer $15
    await depDlg.locator("tbody tr").nth(1).click();
    await depDlg.getByRole("button", { name: "改訂", exact: true }).click();
    await depDlg.getByRole("button", { name: "Bank Transfer", exact: true }).click();
    await depDlg.locator('input[name="depositEditAmount"]').fill("15");
    await depDlg.locator('input[name="depositEditRemarks"]').fill("paid on 26/11");
    await depDlg.getByRole("button", { name: "儲存改訂" }).click();
    await expect(depDlg.getByTestId("deposit-dlg-paid")).toHaveText("HK$55.00");
    await expect(depDlg.getByTestId("deposit-dlg-balance")).toHaveText("HK$15.00");

    // Add remaining $15 via 尾數付款, then cancel that last payment via 取消訂 -> back to Paid $55 / Balance $15
    await depDlg.getByRole("button", { name: "尾數付款" }).click();
    await expect(depDlg.getByTestId("deposit-dlg-paid")).toHaveText("HK$70.00");
    await expect(depDlg.getByTestId("deposit-dlg-balance")).toHaveText("HK$0.00");

    await depDlg.locator("tbody tr").nth(2).click();
    await depDlg.getByRole("button", { name: "取消訂", exact: true }).click();
    await expect(depDlg.getByTestId("deposit-dlg-paid")).toHaveText("HK$55.00");
    await expect(depDlg.getByTestId("deposit-dlg-balance")).toHaveText("HK$15.00");
    await depDlg.getByRole("button", { name: "離開" }).click();

    // 6. Modify same invoice in-place (保留原單號 & 保留已付訂金) + add item + set delivery date/phone/address
    await qDlg.getByRole("button", { name: "修改", exact: true }).click();
    await expect(page.getByTestId("amend-mode-banner")).toContainText(invoiceNo);
    await expect(page.getByTestId("amend-mode-banner")).toContainText("HK$55.00");

    await enterBarcodeOnPos(page, "210810"); // New net total $183, paid $55 -> balance $128
    await page.getByRole("button", { name: /送貨/ }).first().click();
    await page.getByRole("button", { name: "送貨設定 (改期/改地址)" }).click();
    const dlyDlg = page.getByRole("dialog", { name: "送貨設定" });
    await expect(dlyDlg).toBeVisible();
    await dlyDlg.locator('input[name="deliveryScheduledDate"]').fill("2026-12-05");
    await dlyDlg.locator('input[name="deliveryRecipientPhone"]').fill("91234567");
    await dlyDlg.locator('textarea[name="deliveryAddress"]').fill("Flat D, 2/F, Kennedy Court\nHong Kong");
    await dlyDlg.locator('input[name="deliveryRemarks"]').fill("Call 30 mins before");
    await dlyDlg.getByRole("button", { name: "儲存送貨設定" }).click();
    await expect(dlyDlg).not.toBeVisible();

    await page.locator('button[title="完成"]').click();
    await expect(okDlg).toBeVisible();
    await expect(okDlg).toContainText(invoiceNo); // SAME invoiceNo preserved!
    await expect(okDlg).toContainText("PARTIAL");
    await expect(okDlg).toContainText("HK$128.00"); // $55 deposit preserved!
    await okDlg.getByRole("button", { name: "離開" }).click();

    // 7. Verify isolated print portal #bill-query-print-sheet in 查單 + Delivery Note tab on /print
    await page.locator('button[title="查單"]').first().click();
    await expect(qDlg).toBeVisible();
    await qDlg.getByRole("button", { name: "未處理單" }).click();
    await qDlg.locator("tbody tr", { hasText: invoiceNo }).first().click();
    const printPortal = page.locator("#bill-query-print-sheet");
    await expect(qDlg.getByTestId("formal-delivery-note-sheet")).toBeVisible();
    await expect(printPortal).toContainText(invoiceNo);
    await expect(printPortal).toContainText("2026/12/05");
    await expect(printPortal).toContainText("91234567");
    await expect(printPortal).toContainText("Flat D, 2/F, Kennedy Court");
    await qDlg.getByRole("button", { name: "離開", exact: true }).click();

    await page.goto(`/invoices/${encodeURIComponent(invoiceNo)}/print`);
    await page.getByRole("button", { name: "Delivery Note (送貨單)" }).click();
    await expect(page.getByText("2026/12/05")).toBeVisible();
    await expect(page.getByText("91234567")).toBeVisible();
    await expect(page.getByText("Flat D, 2/F, Kennedy Court")).toBeVisible();
  });

  test("UI 14: Reviewer 20261130 — Deposit Top-Up Hold No Duplicate, Print Title/Filename/Size/EN/No-Barcode, Simplified Write-off & Petty Cash", async ({
    page,
  }) => {
    await openCashierHome(page);

    // 1. Create a deposit order for HCSNG001 (has sizeName) + 210810 (different ubc vs sku)
    await enterBarcodeOnPos(page, "HCSNG001"); // $70
    await expect(page.locator("table").first().locator("tbody tr", { hasText: "HCSNG001" })).toBeVisible();
    await enterBarcodeOnPos(page, "210810");   // $113 -> total $183
    await expect(page.locator("table").first().locator("tbody tr", { hasText: "210810" })).toBeVisible();
    await page.getByRole("button", { name: /方法/ }).click();
    await page.getByTestId("keypad-lcd").fill("50");
    await page.getByRole("button", { name: "落訂 / 部分付款 (付款二)", exact: true }).click();
    await page.locator('button[title="完成"]').click();

    const okDlg = page.getByRole("dialog", { name: "系統訊息 - 000" });
    await expect(okDlg).toBeVisible();
    const invMatch = (await okDlg.innerText()).match(/T23\d{8,}/);
    expect(invMatch).not.toBeNull();
    const invoiceNo = invMatch![0];
    await okDlg.getByRole("button", { name: "離開" }).click();

    // Count existing invoices before entering 加訂模式
    const countBefore = await page.evaluate(async () => {
      const r = await fetch("/api/invoices?limit=200");
      const j = (await r.json()) as { invoices?: unknown[] };
      return j.invoices?.length ?? 0;
    });

    // 2. Open 查單 -> 加訂 / 續付尾數 -> 加訂/改訂/取消訂 -> add 2 deposits -> 離開 -> 重選 -> 保留原單並離開加訂 (NO duplicate bill!)
    await page.locator('button[title="查單"]').first().click();
    const qDlg = page.getByRole("dialog", { name: "查單" });
    await expect(qDlg).toBeVisible();
    await qDlg.locator("tbody tr", { hasText: invoiceNo }).first().click();
    await qDlg.getByRole("button", { name: "加訂/提貨", exact: true }).click();
    await qDlg.getByRole("button", { name: "加訂 / 續付尾數", exact: true }).click();

    await expect(page.getByTestId("deposit-topup-banner")).toContainText(invoiceNo);
    await page.getByRole("button", { name: "加訂/改訂/取消訂", exact: true }).click();
    const depDlg = page.getByRole("dialog", { name: "付款 / 落訂管理" });
    await expect(depDlg).toBeVisible();
    await depDlg.getByRole("button", { name: "Bank Transfer", exact: true }).click();
    await depDlg.locator('input[name="depositEditAmount"]').fill("30");
    await depDlg.locator('input[name="depositEditRemarks"]').fill("non-workday transfer");
    await depDlg.getByRole("button", { name: "確定訂金" }).click();
    await expect(depDlg.getByTestId("deposit-dlg-paid")).toHaveText("HK$80.00");
    await depDlg.getByRole("button", { name: "離開" }).click();

    // Test 重選 -> 保留原單並離開加訂 must NOT create a new unpaid order
    await page.getByRole("button", { name: /重選/ }).click();
    const holdDlg = page.getByRole("dialog", { name: "擱置 / 取消功能" });
    await expect(holdDlg).toBeVisible();
    await holdDlg.getByRole("button", { name: "保留原單並離開加訂", exact: true }).click();
    await expect(holdDlg).not.toBeVisible();
    await expect(page.getByTestId("deposit-topup-banner")).not.toBeVisible();

    const countAfterHold = await page.evaluate(async () => {
      const r = await fetch("/api/invoices?limit=200");
      const j = (await r.json()) as { invoices?: unknown[] };
      return j.invoices?.length ?? 0;
    });
    expect(countAfterHold).toBe(countBefore);

    // Also test direct 離開加訂 button in the bottom function bar
    await page.locator('button[title="查單"]').first().click();
    await expect(qDlg).toBeVisible();
    await qDlg.locator("tbody tr", { hasText: invoiceNo }).first().click();
    await qDlg.getByRole("button", { name: "加訂/提貨", exact: true }).click();
    await qDlg.getByRole("button", { name: "加訂 / 續付尾數", exact: true }).click();
    await expect(page.getByTestId("deposit-topup-banner")).toContainText("HK$80.00");
    await page.locator('button[title="離開加訂"]').click();
    await expect(page.getByTestId("deposit-topup-banner")).not.toBeVisible();

    // 3. Check 查單 receipt preview: default "Invoice", sizeName shown, title toggle buttons, full EN mode, print sets document.title
    await page.locator('button[title="查單"]').first().click();
    await expect(qDlg).toBeVisible();
    await qDlg.locator("tbody tr", { hasText: invoiceNo }).first().click();
    const printPortal = page.locator("#bill-query-print-sheet");
    await expect(printPortal).toContainText("Invoice");
    await expect(printPortal).toContainText(/Top Octave|No\.\s*00/i);

    // Switch doc title to Harp Invoice, Rental Invoice, OnlineShop Order
    await qDlg.getByRole("button", { name: "Harp", exact: true }).click();
    await expect(printPortal).toContainText("Harp Invoice");
    await qDlg.getByRole("button", { name: "Rental", exact: true }).click();
    await expect(printPortal).toContainText("Rental Invoice");
    await qDlg.getByRole("button", { name: "Online", exact: true }).click();
    await expect(printPortal).toContainText("OnlineShop Order");
    await qDlg.getByRole("button", { name: "Invoice", exact: true }).click();

    // Default 跟紙張 uses global FormalInvoiceSheet layout; 80mm thermal supports TC/EN language toggle
    await expect(qDlg.getByTestId("bill-query-preview-area")).toContainText("Prod Code");
    await expect(qDlg.getByTestId("bill-query-preview-area")).toContainText("Tender");
    await expect(printPortal).toContainText("Date:");
    await expect(printPortal).toContainText("Subtotal:");
    await expect(printPortal).toContainText("Total:");
    await expect(printPortal).not.toContainText("零售銷售");
    await expect(printPortal).not.toContainText("客付");
    await expect(printPortal).not.toContainText("總計");

    // Switch to 80mm thermal and verify TC -> EN language toggle translates thermal labels
    await qDlg.getByRole("button", { name: "80mm", exact: true }).click();
    await qDlg.locator('button[title="語文切換"]').click();
    await expect(printPortal).toContainText("Date:");
    await expect(printPortal).toContainText("Payment");
    await expect(printPortal).toContainText("Subtotal");
    await expect(printPortal).toContainText("Total");
    await expect(printPortal).not.toContainText("零售銷售");
    await expect(printPortal).not.toContainText("客付");
    await expect(printPortal).not.toContainText("總計");
    await qDlg.getByRole("button", { name: "跟紙張", exact: true }).click();

    // Verify print sets document.title to invoiceNo
    const printedTitleFromQuery = await page.evaluate(() => {
      let captured = "";
      const origPrint = window.print;
      window.print = () => {
        captured = document.title;
      };
      (document.querySelector('button[title="列印預覽"]') as HTMLButtonElement | null)?.click();
      window.print = origPrint;
      return captured;
    });
    expect(printedTitleFromQuery).toBe(invoiceNo);
    await qDlg.getByRole("button", { name: "離開", exact: true }).click();

    // 4. Formal Invoice /print page: omits parenthesized barcode, shows sizeName, doc title buttons, print filename = invoiceNo
    await page.goto(`/invoices/${encodeURIComponent(invoiceNo)}/print`);
    await expect(page.getByText(invoiceNo).first()).toBeVisible();
    await expect(page.getByText(/Top Octave|No\.\s*00/i).first()).toBeVisible();
    await expect(page.getByText("(210810)")).toHaveCount(0);
    await expect(page.getByText("(HCSNG001)")).toHaveCount(0);

    const printedTitleFromFormal = await page.evaluate(() => {
      let captured = "";
      const origPrint = window.print;
      window.print = () => {
        captured = document.title;
      };
      const btn = Array.from(document.querySelectorAll("button")).find((b) =>
        b.textContent?.includes("Print Invoice / Save PDF"),
      );
      btn?.click();
      window.print = origPrint;
      return captured;
    });
    expect(printedTitleFromFormal).toBe(invoiceNo);

    // 5. Simplified 報銷 & Petty Cash (with Cash/Cheque)
    await openCashierHome(page);
    await page.getByRole("button", { name: /其他交易/ }).click();
    await page.getByRole("button", { name: "報銷", exact: true }).click();
    const officeDlg = page.getByRole("dialog", { name: "其他交易" });
    await expect(officeDlg).toBeVisible();
    await expect(officeDlg.getByText("人手入行")).toHaveCount(0);
    await officeDlg.getByPlaceholder("搜尋條碼 / 貨品").fill("HCSNG001");
    await officeDlg.locator("button", { hasText: "HCSNG001" }).first().click();
    await officeDlg.locator('input[name="officeNotes"]').fill("破損報銷測試");
    await officeDlg.getByRole("button", { name: "完成" }).click();
    await expect(officeDlg.getByText(/已完成並落庫/)).toBeVisible();

    // Switch to Petty Cash tab -> simplified amount + Cheque + remarks -> 完成
    await officeDlg.getByRole("button", { name: "Petty Cash", exact: true }).click();
    await expect(officeDlg.getByText("Petty Cash 支出")).toBeVisible();
    await officeDlg.getByPlaceholder("輸入支出金額").fill("88");
    await officeDlg.getByRole("button", { name: "支票 (Cheque)", exact: true }).click();
    await officeDlg.locator('input[name="pettyNotes"]').fill("順豐寄付測試");
    await officeDlg.getByRole("button", { name: "完成" }).click();
    await expect(officeDlg.getByText(/已完成並落庫/)).toBeVisible();
    await officeDlg.getByRole("button", { name: "離開" }).click();
  });

  test("UI 15: Reviewer 20261201 — Unified Deposit/Split Button, 加訂/改訂/取消訂, Alipay & WeChat Pay, Held->Full-Paid 全數付清, & Legacy String Quick-Pick 報銷", async ({
    page,
  }) => {
    await openCashierHome(page);

    // 1. Combined tender bar button & e-wallets (MasterCard, 支付寶, WeChat Pay)
    await enterBarcodeOnPos(page, "210810");
    await page.getByRole("button", { name: /方法/ }).click();
    await expect(page.getByRole("button", { name: "落訂 / 部分付款 (付款二)", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "加入部分付款 (付款二)", exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "付款二", exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "落訂", exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "MasterCard", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "支付寶", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "WeChat Pay", exact: true })).toBeVisible();

    // 2. Create a held bill (擱置本單) -> verify 查單 shows ** 留單 ** initially
    await page.locator('button[title="重選"]').click();
    const holdDlg = page.getByRole("dialog", { name: "擱置 / 取消功能" });
    await expect(holdDlg).toBeVisible();
    await holdDlg.getByRole("button", { name: "擱置本單", exact: true }).click();
    await expect(page.getByText(/暫停單 .* 已儲存/)).toBeVisible();
    const statusText = await page.getByText(/暫停單 .* 已儲存/).innerText();
    const heldMatch = statusText.match(/R99\d{8,}/);
    expect(heldMatch).not.toBeNull();
    const heldInvoiceNo = heldMatch![0];

    await page.locator('button[title="查單"]').first().click();
    const qDlg = page.getByRole("dialog", { name: "查單" });
    await expect(qDlg).toBeVisible();
    await qDlg.getByRole("button", { name: "暫停單", exact: true }).click();
    await qDlg.locator("tbody tr", { hasText: heldInvoiceNo }).first().click();
    const printPortal = page.locator("#bill-query-print-sheet");
    await expect(printPortal).toContainText("** Unpaid **");
    await qDlg.getByRole("button", { name: "80mm", exact: true }).click();
    await expect(printPortal).toContainText("** 留單 **");
    await qDlg.getByRole("button", { name: "跟紙張", exact: true }).click();

    // 3. Load via 加訂 / 續付尾數 -> verify blue button is renamed to 加訂/改訂/取消訂 -> open DepositPaymentDialog
    await qDlg.getByRole("button", { name: "加訂/提貨", exact: true }).click();
    await qDlg.getByRole("button", { name: "加訂 / 續付尾數", exact: true }).click();
    await expect(page.getByTestId("deposit-topup-banner")).toContainText(heldInvoiceNo);
    const depositMgrBtn = page.getByRole("button", { name: "加訂/改訂/取消訂", exact: true });
    await expect(depositMgrBtn).toBeVisible();
    await depositMgrBtn.click();

    const depDlg = page.getByRole("dialog", { name: "付款 / 落訂管理" });
    await expect(depDlg).toBeVisible();
    await expect(depDlg.getByRole("button", { name: "支付寶", exact: true })).toBeVisible();
    await expect(depDlg.getByRole("button", { name: "WeChat Pay", exact: true })).toBeVisible();

    // Add partial HK$50 via 支付寶 (ALIPAY), then settle remaining HK$63 via WeChat Pay (WECHAT_PAY)
    await depDlg.getByRole("button", { name: "支付寶", exact: true }).click();
    await depDlg.locator('input[name="depositEditAmount"]').fill("50");
    await depDlg.locator('input[name="depositEditRemarks"]').fill("Alipay deposit");
    await depDlg.getByRole("button", { name: "確定訂金" }).click();
    await expect(depDlg.getByTestId("deposit-dlg-paid")).toHaveText("HK$50.00");
    await expect(depDlg.getByTestId("deposit-dlg-balance")).toHaveText("HK$63.00");

    await depDlg.getByRole("button", { name: "WeChat Pay", exact: true }).click();
    await depDlg.getByRole("button", { name: "尾數付款" }).click();
    await expect(depDlg.getByTestId("deposit-dlg-paid")).toHaveText("HK$113.00");
    await expect(depDlg.getByTestId("deposit-dlg-balance")).toHaveText("HK$0.00");
    await expect(depDlg).toContainText("支付寶");
    await expect(depDlg).toContainText("WeChat Pay");
    await depDlg.getByRole("button", { name: "離開" }).click();

    // Exit 加訂模式 cleanly via bottom bar 離開加訂 without duplicating
    await page.locator('button[title="離開加訂"]').click();

    // 4. Re-open 查單 on the formerly-held, now full-paid bill -> global formal layout shows ** Fully Paid **, 80mm shows ** 全數付清 ** / ** Paid in Full **
    await page.locator('button[title="查單"]').first().click();
    await expect(qDlg).toBeVisible();
    await qDlg.getByRole("button", { name: "所有單", exact: true }).click();
    await expect(qDlg.locator("table").last().locator("tbody tr").first()).toContainText(heldInvoiceNo);
    await qDlg.locator("tbody tr", { hasText: heldInvoiceNo }).first().click();
    await expect(qDlg.getByTestId("bill-query-preview-area")).toContainText("** Fully Paid **");
    await expect(printPortal).toContainText("** Fully Paid **");
    await expect(printPortal).toContainText("Alipay");
    await expect(printPortal).toContainText("WeChat Pay");
    await qDlg.getByRole("button", { name: "80mm", exact: true }).click();
    await expect(printPortal).toContainText("** 全數付清 **");
    await expect(printPortal).not.toContainText("** 留單 **");
    await expect(printPortal).toContainText("ALIPAY");
    await expect(printPortal).toContainText("WECHAT_PAY");
    await qDlg.locator('button[title="語文切換"]').click();
    await expect(printPortal).toContainText("** Paid in Full **");
    await qDlg.getByRole("button", { name: "離開", exact: true }).click();

    // 4b. Verify bottom-right 全單9折 button applies 10% across discountable items
    await enterBarcodeOnPos(page, "210810");
    await page.locator('button[title="全單9折"]').click();
    await expect(page.locator("tbody tr", { hasText: "210810" }).first().locator("td").nth(6)).toHaveText("10");
    await page.locator('button[title="取消項目"]').click();

    // 5. Legacy 報銷 (WRITE_OFF) screen with harp string category rail, octave sub-tabs, 5x5 string quick-pick, & keypad qty
    await page.getByRole("button", { name: /其他交易/ }).click();
    await page.getByRole("button", { name: "報銷", exact: true }).click();
    const officeDlg = page.getByRole("dialog", { name: "其他交易" });
    await expect(officeDlg).toBeVisible();
    await expect(officeDlg.getByTestId("writeoff-legacy-banner")).toHaveText("報銷");
    await expect(officeDlg.getByRole("button", { name: "下一頁報銷分類" })).toHaveCount(0);
    expect(await officeDlg.getByTestId("office-category-list").getByRole("button").count()).toBeGreaterThanOrEqual(17);
    await expect(officeDlg.getByRole("button", { name: "BOW BRAND PEDAL GUT", exact: true })).toBeVisible();
    await expect(officeDlg.getByRole("button", { name: "Burgundy", exact: true })).toBeVisible();

    await officeDlg.getByRole("button", { name: "1st", exact: true }).click();
    await officeDlg.getByRole("button", { name: /1st Oct E - No\. 1/ }).click();
    await officeDlg.getByTestId("writeoff-keypad-lcd").fill("2");
    await officeDlg.getByRole("button", { name: /數量/ }).click();
    await officeDlg.locator('input[name="officeNotes"]').fill("斷弦報銷測試");
    await officeDlg.getByRole("button", { name: "完成", exact: true }).click();
    await expect(officeDlg.getByText(/單據 T10\d{8,} 已完成並落庫/)).toBeVisible();
    await officeDlg.getByRole("button", { name: "離開", exact: true }).click();
  });

  test("UI 16: Reviewer 20261209 enhancements — Ctrl/Shift multi-select cart, adaptive print paper sizing, Harp Rental & Harplist multi-S/N workflow, and customer special product pricing", async ({
    page,
  }) => {
    await openCashierHome(page);

    const barcodeInput = page.getByPlaceholder("條碼", { exact: true });
    const cartRows = page.locator("tbody tr[data-line-id]");
    for (const sku of ["HCSPN003", "HCSPN004", "HCSPN005", "210810"]) {
      await barcodeInput.fill(sku);
      await barcodeInput.press("Enter");
      await expect(cartRows.filter({ hasText: sku })).toHaveCount(1);
    }
    await expect(cartRows).toHaveCount(4);

    // 1A. Shift+Click range multi-select, multi-item drag-and-drop & 下移, then batch delete via 取消項目
    await cartRows.filter({ hasText: "HCSPN005" }).first().click();
    await cartRows.filter({ hasText: "210810" }).first().click({ modifiers: ["Shift"] });
    const multiBar = page.getByTestId("multi-select-bar");
    await expect(multiBar).toContainText("已選取 2 項");

    // Drag the 2 selected rows (HCSPN005, 210810) onto the top row (HCSPN003) -> both move to top together
    await cartRows
      .filter({ hasText: "HCSPN005" })
      .first()
      .dragTo(cartRows.filter({ hasText: "HCSPN003" }).first(), {
        targetPosition: { x: 40, y: 4 },
      });
    await expect(cartRows.nth(0)).toContainText("HCSPN005");
    await expect(cartRows.nth(1)).toContainText("210810");
    await expect(cartRows.nth(2)).toContainText("HCSPN003");
    await expect(cartRows.nth(3)).toContainText("HCSPN004");
    await expect(multiBar).toContainText("已選取 2 項");

    // Clicking 下移 moves both selected rows down together
    await page.locator('button[title="下移項目 (Alt+↓)"]').click();
    await expect(cartRows.nth(0)).toContainText("HCSPN003");
    await expect(cartRows.nth(1)).toContainText("HCSPN005");
    await expect(cartRows.nth(2)).toContainText("210810");
    await expect(cartRows.nth(3)).toContainText("HCSPN004");

    await page.locator('button[title="取消項目"]').click();

    await expect(cartRows).toHaveCount(2);
    await expect(cartRows.filter({ hasText: "HCSPN003" })).toHaveCount(1);
    await expect(cartRows.filter({ hasText: "HCSPN004" })).toHaveCount(1);

    // 1B. Ctrl+Click subset multi-select & scoped discount (只套用已選)
    await barcodeInput.fill("HCSPN005");
    await barcodeInput.press("Enter");
    await expect(cartRows).toHaveCount(3);

    await cartRows.filter({ hasText: "HCSPN003" }).first().click();
    await cartRows.filter({ hasText: "HCSPN005" }).first().click({ modifiers: ["Control"] });
    await expect(multiBar).toContainText("已選取 2 項");

    await page.locator('button[title="優惠"]').click();
    await expect(page.getByRole("button", { name: "只套用已選 (2 項)" })).toBeVisible();
    await page.getByRole("button", { name: "VIP 9折 (10%)" }).click();

    await expect(cartRows.filter({ hasText: "HCSPN003" }).first().locator("td").nth(6)).toHaveText("10");
    await expect(cartRows.filter({ hasText: "HCSPN005" }).first().locator("td").nth(6)).toHaveText("10");
    await expect(cartRows.filter({ hasText: "HCSPN004" }).first().locator("td").nth(6)).toHaveText("");

    // Clear cart
    await page.locator('button[title="重選"]').click();
    const holdDlg = page.getByRole("dialog", { name: "擱置 / 取消功能" });
    await expect(holdDlg).toBeVisible();
    await holdDlg.getByRole("button", { name: "取消本單", exact: true }).click();
    await expect(cartRows).toHaveCount(0);

    // 2. Adaptive Paper Print Sizing in 查單
    await page.locator('button[title="查單"]').first().click();
    const qDlg = page.getByRole("dialog", { name: "查單" });
    await expect(qDlg).toBeVisible();
    await qDlg.getByRole("button", { name: "最後30單", exact: true }).click();
    await expect(qDlg.locator("tbody tr td").nth(2)).toBeVisible();
    await qDlg.locator("tbody tr").first().click();
    await qDlg.getByRole("button", { name: "A4", exact: true }).click();
    const printPortal = page.locator("#bill-query-print-sheet");
    await expect(printPortal.locator(".pos-adaptive-print-doc")).toHaveCount(1);
    const styleCss = await printPortal.locator("style").textContent();
    expect(styleCss ?? "").toContain("A4 portrait");
    await qDlg.getByRole("button", { name: "離開", exact: true }).click();

    // 3. Multi-S/N Harp Goods Receipt (到貨) + 豎琴 Dialog (Harplist & Harp Rental) + POS S/N Picker
    await page.getByRole("button", { name: /其他交易/ }).click();
    await page.getByRole("button", { name: "到貨", exact: true }).click();
    const officeDlg = page.getByRole("dialog", { name: "其他交易" });
    await expect(officeDlg).toBeVisible();
    await expect(officeDlg.getByTestId("goods-receipt-legacy-banner")).toHaveText("到貨");
    expect(await officeDlg.getByTestId("office-category-list").getByRole("button").count()).toBeGreaterThanOrEqual(17);

    const searchBox = officeDlg.getByPlaceholder("搜尋條碼 / 貨品");
    await searchBox.fill("HCSVL140");
    await expect(officeDlg.getByRole("button", { name: /HCSVL140/ })).toBeVisible();
    await officeDlg.getByRole("button", { name: /HCSVL140/ }).first().click();
    await officeDlg.locator('input[aria-label="琴身序號 HCSVL140 #1"]').fill("E2E-L12345");

    await searchBox.fill("HCSVL141");
    await expect(officeDlg.getByRole("button", { name: /HCSVL141/ })).toBeVisible();
    await officeDlg.getByRole("button", { name: /HCSVL141/ }).first().click();
    const h141Row = officeDlg.locator("tbody tr", { hasText: "HCSVL141" });
    await h141Row.locator('input[type="number"]').first().fill("2");
    await officeDlg.locator('input[aria-label="琴身序號 HCSVL141 #1"]').fill("E2E-L12346");
    await officeDlg.locator('input[aria-label="琴身序號 HCSVL141 #2"]').fill("E2E-L12347");

    await officeDlg.getByRole("button", { name: "完成", exact: true }).click();
    await expect(officeDlg.getByText(/單據 T01\d{8,} 已完成並落庫/)).toBeVisible();
    await officeDlg.getByRole("button", { name: "離開", exact: true }).click();

    await page.locator('button[title="豎琴"]').click();
    const harpDlg = page.getByRole("dialog", { name: "豎琴管理" });
    await expect(harpDlg).toBeVisible();
    await expect(harpDlg.getByText("E2E-L12346")).toBeVisible();
    await expect(harpDlg.getByText("E2E-L12347")).toBeVisible();
    await harpDlg.getByRole("button", { name: /已出租豎琴表 Harp Rental/ }).click();
    await expect(harpDlg.locator("tbody tr").first()).toBeVisible();
    await harpDlg.getByRole("button", { name: "離開", exact: true }).click();

    // Scan HCSVL141 -> real-time S/N picker pops up, allowing two separate serialized rows for same SKU
    await barcodeInput.fill("HCSVL141");
    await barcodeInput.press("Enter");
    const snDlg = page.getByRole("dialog", { name: "選擇豎琴序號" });
    await expect(snDlg).toBeVisible();
    await expect(snDlg.getByText("E2E-L12346")).toBeVisible();
    await expect(snDlg.getByText("E2E-L12347")).toBeVisible();
    await snDlg.getByRole("button", { name: /E2E-L12346/ }).click();
    await expect(cartRows.filter({ hasText: "S/N:E2E-L12346" })).toHaveCount(1);

    await barcodeInput.fill("HCSVL141");
    await barcodeInput.press("Enter");
    await expect(snDlg).toBeVisible();
    await snDlg.getByRole("button", { name: /E2E-L12347/ }).click();
    await expect(cartRows.filter({ hasText: "S/N:E2E-L12347" })).toHaveCount(1);
    await expect(cartRows).toHaveCount(2);

    // Clear cart
    await page.locator('button[title="重選"]').click();
    await holdDlg.getByRole("button", { name: "取消本單", exact: true }).click();
    await expect(cartRows).toHaveCount(0);

    // 4. Customer Special Product Pricing (POS 會員 + 優惠 + auto-apply on scan + Back Office pages)
    await page.locator('button[title="零售"]').click();
    await page.locator('button[title="會員"]').click();
    const firstMemberRow = page.locator("div.w-\\[42\\%\\] table tbody tr").first();
    await expect(firstMemberRow).toBeVisible();
    await firstMemberRow.click();

    await page.locator('button[title="優惠"]').click();
    await page.getByRole("button", { name: "+ 新增/修改客戶特價" }).click();
    await page.locator('input[name="custSpecialSku"]').fill("HCSPN003");
    await page.locator('select[name="custSpecialMode"]').selectOption("PRICE");
    await page.locator('input[name="custSpecialValue"]').fill("32");
    await page.locator('input[name="custSpecialRemarks"]').fill("E2E VIP price");
    await page.getByRole("button", { name: "儲存客戶特價", exact: true }).click();
    await expect(page.getByText(/特價 HK\$32\.00/)).toBeVisible();

    await barcodeInput.fill("HCSPN003");
    await barcodeInput.press("Enter");
    const spCartRow = cartRows.filter({ hasText: "HCSPN003" }).first();
    await expect(spCartRow).toContainText("客戶特價");
    await expect(spCartRow.locator("td").nth(5)).toHaveText("HK$32.00");

    // Clear cart cleanly before navigating away
    await page.locator('button[title="重選"]').click();
    await holdDlg.getByRole("button", { name: "取消本單", exact: true }).click();

    // Verify Back Office Harps & Customer Special Prices pages
    await page.goto("/backoffice/harps");
    await expect(page.getByText("豎琴管理中心")).toBeVisible();

    await page.goto("/backoffice/customers");
    await expect(page.getByText("CRM Customers & Bonus Points")).toBeVisible();
    await page.locator("table tbody tr").first().click();
    await expect(page.getByText("Customer Special Product Prices (客戶專屬特別價錢)")).toBeVisible();
  });

  test("UI 2026-12-19 Reviewer Feedback: Standalone Octopus, Expandable Preview, Full-Page Printout, Bottom Bar, Single-Page Categories & Legacy Doc Nos", async ({
    page,
  }) => {
    await openCashierHome(page);

    // 4. Bottom bar: 選價 removed, 離開加訂 present (disabled outside add-order mode)
    await expect(page.locator('button[title="選價"]')).toHaveCount(0);
    await expect(page.locator('button[title="離開加訂"]')).toBeVisible();
    await expect(page.locator('button[title="離開加訂"]')).toBeDisabled();

    // 5. Right-hand product categories: all 17 categories on one page without pagination
    await page.locator('button[title="按鈕"]').click();
    await expect(page.getByRole("button", { name: "下一頁分類" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "上一頁分類" })).toHaveCount(0);
    const catList = page.getByTestId("quickpick-category-list");
    expect(await catList.getByRole("button").count()).toBeGreaterThanOrEqual(17);
    await expect(catList.getByRole("button", { name: "BOW BRAND PEDAL GUT", exact: true })).toBeVisible();
    await expect(catList.getByRole("button", { name: "SIPARIO LEVER WIRE", exact: true })).toBeVisible();
    await expect(catList.getByRole("button", { name: "Sipario Silkgut", exact: true })).toBeVisible();

    // 1. Standalone Octopus payment (no bridge tap required) & 6. Legacy retail doc number R99011XXXXX
    await enterBarcodeOnPos(page, "210810");
    await page.getByRole("button", { name: /方法/ }).click();
    await page.getByRole("button", { name: /八達通/ }).click();
    fs.mkdirSync("test-results", { recursive: true });
    await page.screenshot({ path: "test-results/review-pos-main.png" });
    await page.locator('button[title="完成"]').click();
    const okDlg = page.getByRole("dialog", { name: "系統訊息 - 000" });
    await expect(okDlg).toBeVisible();
    const okText = await okDlg.innerText();
    const r99Match = okText.match(/R99011\d{5,}/);
    expect(r99Match).not.toBeNull();
    const newInvoiceNo = r99Match![0];
    await okDlg.getByRole("button", { name: "離開" }).click();

    // 2. 查單 invoice preview expands when clicked and collapses on second click
    await page.locator('button[title="查單"]').first().click();
    const qDlg = page.getByRole("dialog", { name: "查單" });
    await expect(qDlg).toBeVisible();
    // Verify newly synced 2026-12-19 Shop1 legacy bill R9901128592 (from RL R992612190110128592) is visible in 查單
    await qDlg.locator("tbody tr", { hasText: "R9901128592" }).first().waitFor({ state: "visible" });
    await qDlg.locator("tbody tr", { hasText: newInvoiceNo }).first().click();
    await expect(qDlg.getByTestId("bill-query-preview-area")).toContainText(newInvoiceNo);
    // Verify 查單 preview follows global FormalInvoiceSheet layout
    await expect(qDlg.getByTestId("formal-invoice-sheet")).toBeVisible();
    for (const hdr of ["Prod Code", "Item Description", "Unit Price", "Discount", "Qty", "Amt."]) {
      await expect(qDlg.getByTestId("invoice-items-table").locator("th", { hasText: hdr })).toBeVisible();
    }
    const pane = qDlg.getByTestId("bill-query-preview-pane");
    const collapsedBox = (await pane.boundingBox())!;
    expect(collapsedBox.width).toBeGreaterThanOrEqual(360);
    await qDlg.getByTestId("bill-query-preview-area").click();
    await page.waitForTimeout(220);
    const expandedBox = (await pane.boundingBox())!;
    expect(expandedBox.width).toBeGreaterThan(collapsedBox.width + 200);
    await page.screenshot({ path: "test-results/review-bill-query-expanded.png" });
    // Toggle back down
    await qDlg.getByTestId("bill-query-preview-area").click();
    await page.waitForTimeout(220);
    const recollapsedBox = (await pane.boundingBox())!;
    expect(recollapsedBox.width).toBeLessThan(expandedBox.width - 200);

    // 3. Print layout check (查單 A4 sheet & Letter sheet & /invoices/[no]/print): footer stays at bottom, single page
    await qDlg.getByRole("button", { name: "A4", exact: true }).click();
    const a4PdfBuf = await page.pdf({ format: "A4", printBackground: true, displayHeaderFooter: true });
    const a4NoHdrPdfBuf = await page.pdf({ format: "A4", printBackground: true, displayHeaderFooter: false });
    const a4Pages = (a4PdfBuf.toString("latin1").match(/\/Type\s*\/Page\b/g) ?? []).length;
    expect(a4Pages).toBe(1);
    expect(Math.abs(a4PdfBuf.length - a4NoHdrPdfBuf.length)).toBeLessThan(1024);
    const letterPdfBuf = await page.pdf({ format: "Letter", printBackground: true });
    const letterPages = (letterPdfBuf.toString("latin1").match(/\/Type\s*\/Page\b/g) ?? []).length;
    expect(letterPages).toBe(1);
    await page.emulateMedia({ media: "print" });
    const layoutMetrics = await page.evaluate(() => {
      const sheet = document.querySelector("#bill-query-print-sheet .pos-adaptive-print-doc") as HTMLElement | null;
      const footer = document.querySelector("#bill-query-print-sheet .pos-print-footer") as HTMLElement | null;
      if (!sheet || !footer) return null;
      const sr = sheet.getBoundingClientRect();
      const fr = footer.getBoundingClientRect();
      return {
        sheetHeight: sr.height,
        footerBottomOffset: sr.bottom - fr.bottom,
        footerTopRatio: (fr.top - sr.top) / sr.height,
      };
    });
    expect(layoutMetrics).not.toBeNull();
    expect(layoutMetrics!.sheetHeight).toBeGreaterThan(950);
    expect(layoutMetrics!.footerBottomOffset).toBeLessThan(40);
    expect(layoutMetrics!.footerTopRatio).toBeGreaterThan(0.6);
    await page.emulateMedia({ media: null });

    // Also verify /invoices/[no]/print A4 layout & annotated invoice specifications
    await page.goto(`/invoices/${encodeURIComponent(newInvoiceNo)}/print`);
    await expect(page.getByText(newInvoiceNo).first()).toBeVisible();
    expect(await page.title()).toBe(newInvoiceNo);
    await expect(page.getByText("OCTOPUS")).toBeVisible();

    // 5cm x 3cm logo box (~189px x 113.4px at 96 DPI)
    const logoBox = (await page.getByTestId("invoice-harp-logo").boundingBox())!;
    expect(logoBox).not.toBeNull();
    expect(logoBox.width).toBeGreaterThanOrEqual(185);
    expect(logoBox.width).toBeLessThanOrEqual(193);
    expect(logoBox.height).toBeGreaterThanOrEqual(110);
    expect(logoBox.height).toBeLessThanOrEqual(117);

    // Top-right company address
    await expect(page.getByText("2016,2/F", { exact: true })).toBeVisible();
    await expect(page.getByText("United Center", { exact: true })).toBeVisible();
    await expect(page.getByText("95 Queensway, Admiralty", { exact: true })).toBeVisible();
    await expect(page.getByText("Hong Kong", { exact: true })).toBeVisible();

    // Heading & Receipt toggle button
    const docHeading = page.getByTestId("invoice-doc-heading");
    await expect(docHeading).toHaveText("Invoice");
    await page.getByRole("button", { name: "Receipt", exact: true }).click();
    await expect(docHeading).toHaveText("Receipt");
    await page.getByRole("button", { name: "Invoice", exact: true }).click();
    await expect(docHeading).toHaveText("Invoice");

    // 6-column table headers (Prod Code, Item Description, Unit Price, Discount, Qty, Amt.)
    const itemsTable = page.getByTestId("invoice-items-table");
    for (const hdr of ["Prod Code", "Item Description", "Unit Price", "Discount", "Qty", "Amt."]) {
      await expect(itemsTable.locator("th", { hasText: hdr })).toBeVisible();
    }
    await expect(itemsTable.locator("th", { hasText: "Line Total" })).toHaveCount(0);

    // Bottom summary labels & currency selector (default HK, switchable to RMB / USD)
    const totalsBox = page.getByTestId("invoice-totals-summary");
    for (const lbl of ["Subtotal:", "Discount:", "Total:", "Deposit:", "Balance:"]) {
      await expect(totalsBox.getByText(lbl, { exact: true })).toBeVisible();
    }
    await expect(page.getByText(/Total Qty:/)).toBeVisible();
    await expect(page.getByText("Tender", { exact: true })).toBeVisible();

    const totalVal = page.getByTestId("invoice-total-value");
    await expect(totalVal).toContainText("HK $");
    const curSel = page.getByTestId("invoice-currency-selector");
    await curSel.getByRole("button", { name: "RMB", exact: true }).click();
    await expect(totalVal).toContainText("RMB ¥");
    await curSel.getByRole("button", { name: "USD", exact: true }).click();
    await expect(totalVal).toContainText("USD $");
    await curSel.getByRole("button", { name: "HK", exact: true }).click();
    await expect(totalVal).toContainText("HK $");

    // Footer bank, terms, staff, contact (Whatsapp replaces Fax)
    await expect(page.getByText("Bank Name: Hang Seng Bank LTD")).toBeVisible();
    await expect(page.getByText(/Terms:/)).toBeVisible();
    await expect(page.getByText("Staff:", { exact: true })).toBeVisible();
    await expect(page.getByText(/Tel: 25293039/)).toBeVisible();
    await expect(page.getByText(/Whatsapp: 9438 9605/)).toBeVisible();
    await expect(page.getByText(/25297989/)).toHaveCount(0);

    const formalA4Pdf = await page.pdf({ format: "A4", printBackground: true, displayHeaderFooter: true });
    const formalA4NoHdrPdf = await page.pdf({ format: "A4", printBackground: true, displayHeaderFooter: false });
    const formalPages = (formalA4Pdf.toString("latin1").match(/\/Type\s*\/Page\b/g) ?? []).length;
    expect(formalPages).toBe(1);
    // Empty @page margin boxes suppress browser-injected headers/footers even when displayHeaderFooter=true
    expect(Math.abs(formalA4Pdf.length - formalA4NoHdrPdf.length)).toBeLessThan(1024);
    fs.writeFileSync("test-results/review-invoice-a4.pdf", a4PdfBuf);
    fs.writeFileSync("test-results/review-formal-a4.pdf", formalA4Pdf);

    // Verify ALL 10 standalone tenders + 付款一 (with Octopus deposit) -> DepositPaymentDialog -> /invoices OCTOPUS option
    await openCashierHome(page);
    const allStandaloneTenders = [
      "現金",
      "八達通",
      "Visa",
      "MasterCard",
      "支付寶",
      "WeChat Pay",
      "銀聯",
      "Bank Transfer",
      "AE",
      "Cheque",
    ];
    for (const tenderLabel of allStandaloneTenders) {
      await enterBarcodeOnPos(page, "210810");
      await page.getByRole("button", { name: /方法/ }).click();
      await page.getByRole("button", { name: tenderLabel, exact: true }).click();
      await page.locator('button[title="完成"]').click();
      const dlg = page.getByRole("dialog", { name: "系統訊息 - 000" });
      await expect(dlg).toBeVisible();
      const txt = await dlg.innerText();
      expect(txt).toMatch(/R99011\d{5,}/);
      await dlg.getByRole("button", { name: "離開" }).click();
    }

    // 付款一 (UNPAID_INVOICE) with initial OCTOPUS deposit HK$50.00 -> T23011XXXXX PARTIAL
    await enterBarcodeOnPos(page, "210810");
    await page.getByRole("button", { name: /方法/ }).click();
    await page.getByRole("button", { name: "付款一", exact: true }).click();
    await page.getByLabel("訂金方式").selectOption("OCTOPUS");
    await page.getByLabel("訂金", { exact: true }).fill("50");
    await page.locator('button[title="完成"]').click();
    const invOkDlg = page.getByRole("dialog", { name: "系統訊息 - 000" });
    await expect(invOkDlg).toBeVisible();
    const invTxt = await invOkDlg.innerText();
    const t23Match = invTxt.match(/T23011\d{5,}/);
    expect(t23Match).not.toBeNull();
    expect(invTxt).toContain("PARTIAL");
    const invNo = t23Match![0];
    await invOkDlg.getByRole("button", { name: "離開" }).click();

    // Open 查單 -> 加訂/提貨 -> 加訂/改訂/取消訂 -> settle remaining HK$63.00 via WeChat Pay
    await page.locator('button[title="查單"]').first().click();
    const queryDlg = page.getByRole("dialog", { name: "查單" });
    await expect(queryDlg).toBeVisible();
    await queryDlg.locator("tbody tr", { hasText: invNo }).first().click();
    await queryDlg.getByRole("button", { name: "加訂/提貨", exact: true }).click();
    await queryDlg.getByRole("button", { name: "加訂/改訂/取消訂", exact: true }).click();
    const depDlg = page.getByRole("dialog", { name: "付款 / 落訂管理" });
    await expect(depDlg).toBeVisible();
    await depDlg.getByRole("button", { name: "WeChat Pay", exact: true }).click();
    await depDlg.locator('input[name="depositEditAmount"]').fill("63");
    await depDlg.getByRole("button", { name: "確定訂金", exact: true }).click();
    await expect(depDlg).toContainText("已結清");
    await depDlg.getByRole("button", { name: "離開", exact: true }).click();
    await queryDlg.getByRole("button", { name: "離開" }).click();

    // Verify /invoices AR settlement dropdown includes OCTOPUS
    await page.goto("/invoices");
    await expect(page.locator('select option[value="OCTOPUS"]')).toHaveCount(1);
  });

  test("UI 2026-12-21 Reviewer Feedback: Product Maint, Main/Sub-Categories & Inline POS Quick-Pick [+] / [-]", async ({
    page,
  }) => {
    // 1. Back Office /backoffice/categories: verify 29 主分類 & 副分類 master-detail
    await page.goto("/backoffice/categories");
    await expect(page.getByText(/主分類 \[29\]/)).toBeVisible();
    await page.getByRole("row", { name: /Pedal Wire/ }).click();
    await expect(page.getByText(/副分類 - Pedal Wire \[3\]/)).toBeVisible();
    await expect(page.getByRole("cell", { name: "5th", exact: true }).first()).toBeVisible();
    await expect(page.getByRole("cell", { name: "6th", exact: true }).first()).toBeVisible();
    await expect(page.getByRole("cell", { name: "7th", exact: true }).first()).toBeVisible();
    await page.screenshot({ path: "test-results/review-20261221-categories.png" });

    // 2. Back Office /backoffice/products: create a product with Maint3.0 fields & verify it saves
    await page.goto("/backoffice/products");
    await page.getByRole("button", { name: "+ 新增貨品" }).click();
    await page.locator('input[name="productBarcode"]').fill("UI21-TEST-01");
    await page.locator('input[name="productNameZh"]').fill("UI21 測試配件");
    await page.locator('input[name="productShortName"]').fill("UI21配件");
    await page.locator('input[name="productBrand"]').fill("Salvi");
    await page.locator('input[name="productSellPrice"]').fill("250");
    await page.getByRole("button", { name: "Save Product" }).click();
    await expect(page.getByText("Created product UI21-TEST-01")).toBeVisible();
    await page.screenshot({ path: "test-results/review-20261221-products.png" });

    // 3. In-POS 按鈕 panel: inline [+] / [-] for right-hand category, sub-tab, and quick-pick item button
    await openCashierHome(page);
    await page.locator('button[title="按鈕"]').click();
    const catList = page.getByTestId("quickpick-category-list");
    expect(await catList.getByRole("button").count()).toBeGreaterThanOrEqual(17);
    await page.screenshot({ path: "test-results/review-20261221-pos-buttons.png" });

    // 3a. Add a new POS right-hand button category using [+]
    await page.getByTestId("pos-add-menu-cat").click();
    const catDlg = page.getByRole("dialog", { name: "新增 POS 右面按鈕分類" });
    await catDlg.getByRole("button", { name: "建立新分類" }).click();
    await catDlg.locator('input[name="newPosCatZh"]').fill("UI21自訂分類");
    await catDlg.getByRole("button", { name: "確定加入" }).click();
    await expect(catList.getByRole("button", { name: "UI21自訂分類", exact: true })).toBeVisible();

    // 3b. Add a sub-category tab using [+]
    await page.getByTestId("pos-add-subtab").click();
    const tabDlg = page.getByRole("dialog", { name: "新增副分類分頁" });
    await tabDlg.locator('input[name="newPosTabZh"]').fill("熱賣");
    await tabDlg.getByRole("button", { name: "確定新增" }).click();
    await expect(page.getByRole("button", { name: "熱賣", exact: true })).toBeVisible();

    // 3c. Add a quick-pick product button (creating a new product inline!) using [+ 加貨品]
    await page.getByTestId("pos-add-quickpick-item").click();
    const slotDlg = page.getByRole("dialog", { name: "新增或修改快捷貨品按鈕" });
    await slotDlg.getByRole("button", { name: "直接新增貨品並加入" }).click();
    await slotDlg.locator('input[name="quickNewSku"]').fill("UI21-BTN-99");
    await slotDlg.locator('input[name="quickNewNameZh"]').fill("UI21自訂按鈕貨品");
    await slotDlg.locator('input[name="quickNewPrice"]').fill("99");
    await slotDlg.getByRole("button", { name: "儲存按鈕" }).click();
    const newBtn = page.getByRole("button", { name: /UI21自訂按鈕貨品/ });
    await expect(newBtn).toBeVisible();

    // Click the newly created quick-pick button to ring it into the POS cart
    await newBtn.click();
    await expect(page.locator("tbody tr", { hasText: "UI21-BTN-99" })).toBeVisible();
    await expect(page.locator("tbody tr", { hasText: "UI21-BTN-99" })).toContainText("HK$99.00");

    // 3d. Remove the button via [− 刪改按鈕], then remove the category via right-rail [−]
    await page.getByTestId("pos-toggle-quickpick-edit").click();
    await page.getByTestId("pos-remove-quickpick-slot-1").click();
    await expect(page.getByRole("button", { name: /UI21自訂按鈕貨品/ })).toHaveCount(0);
    await page.getByTestId("pos-toggle-quickpick-edit").click();

    await page.getByTestId("pos-remove-menu-cat").click();
    await page.getByRole("dialog", { name: "移除 POS 按鈕分類" }).getByRole("button", { name: "確定" }).click();
    await expect(catList.getByRole("button", { name: "UI21自訂分類", exact: true })).toHaveCount(0);
    await expect(catList.getByRole("button")).toHaveCount(17);
  });

  test("UI BOSMaint full parity: staff, work, settings tabs, customers XC=54, C2/C3 & batch labels, reports & stocktake Excel", async ({ page }) => {
    // 1. /backoffice/staff
    await page.goto("/backoffice/staff");
    await expect(page.getByText("職員管理 (BOSMaint 10801 Staff)")).toBeVisible();
    await expect(page.getByRole("cell", { name: "Morris", exact: true })).toBeVisible();

    // 2. /backoffice/work
    await page.goto("/backoffice/work");
    await expect(page.getByText("BOS 工作夾")).toBeVisible();
    await page.getByRole("button", { name: /模板 \(Templates\)/ }).click();
    await expect(page.getByText("單據模板列表")).toBeVisible();

    // 3. /backoffice/settings 4 tabs
    await page.goto("/backoffice/settings");
    await expect(page.getByRole("heading", { name: /Invoice & Terminal Settings/ })).toBeVisible();
    await expect(page.locator('form[data-loaded="true"]')).toBeVisible();
    await page.getByRole("button", { name: /分店與終端/ }).click();
    await expect(page.getByText("收銀機終端 (Terminals)")).toBeVisible();
    await page.getByRole("button", { name: /權限矩陣/ }).click();
    await expect(page.getByText("角色功能與交易權限矩陣")).toBeVisible();
    await page.getByRole("button", { name: /主檔與 CRM 規則/ }).click();
    await expect(page.getByText("送貨地區及原因預設清單")).toBeVisible();

    // 4. /backoffice/customers point adjustment UI (XC=54)
    await page.goto("/backoffice/customers");
    await page.locator("tbody tr").first().click();
    await expect(page.getByText("積分調整 (XC=54 Point Adjustment)")).toBeVisible();

    // 5. /backoffice/products C2/C3 filters + Batch Labels tab
    await page.goto("/backoffice/products");
    await expect(page.getByLabel("Filter Composer C2")).toBeVisible();
    await expect(page.getByLabel("Filter Publisher C3")).toBeVisible();
    await page.getByRole("button", { name: /4\. 批量條碼標籤/ }).click();
    await expect(page.getByText("批量條碼標籤佇列")).toBeVisible();

    // 6. /backoffice/reports shows all 23 reports & zero CSV buttons
    await page.goto("/backoffice/reports");
    await expect(page.getByRole("button", { name: /CSV/i })).toHaveCount(0);
    await expect(page.getByText("舊版標準報表 (23 份)")).toBeVisible();
    await page.getByRole("button", { name: /Monthly Sales by Cat/ }).click();
    await expect(page.getByText("每月分類銷售額報表")).toBeVisible();

    // 7. /backoffice/stock stocktake Excel import & 未盤點設為 0
    await page.goto("/backoffice/stock");
    await page.getByRole("button", { name: "輸入點存" }).click();
    await expect(page.getByRole("button", { name: "下載盤點範本 Excel" })).toBeVisible();
    await expect(page.getByRole("button", { name: "匯入盤點 Excel" })).toBeVisible();
    await expect(page.getByRole("button", { name: "未盤點設為 0" })).toBeVisible();
    await expect(page.getByRole("button", { name: /CSV/i })).toHaveCount(0);
  });

  test("UI eRunMaint full parity: promotions, products bulk/scheduled, suppliers, customers CRM, settings tabs 5-6 & allstat favorites", async ({ page }) => {
    // 1. /backoffice/promotions
    await page.goto("/backoffice/promotions");
    await expect(page.getByText(/折扣公式 & 優惠券管理/)).toBeVisible();
    await expect(page.getByRole("button", { name: /CSV/i })).toHaveCount(0);
    await page.getByRole("button", { name: /2\. 優惠券管理/ }).click();
    await expect(page.getByText(/優惠券清單/)).toBeVisible();

    // 2. /backoffice/products eRunMaint fields & Excel actions
    await page.goto("/backoffice/products");
    await expect(page.getByText("貨架位置 (LOC)")).toBeVisible();
    await expect(page.getByText("預設新售價 (NSEP)")).toBeVisible();
    await expect(page.getByRole("button", { name: "設為明日" })).toBeVisible();
    await expect(page.getByRole("button", { name: "匯出全部貨品 Excel" })).toBeVisible();
    await expect(page.getByRole("button", { name: "下載貨品範本 Excel" })).toBeVisible();
    await expect(page.getByRole("button", { name: "匯入貨品 Excel" })).toBeVisible();
    await expect(page.getByRole("button", { name: "套用已到期新售價" })).toBeVisible();
    await expect(page.getByRole("button", { name: "分類批量調價 (新價明日生效)" })).toBeVisible();

    // 3. /backoffice/suppliers extended columns & Excel actions
    await page.goto("/backoffice/suppliers");
    await expect(page.getByRole("button", { name: "匯出供應商 Excel" })).toBeVisible();
    await expect(page.getByRole("button", { name: "匯入供應商 Excel" })).toBeVisible();
    await expect(page.getByRole("columnheader", { name: /Contact \(MC\)/ })).toBeVisible();
    await expect(page.getByRole("columnheader", { name: /Tel 2 \/ Fax/ })).toBeVisible();

    // 4. /backoffice/customers extended fields, SCPartyDetail & RWCards
    await page.goto("/backoffice/customers");
    await expect(page.getByRole("button", { name: "匯出會員 Excel" })).toBeVisible();
    await expect(page.getByLabel("District")).toBeVisible();
    await page.locator("tbody tr").first().click();
    await expect(page.getByText("消費統計摘要 (SCPartyDetail)")).toBeVisible();
    await expect(page.getByText("會員多卡管理 (RWCards)")).toBeVisible();

    // 5. /backoffice/settings Tabs 5 & 6
    await page.goto("/backoffice/settings");
    await expect(page.locator('form[data-loaded="true"]')).toBeVisible();
    await page.getByRole("button", { name: /5\. 收銀機參數/ }).click();
    await expect(page.getByText(/快速折扣原因|收銀機參數/)).toBeVisible();
    await page.getByRole("button", { name: /6\. 技術與維護/ }).click();
    await expect(page.getByRole("button", { name: "運算平均成本 (KY=83)" })).toBeVisible();
    await expect(page.getByRole("button", { name: "更新中間檔 (KY=80)" })).toBeVisible();
    await expect(page.getByRole("button", { name: "立即執行資料庫備份 (KY=29)" })).toBeVisible();

    // 6. /backoffice/reports 萬用銷售統計 new dimensions & zero CSV buttons
    await page.goto("/backoffice/reports");
    await expect(page.getByRole("button", { name: /CSV/i })).toHaveCount(0);
    await page.getByRole("button", { name: /萬用銷售統計/ }).click();
    await expect(page.getByRole("button", { name: "儲存至我的最愛" })).toBeVisible();
    const grpSelect = page.locator("select").filter({ hasText: "作曲家" }).first();
    await expect(grpSelect).toBeVisible();
    await grpSelect.selectOption("c2");
    await expect(page.getByRole("button", { name: /CSV/i })).toHaveCount(0);
  });

  test("UI Settings end-to-end wiring: bank instructions -> print/AR, presets -> dialogs, grade discount, maxChgPriceAmt, printer flags & POS coupon", async ({ page }) => {
    // 1. Save Tab 1 Left Form (custom bank + FPS ID) -> verify on /invoices & /invoices/[no]/print -> restore Right Form
    await page.goto("/backoffice/settings");
    await expect(page.locator('form[data-loaded="true"]')).toBeVisible();
    await page.locator('input[name="bankName"]').fill("BOC Wiring Test Bank");
    await page.locator('input[name="fpsId"]').fill("99887766");
    await page.getByRole("button", { name: "Save Invoice Bank Settings" }).click();
    await expect(page.getByText(/Saved printed invoice bank transfer instructions/)).toBeVisible();

    await page.goto("/invoices");
    await page.getByRole("button", { name: "All", exact: true }).click();
    await expect(page.getByText("BOC Wiring Test Bank")).toBeVisible();
    await expect(page.getByText("99887766")).toBeVisible();
    await page.getByRole("link", { name: "Print" }).first().click();
    await page.waitForURL("**/invoices/**/print");
    const samplePrintUrl = page.url();
    await expect(page.getByText("Bank Name: BOC Wiring Test Bank")).toBeVisible();
    await expect(page.getByText(/FPS ID: 99887766/)).toBeVisible();

    // Restore Right Form authority (Hang Seng Bank LTD)
    await page.goto("/backoffice/settings");
    await expect(page.locator('form[data-loaded="true"]')).toBeVisible();
    await page.getByRole("button", { name: "儲存收據範本與店舖資料" }).click();
    await expect(page.getByText(/已儲存收據 \/ 發票列印範本/)).toBeVisible();

    // 2. Customize bos_lookup_presets -> verify chips in 查單 -> 取消 & 其他交易 -> 報銷
    const origLookups = (await (await page.request.get("/api/bos-admin?section=lookups")).json()) as {
      presets: {
        deliveryDistricts: string[];
        cancelReasons: string[];
        returnReasons: string[];
        disposalReasons: string[];
        adjustmentReasons: string[];
      };
      customerGrades: Array<{ id: number; nameZh: string; nameEn: string; defaultDiscountRate: number }>;
    };
    await page.request.post("/api/bos-admin", {
      data: {
        action: "save_lookup_presets",
        presets: {
          ...origLookups.presets,
          cancelReasons: ["測試取消原因A", "客人取消"],
          deliveryDistricts: ["測試地區X", "Hong Kong Island"],
          disposalReasons: ["測試報銷原因Z"],
        },
      },
    });

    await openCashierHome(page);
    await enterBarcodeOnPos(page, "210810");
    await page.getByRole("button", { name: /送貨/ }).click();
    await page.getByRole("button", { name: /送貨設定/ }).click();
    await expect(page.getByRole("dialog", { name: "送貨設定" }).getByRole("button", { name: "測試地區X" })).toBeVisible();
    await page.getByRole("dialog", { name: "送貨設定" }).getByRole("button", { name: "離開" }).click();

    await page.locator('button[title="查單"]').first().click();
    const qDlg = page.getByRole("dialog", { name: "查單" });
    await qDlg.locator("tbody tr").first().click();
    await qDlg.getByRole("button", { name: "取消", exact: true }).click();
    await expect(qDlg.getByRole("button", { name: "測試取消原因A" })).toBeVisible();
    await qDlg.getByRole("button", { name: "返回", exact: true }).click();
    await qDlg.getByRole("button", { name: "離開" }).click();

    await page.getByRole("button", { name: /其他交易/ }).click();
    await page.getByRole("button", { name: "報銷", exact: true }).click();
    const offDlg = page.getByRole("dialog", { name: "其他交易" });
    await expect(offDlg.getByRole("button", { name: "測試報銷原因Z" })).toBeVisible();
    await offDlg.getByRole("button", { name: "離開" }).click();

    // 3. maxChgPriceAmt blocks excessive 改價 & coupon discounts cart in POS 優惠 panel
    const origErun = ((await (await page.request.get("/api/erun-maint?section=config")).json()) as {
      posParams: Record<string, unknown>;
    }).posParams;
    await page.request.post("/api/erun-maint", {
      data: { action: "save_pos_params", posParams: { ...origErun, maxChgPriceAmt: 500 } },
    });
    const genCpn = (await (await page.request.post("/api/erun-maint", {
      data: { action: "generate_coupons", prefix: "UICPN", count: 1, title: "UI $20 Coupon", faceValueHkd: 20, minSpendHkd: 50, expiryDate: "2027-12-31" },
    })).json()) as { generated: Array<{ code: string }> };
    const uiCouponCode = genCpn.generated[0]!.code;

    await openCashierHome(page);
    await enterBarcodeOnPos(page, "210810");
    await page.getByPlaceholder("條碼", { exact: true }).fill("999");
    await page.getByRole("button", { name: /改價/ }).click();
    await expect(page.getByRole("dialog", { name: "系統訊息 - 023" })).toBeVisible();
    await page.getByRole("dialog", { name: "系統訊息 - 023" }).getByRole("button", { name: "離開" }).click();

    await page.getByRole("button", { name: /優惠/ }).click();
    await page.locator('input[name="posCouponCode"]').fill(uiCouponCode);
    await page.getByRole("button", { name: "套用優惠券" }).click();
    await expect(page.getByText(new RegExp(`${uiCouponCode} \\(-HK\\$20\\.00\\)`))).toBeVisible();

    // Restore presets & erun_pos_params
    await page.request.post("/api/bos-admin", { data: { action: "save_lookup_presets", presets: origLookups.presets } });
    await page.request.post("/api/erun-maint", { data: { action: "save_pos_params", posParams: origErun } });

    // 4. Grade default discount rate auto-applies when selecting member of that grade
    const memberGrade = origLookups.customerGrades.find((g) => g.nameEn === "Member" || g.nameZh === "Member") ?? origLookups.customerGrades[0]!;
    await page.request.post("/api/bos-admin", {
      data: { action: "upsert_customer_grade", id: memberGrade.id, nameZh: memberGrade.nameZh, nameEn: memberGrade.nameEn, defaultDiscountRate: 0.1 },
    });
    await openCashierHome(page);
    await enterBarcodeOnPos(page, "210810");
    await page.getByRole("button", { name: /會員/ }).click();
    await page.getByPlaceholder("搜尋", { exact: false }).fill("Yeung Kam Yan");
    await page.locator("tbody tr", { hasText: "Yeung Kam Yan" }).first().click();
    await expect(page.locator("tbody tr", { hasText: "210810" })).toContainText("HK$101.70");

    // Restore grade rate
    await page.request.post("/api/bos-admin", {
      data: { action: "upsert_customer_grade", id: memberGrade.id, nameZh: memberGrade.nameZh, nameEn: memberGrade.nameEn, defaultDiscountRate: 0 },
    });

    // 5. Thermal printer flag (printCashier) toggles cashier line on /invoices/[no]/print
    const origPrinters = (
      (await (await page.request.get("/api/settings/printers")).json()) as {
        config: { advancedSettings: Record<string, unknown> } & Record<string, unknown>;
      }
    ).config;
    await page.request.post("/api/settings/printers", {
      data: {
        ...origPrinters,
        advancedSettings: { ...origPrinters.advancedSettings, printCashier: true },
      },
    });
    try {
      await page.goto(samplePrintUrl);
      await page.getByRole("button", { name: "80mm Thermal Receipt" }).click();
      await expect(page.getByText(/收銀員：/)).toBeVisible();
    } finally {
      await page.request.post("/api/settings/printers", { data: origPrinters });
    }
  });
});
