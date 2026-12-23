import mysql, { type Connection } from "mysql2/promise";
import { loadRootDotEnv } from "./env";

export interface DbSnapshot {
  maxIds: {
    bills: number;
    billLines: number;
    billPayments: number;
    auditLogs: number;
    stockBalances: number;
    stockMovements: number;
    stockTakes: number;
    stockTakeLines: number;
    crmPointLedger: number;
    dayEndBatches: number;
    dayEndTenderCounts: number;
    deliveryOrders: number;
    pettyCashVouchers: number;
    octopusTransactions: number;
    octopusSettlements: number;
    products: number;
    customers: number;
    memberCards: number;
    suppliers: number;
    appSettings: number;
    billSequences: number;
    harpRentals: number;
    harpInventory: number;
    customerSpecialPrices: number;
    categories: number;
    subcategories: number;
    secondaryCategories: number;
    posMenus: number;
    posMenuButtons: number;
    staff: number;
    shops: number;
    terminals: number;
    units: number;
    customerGrades: number;
    payMethods: number;
    crmRules: number;
  };
  secondaryCategoriesRows: Array<{
    id: number;
    kind: string;
    legacyKey: number;
    nameZh: string;
    nameEn: string;
    sortOrder: number;
    active: number;
  }>;
  staffRows: Array<{
    id: number;
    legacyUs: number | null;
    legacyId: string | null;
    displayName: string;
    phone: string;
    cardNo: string;
    roleId: number;
    shopId: number;
    passwordHash: string;
    pinHash: string | null;
    active: number;
  }>;
  shopsRows: Array<{ id: number; legacySn: number; code: string; nameZh: string; nameEn: string; active: number }>;
  terminalsRows: Array<{
    id: number;
    shopId: number;
    legacyMn: number;
    name: string;
    octopusEnabled: number;
    integratedPaxEdcEnabled: number;
    active: number;
  }>;
  rolePermissionsRows: Array<{ id: number; roleId: number; permissionKey: string; allowed: number }>;
  unitsRows: Array<{ id: number; legacyUn: number; nameZh: string; nameEn: string }>;
  customerGradesRows: Array<{
    id: number;
    legacyCode: number;
    nameZh: string;
    nameEn: string;
    defaultDiscountRate: string;
  }>;
  payMethodsRows: Array<{
    id: number;
    legacyPm: number | null;
    code: string;
    mode: string;
    nameZh: string;
    nameEn: string;
    active: number;
  }>;
  crmRulesRows: Array<{
    id: number;
    legacyRid: number;
    ruleName: string;
    descriptionEn: string;
    actionType: number;
    enabled: number;
    priority: number;
  }>;
  categoriesRows: Array<{
    id: number;
    legacyC1: number;
    nameZh: string;
    nameEn: string;
    sortOrder: number;
  }>;
  subcategoriesRows: Array<{
    id: number;
    categoryId: number | null;
    legacyC1: number;
    legacyC1s1: number;
    nameZh: string;
    nameEn: string;
    sortOrder: number;
  }>;
  posMenusRows: Array<{
    id: number;
    shopId: number;
    code: string;
    titleZh: string;
    titleEn: string;
    sortOrder: number;
  }>;
  posMenuButtonsRows: Array<{
    id: number;
    menuId: number;
    productId: number | null;
    labelZh: string;
    labelEn: string;
    gridPosition: number;
    colorHex: string | null;
  }>;
  harpInventoryStates: Array<{
    id: number;
    inventoryStatus: string;
    hInvoiceNo: string;
    customerId: number | null;
    paymentRemark: string;
  }>;
  harpRentalStatuses: Array<{
    id: number;
    locationStatus: string;
  }>;
  sequences: Array<{ id: number; nextSeq: number }>;
  staffCreds: Array<{ id: number; legacyId: string; passwordHash: string; pinHash: string | null }>;
  appSettingsRows: Array<{ id: number; settingValue: string }>;
  customers: Array<{
    id: number;
    gradeId: number | null;
    nameZh: string;
    nameEn: string;
    phone: string;
    phone2: string;
    contactName: string;
    email: string;
    districtCode: number;
    remarks: string;
    demographics: string | null;
    pointsBalance: number;
  }>;
  memberCards: Array<{
    id: number;
    customerId: number;
    cardNo: string;
    active: number;
  }>;
  suppliers: Array<{
    id: number;
    legacyId: string;
    nameZh: string;
    nameEn: string;
    phone: string;
    phone2: string;
    contactName: string;
    email: string;
    address: string;
    remarks: string;
    active: number;
  }>;
  products: Array<{
    id: number;
    barcode: string;
    ubc: string;
    nameZh: string;
    nameEn: string;
    shortName: string;
    remarks: string;
    shelfLocation: string;
    brand: string;
    minStock: number;
    colorName: string;
    sizeName: string;
    unitId: number | null;
    legacyC1: number;
    legacyC1s1: number;
    legacyC2: number;
    legacyC3: number;
    sellPrice: string;
    fixedPrice: string | null;
    scheduledPrice: string | null;
    scheduledPriceDate: string | null;
    lastPurchaseCost: string;
    avgCost: string;
    allowItemDiscount: number;
    excludeFromCrmBonus: number;
    active: number;
  }>;
  stockBalances: Array<{
    id: number;
    onHandQty: string;
    movingAvgCost: string;
  }>;
  todaySealedBatchIds: number[];
}

export async function openE2eMysqlConnection(): Promise<Connection> {
  loadRootDotEnv();
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL not found in .env");
  return mysql.createConnection({ uri: url, timezone: "+08:00" });
}

export async function captureDbSnapshot(conn: Connection): Promise<DbSnapshot> {
  const [maxRows] = await conn.query(`
    SELECT
      (SELECT COALESCE(MAX(id), 0) FROM bills) AS bills,
      (SELECT COALESCE(MAX(id), 0) FROM bill_lines) AS billLines,
      (SELECT COALESCE(MAX(id), 0) FROM bill_payments) AS billPayments,
      (SELECT COALESCE(MAX(id), 0) FROM audit_logs) AS auditLogs,
      (SELECT COALESCE(MAX(id), 0) FROM stock_balances) AS stockBalances,
      (SELECT COALESCE(MAX(id), 0) FROM stock_movements) AS stockMovements,
      (SELECT COALESCE(MAX(id), 0) FROM stock_takes) AS stockTakes,
      (SELECT COALESCE(MAX(id), 0) FROM stock_take_lines) AS stockTakeLines,
      (SELECT COALESCE(MAX(id), 0) FROM crm_point_ledger) AS crmPointLedger,
      (SELECT COALESCE(MAX(id), 0) FROM day_end_batches) AS dayEndBatches,
      (SELECT COALESCE(MAX(id), 0) FROM day_end_tender_counts) AS dayEndTenderCounts,
      (SELECT COALESCE(MAX(id), 0) FROM delivery_orders) AS deliveryOrders,
      (SELECT COALESCE(MAX(id), 0) FROM petty_cash_vouchers) AS pettyCashVouchers,
      (SELECT COALESCE(MAX(id), 0) FROM octopus_transactions) AS octopusTransactions,
      (SELECT COALESCE(MAX(id), 0) FROM octopus_settlements) AS octopusSettlements,
      (SELECT COALESCE(MAX(id), 0) FROM products) AS products,
      (SELECT COALESCE(MAX(id), 0) FROM customers) AS customers,
      (SELECT COALESCE(MAX(id), 0) FROM member_cards) AS memberCards,
      (SELECT COALESCE(MAX(id), 0) FROM suppliers) AS suppliers,
      (SELECT COALESCE(MAX(id), 0) FROM app_settings) AS appSettings,
      (SELECT COALESCE(MAX(id), 0) FROM bill_sequences) AS billSequences,
      (SELECT COALESCE(MAX(id), 0) FROM harp_rentals) AS harpRentals,
      (SELECT COALESCE(MAX(id), 0) FROM harp_inventory) AS harpInventory,
      (SELECT COALESCE(MAX(id), 0) FROM customer_special_prices) AS customerSpecialPrices,
      (SELECT COALESCE(MAX(id), 0) FROM categories) AS categories,
      (SELECT COALESCE(MAX(id), 0) FROM subcategories) AS subcategories,
      (SELECT COALESCE(MAX(id), 0) FROM secondary_categories) AS secondaryCategories,
      (SELECT COALESCE(MAX(id), 0) FROM pos_menus) AS posMenus,
      (SELECT COALESCE(MAX(id), 0) FROM pos_menu_buttons) AS posMenuButtons,
      (SELECT COALESCE(MAX(id), 0) FROM staff) AS staff,
      (SELECT COALESCE(MAX(id), 0) FROM shops) AS shops,
      (SELECT COALESCE(MAX(id), 0) FROM terminals) AS terminals,
      (SELECT COALESCE(MAX(id), 0) FROM units) AS units,
      (SELECT COALESCE(MAX(id), 0) FROM customer_grades) AS customerGrades,
      (SELECT COALESCE(MAX(id), 0) FROM pay_methods) AS payMethods,
      (SELECT COALESCE(MAX(id), 0) FROM crm_rules) AS crmRules
  `);
  const rawMax = (maxRows as Array<Record<string, number>>)[0]!;
  const bills = Number(rawMax.bills);
  const billLines = Number(rawMax.billLines);
  const billPayments = Number(rawMax.billPayments);
  const auditLogs = Number(rawMax.auditLogs);
  const stockBalances = Number(rawMax.stockBalances);
  const stockMovements = Number(rawMax.stockMovements);
  const stockTakes = Number(rawMax.stockTakes);
  const stockTakeLines = Number(rawMax.stockTakeLines);
  const crmPointLedger = Number(rawMax.crmPointLedger);
  const dayEndBatches = Number(rawMax.dayEndBatches);
  const dayEndTenderCounts = Number(rawMax.dayEndTenderCounts);
  const deliveryOrders = Number(rawMax.deliveryOrders);
  const pettyCashVouchers = Number(rawMax.pettyCashVouchers);
  const octopusTransactions = Number(rawMax.octopusTransactions);
  const octopusSettlements = Number(rawMax.octopusSettlements);
  const products = Number(rawMax.products);
  const customers = Number(rawMax.customers);
  const memberCards = Number(rawMax.memberCards);
  const suppliers = Number(rawMax.suppliers);
  const appSettings = Number(rawMax.appSettings);
  const billSequences = Number(rawMax.billSequences);
  const harpRentals = Number(rawMax.harpRentals);
  const harpInventory = Number(rawMax.harpInventory);
  const customerSpecialPrices = Number(rawMax.customerSpecialPrices);
  const categories = Number(rawMax.categories);
  const subcategories = Number(rawMax.subcategories);
  const secondaryCategories = Number(rawMax.secondaryCategories);
  const posMenus = Number(rawMax.posMenus);
  const posMenuButtons = Number(rawMax.posMenuButtons);
  const staffMaxId = Number(rawMax.staff);
  const shopsMaxId = Number(rawMax.shops);
  const terminalsMaxId = Number(rawMax.terminals);
  const unitsMaxId = Number(rawMax.units);
  const customerGradesMaxId = Number(rawMax.customerGrades);
  const payMethodsMaxId = Number(rawMax.payMethods);
  const crmRulesMaxId = Number(rawMax.crmRules);

  const [seqRows] = await conn.query("SELECT id, next_seq FROM bill_sequences");
  const [staffRows] = await conn.query(
    "SELECT id, legacy_id, password_hash, pin_hash FROM staff WHERE legacy_id IN ('5002', '101')",
  );
  const [settingRows] = await conn.query(
    "SELECT id, CAST(setting_value AS CHAR) AS setting_value FROM app_settings",
  );
  const [custRows] = await conn.query(
    "SELECT id, grade_id, name_zh, name_en, phone, phone2, contact_name, email, district_code, remarks, CAST(demographics AS CHAR) AS demographics, points_balance FROM customers",
  );
  const [cardRows] = await conn.query(
    "SELECT id, customer_id, card_no, active FROM member_cards",
  );
  const [supRows] = await conn.query(
    "SELECT id, legacy_id, name_zh, name_en, phone, phone2, contact_name, email, address, remarks, active FROM suppliers",
  );
  const [prodRows] = await conn.query(
    "SELECT id, barcode, ubc, name_zh, name_en, short_name, remarks, shelf_location, brand, min_stock, color_name, size_name, unit_id, legacy_c1, legacy_c1s1, legacy_c2, legacy_c3, sell_price, fixed_price, scheduled_price, scheduled_price_date, last_purchase_cost, avg_cost, allow_item_discount, exclude_from_crm_bonus, active FROM products",
  );
  const [balRows] = await conn.query("SELECT id, on_hand_qty, moving_avg_cost FROM stock_balances");
  const [harpInvRows] = await conn.query(
    "SELECT id, inventory_status, h_invoice_no, customer_id, payment_remark FROM harp_inventory",
  );
  const [harpRentRows] = await conn.query("SELECT id, location_status FROM harp_rentals");
  const [catRows] = await conn.query("SELECT id, legacy_c1, name_zh, name_en, sort_order FROM categories");
  const [subcatRows] = await conn.query(
    "SELECT id, category_id, legacy_c1, legacy_c1s1, name_zh, name_en, sort_order FROM subcategories",
  );
  const [secCatRows] = await conn.query(
    "SELECT id, kind, legacy_key, name_zh, name_en, sort_order, active FROM secondary_categories",
  );
  const [posMenuRows] = await conn.query("SELECT id, shop_id, code, title_zh, title_en, sort_order FROM pos_menus");
  const [posMenuBtnRows] = await conn.query(
    "SELECT id, menu_id, product_id, label_zh, label_en, grid_position, color_hex FROM pos_menu_buttons",
  );
  const [allStaffRows] = await conn.query(
    "SELECT id, legacy_us, legacy_id, display_name, phone, card_no, role_id, shop_id, password_hash, pin_hash, active FROM staff",
  );
  const [shopsAllRows] = await conn.query("SELECT id, legacy_sn, code, name_zh, name_en, active FROM shops");
  const [termsAllRows] = await conn.query(
    "SELECT id, shop_id, legacy_mn, name, octopus_enabled, integrated_pax_edc_enabled, active FROM terminals",
  );
  const [rpAllRows] = await conn.query("SELECT id, role_id, permission_key, allowed FROM role_permissions");
  const [unitsAllRows] = await conn.query("SELECT id, legacy_un, name_zh, name_en FROM units");
  const [gradesAllRows] = await conn.query(
    "SELECT id, legacy_code, name_zh, name_en, default_discount_rate FROM customer_grades",
  );
  const [pmAllRows] = await conn.query(
    "SELECT id, legacy_pm, code, mode, name_zh, name_en, active FROM pay_methods",
  );
  const [crmAllRows] = await conn.query(
    "SELECT id, legacy_rid, rule_name, description_en, action_type, enabled, priority FROM crm_rules",
  );

  return {
    maxIds: {
      bills,
      billLines,
      billPayments,
      auditLogs,
      stockBalances,
      stockMovements,
      stockTakes,
      stockTakeLines,
      crmPointLedger,
      dayEndBatches,
      dayEndTenderCounts,
      deliveryOrders,
      pettyCashVouchers,
      octopusTransactions,
      octopusSettlements,
      products,
      customers,
      memberCards,
      suppliers,
      appSettings,
      billSequences,
      harpRentals,
      harpInventory,
      customerSpecialPrices,
      categories,
      subcategories,
      secondaryCategories,
      posMenus,
      posMenuButtons,
      staff: staffMaxId,
      shops: shopsMaxId,
      terminals: terminalsMaxId,
      units: unitsMaxId,
      customerGrades: customerGradesMaxId,
      payMethods: payMethodsMaxId,
      crmRules: crmRulesMaxId,
    },
    secondaryCategoriesRows: (
      secCatRows as Array<{
        id: number;
        kind: string;
        legacy_key: number;
        name_zh: string;
        name_en: string;
        sort_order: number;
        active: number;
      }>
    ).map((r) => ({
      id: r.id,
      kind: r.kind,
      legacyKey: r.legacy_key,
      nameZh: r.name_zh,
      nameEn: r.name_en,
      sortOrder: r.sort_order,
      active: Number(r.active),
    })),
    staffRows: (
      allStaffRows as Array<{
        id: number;
        legacy_us: number | null;
        legacy_id: string | null;
        display_name: string;
        phone: string;
        card_no: string;
        role_id: number;
        shop_id: number;
        password_hash: string;
        pin_hash: string | null;
        active: number;
      }>
    ).map((r) => ({
      id: r.id,
      legacyUs: r.legacy_us,
      legacyId: r.legacy_id,
      displayName: r.display_name,
      phone: r.phone ?? "",
      cardNo: r.card_no ?? "",
      roleId: r.role_id,
      shopId: r.shop_id,
      passwordHash: r.password_hash,
      pinHash: r.pin_hash,
      active: Number(r.active),
    })),
    shopsRows: (
      shopsAllRows as Array<{ id: number; legacy_sn: number; code: string; name_zh: string; name_en: string; active: number }>
    ).map((r) => ({
      id: r.id,
      legacySn: r.legacy_sn,
      code: r.code,
      nameZh: r.name_zh,
      nameEn: r.name_en,
      active: Number(r.active),
    })),
    terminalsRows: (
      termsAllRows as Array<{
        id: number;
        shop_id: number;
        legacy_mn: number;
        name: string;
        octopus_enabled: number;
        integrated_pax_edc_enabled: number;
        active: number;
      }>
    ).map((r) => ({
      id: r.id,
      shopId: r.shop_id,
      legacyMn: r.legacy_mn,
      name: r.name,
      octopusEnabled: Number(r.octopus_enabled),
      integratedPaxEdcEnabled: Number(r.integrated_pax_edc_enabled),
      active: Number(r.active),
    })),
    rolePermissionsRows: (
      rpAllRows as Array<{ id: number; role_id: number; permission_key: string; allowed: number }>
    ).map((r) => ({
      id: r.id,
      roleId: r.role_id,
      permissionKey: r.permission_key,
      allowed: Number(r.allowed),
    })),
    unitsRows: (unitsAllRows as Array<{ id: number; legacy_un: number; name_zh: string; name_en: string }>).map(
      (r) => ({
        id: r.id,
        legacyUn: r.legacy_un,
        nameZh: r.name_zh,
        nameEn: r.name_en,
      }),
    ),
    customerGradesRows: (
      gradesAllRows as Array<{
        id: number;
        legacy_code: number;
        name_zh: string;
        name_en: string;
        default_discount_rate: string;
      }>
    ).map((r) => ({
      id: r.id,
      legacyCode: r.legacy_code,
      nameZh: r.name_zh,
      nameEn: r.name_en,
      defaultDiscountRate: r.default_discount_rate,
    })),
    payMethodsRows: (
      pmAllRows as Array<{
        id: number;
        legacy_pm: number | null;
        code: string;
        mode: string;
        name_zh: string;
        name_en: string;
        active: number;
      }>
    ).map((r) => ({
      id: r.id,
      legacyPm: r.legacy_pm,
      code: r.code,
      mode: r.mode,
      nameZh: r.name_zh,
      nameEn: r.name_en,
      active: Number(r.active),
    })),
    crmRulesRows: (
      crmAllRows as Array<{
        id: number;
        legacy_rid: number;
        rule_name: string;
        description_en: string;
        action_type: number;
        enabled: number;
        priority: number;
      }>
    ).map((r) => ({
      id: r.id,
      legacyRid: r.legacy_rid,
      ruleName: r.rule_name,
      descriptionEn: r.description_en,
      actionType: r.action_type,
      enabled: Number(r.enabled),
      priority: r.priority,
    })),
    categoriesRows: (
      catRows as Array<{ id: number; legacy_c1: number; name_zh: string; name_en: string; sort_order: number }>
    ).map((r) => ({
      id: r.id,
      legacyC1: r.legacy_c1,
      nameZh: r.name_zh,
      nameEn: r.name_en,
      sortOrder: r.sort_order,
    })),
    subcategoriesRows: (
      subcatRows as Array<{
        id: number;
        category_id: number | null;
        legacy_c1: number;
        legacy_c1s1: number;
        name_zh: string;
        name_en: string;
        sort_order: number;
      }>
    ).map((r) => ({
      id: r.id,
      categoryId: r.category_id,
      legacyC1: r.legacy_c1,
      legacyC1s1: r.legacy_c1s1,
      nameZh: r.name_zh,
      nameEn: r.name_en,
      sortOrder: r.sort_order,
    })),
    posMenusRows: (
      posMenuRows as Array<{
        id: number;
        shop_id: number;
        code: string;
        title_zh: string;
        title_en: string;
        sort_order: number;
      }>
    ).map((r) => ({
      id: r.id,
      shopId: r.shop_id,
      code: r.code,
      titleZh: r.title_zh,
      titleEn: r.title_en,
      sortOrder: r.sort_order,
    })),
    posMenuButtonsRows: (
      posMenuBtnRows as Array<{
        id: number;
        menu_id: number;
        product_id: number | null;
        label_zh: string;
        label_en: string;
        grid_position: number;
        color_hex: string | null;
      }>
    ).map((r) => ({
      id: r.id,
      menuId: r.menu_id,
      productId: r.product_id,
      labelZh: r.label_zh,
      labelEn: r.label_en,
      gridPosition: r.grid_position,
      colorHex: r.color_hex,
    })),
    harpInventoryStates: (
      harpInvRows as Array<{
        id: number;
        inventory_status: string;
        h_invoice_no: string;
        customer_id: number | null;
        payment_remark: string;
      }>
    ).map((r) => ({
      id: r.id,
      inventoryStatus: r.inventory_status,
      hInvoiceNo: r.h_invoice_no,
      customerId: r.customer_id,
      paymentRemark: r.payment_remark,
    })),
    harpRentalStatuses: (harpRentRows as Array<{ id: number; location_status: string }>).map((r) => ({
      id: r.id,
      locationStatus: r.location_status,
    })),
    sequences: (seqRows as Array<{ id: number; next_seq: number }>).map((r) => ({
      id: r.id,
      nextSeq: r.next_seq,
    })),
    staffCreds: (
      staffRows as Array<{ id: number; legacy_id: string; password_hash: string; pin_hash: string | null }>
    ).map((r) => ({
      id: r.id,
      legacyId: r.legacy_id,
      passwordHash: r.password_hash,
      pinHash: r.pin_hash,
    })),
    appSettingsRows: (settingRows as Array<{ id: number; setting_value: string }>).map((r) => ({
      id: r.id,
      settingValue: r.setting_value,
    })),
    customers: (
      custRows as Array<{
        id: number;
        grade_id: number | null;
        name_zh: string;
        name_en: string;
        phone: string;
        phone2: string;
        contact_name: string;
        email: string;
        district_code: number;
        remarks: string;
        demographics: string | null;
        points_balance: number;
      }>
    ).map((r) => ({
      id: r.id,
      gradeId: r.grade_id,
      nameZh: r.name_zh,
      nameEn: r.name_en,
      phone: r.phone,
      phone2: r.phone2 ?? "",
      contactName: r.contact_name ?? "",
      email: r.email,
      districtCode: Number(r.district_code ?? 0),
      remarks: r.remarks ?? "",
      demographics: r.demographics ?? null,
      pointsBalance: r.points_balance,
    })),
    memberCards: (
      cardRows as Array<{
        id: number;
        customer_id: number;
        card_no: string;
        active: number;
      }>
    ).map((r) => ({
      id: r.id,
      customerId: r.customer_id,
      cardNo: r.card_no,
      active: Number(r.active),
    })),
    suppliers: (
      supRows as Array<{
        id: number;
        legacy_id: string;
        name_zh: string;
        name_en: string;
        phone: string;
        phone2: string;
        contact_name: string;
        email: string;
        address: string;
        remarks: string;
        active: number;
      }>
    ).map((r) => ({
      id: r.id,
      legacyId: r.legacy_id,
      nameZh: r.name_zh,
      nameEn: r.name_en,
      phone: r.phone,
      phone2: r.phone2 ?? "",
      contactName: r.contact_name ?? "",
      email: r.email ?? "",
      address: r.address ?? "",
      remarks: r.remarks ?? "",
      active: Number(r.active),
    })),
    products: (
      prodRows as Array<{
        id: number;
        barcode: string;
        ubc: string;
        name_zh: string;
        name_en: string;
        short_name: string;
        remarks: string;
        shelf_location: string;
        brand: string;
        min_stock: number;
        color_name: string;
        size_name: string;
        unit_id: number | null;
        legacy_c1: number;
        legacy_c1s1: number;
        legacy_c2: number;
        legacy_c3: number;
        sell_price: string;
        fixed_price: string | null;
        scheduled_price: string | null;
        scheduled_price_date: string | null;
        last_purchase_cost: string;
        avg_cost: string;
        allow_item_discount: number;
        exclude_from_crm_bonus: number;
        active: number;
      }>
    ).map((r) => ({
      id: r.id,
      barcode: r.barcode,
      ubc: r.ubc,
      nameZh: r.name_zh,
      nameEn: r.name_en,
      shortName: r.short_name,
      remarks: r.remarks,
      shelfLocation: r.shelf_location ?? "",
      brand: r.brand,
      minStock: Number(r.min_stock),
      colorName: r.color_name,
      sizeName: r.size_name,
      unitId: r.unit_id,
      legacyC1: r.legacy_c1,
      legacyC1s1: Number(r.legacy_c1s1),
      legacyC2: Number(r.legacy_c2 ?? 0),
      legacyC3: Number(r.legacy_c3 ?? 0),
      sellPrice: r.sell_price,
      fixedPrice: r.fixed_price,
      scheduledPrice: r.scheduled_price ?? null,
      scheduledPriceDate: r.scheduled_price_date ?? null,
      lastPurchaseCost: r.last_purchase_cost,
      avgCost: r.avg_cost,
      allowItemDiscount: Number(r.allow_item_discount),
      excludeFromCrmBonus: Number(r.exclude_from_crm_bonus),
      active: Number(r.active),
    })),
    stockBalances: (balRows as Array<{ id: number; on_hand_qty: string; moving_avg_cost: string }>).map((r) => ({
      id: r.id,
      onHandQty: r.on_hand_qty,
      movingAvgCost: r.moving_avg_cost,
    })),
    todaySealedBatchIds: (
      (
        await conn.query(
          "SELECT id FROM day_end_batches WHERE business_date = ? AND closed = 1",
          [new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Hong_Kong" }).format(new Date())],
        )
      )[0] as Array<{ id: number }>
    ).map((r) => Number(r.id)),
  };
}

export async function temporarilyUnsealTodayForE2e(conn: Connection, snap: DbSnapshot): Promise<void> {
  if (snap.todaySealedBatchIds.length === 0) return;
  const ph = snap.todaySealedBatchIds.map(() => "?").join(",");
  await conn.query(`UPDATE day_end_batches SET closed = 0 WHERE id IN (${ph})`, snap.todaySealedBatchIds);
}

export async function restoreDbSnapshot(conn: Connection, snap: DbSnapshot): Promise<void> {
  const m = snap.maxIds;

  await conn.query("DELETE FROM octopus_settlements WHERE id > ?", [m.octopusSettlements]);
  await conn.query("DELETE FROM octopus_transactions WHERE id > ? OR bill_id > ?", [
    m.octopusTransactions,
    m.bills,
  ]);
  await conn.query("DELETE FROM petty_cash_vouchers WHERE id > ? OR bill_id > ?", [
    m.pettyCashVouchers,
    m.bills,
  ]);
  await conn.query("DELETE FROM delivery_orders WHERE id > ? OR bill_id > ?", [m.deliveryOrders, m.bills]);
  await conn.query("DELETE FROM stock_movements WHERE id > ? OR bill_id > ?", [m.stockMovements, m.bills]);
  await conn.query("DELETE FROM stock_take_lines WHERE id > ? OR stock_take_id > ?", [
    m.stockTakeLines,
    m.stockTakes,
  ]);
  await conn.query("DELETE FROM stock_takes WHERE id > ?", [m.stockTakes]);
  await conn.query("DELETE FROM crm_point_ledger WHERE id > ? OR bill_id > ?", [m.crmPointLedger, m.bills]);
  await conn.query("DELETE FROM day_end_tender_counts WHERE id > ? OR batch_id > ?", [
    m.dayEndTenderCounts,
    m.dayEndBatches,
  ]);
  await conn.query("DELETE FROM day_end_batches WHERE id > ? OR business_date = '2099-12-31'", [
    m.dayEndBatches,
  ]);
  if (snap.todaySealedBatchIds.length > 0) {
    const ph = snap.todaySealedBatchIds.map(() => "?").join(",");
    await conn.query(`UPDATE day_end_batches SET closed = 1 WHERE id IN (${ph})`, snap.todaySealedBatchIds);
  }
  await conn.query("DELETE FROM daily_hourly_sales WHERE business_date = '2099-12-31'");
  await conn.query("DELETE FROM bill_payments WHERE id > ? OR bill_id > ?", [m.billPayments, m.bills]);
  await conn.query("DELETE FROM bill_lines WHERE id > ? OR bill_id > ?", [m.billLines, m.bills]);
  await conn.query("DELETE FROM bills WHERE id > ?", [m.bills]);
  await conn.query("DELETE FROM audit_logs WHERE id > ?", [m.auditLogs]);

  await conn.query("DELETE FROM stock_balances WHERE id > ?", [m.stockBalances]);
  await conn.query("DELETE FROM customer_special_prices WHERE id > ?", [m.customerSpecialPrices]);
  await conn.query("DELETE FROM harp_inventory WHERE id > ?", [m.harpInventory]);
  await conn.query("DELETE FROM harp_rentals WHERE id > ?", [m.harpRentals]);
  await conn.query("DELETE FROM products WHERE id > ?", [m.products]);
  await conn.query("DELETE FROM member_cards WHERE id > ?", [m.memberCards]);
  await conn.query("DELETE FROM customers WHERE id > ?", [m.customers]);
  await conn.query("DELETE FROM suppliers WHERE id > ?", [m.suppliers]);
  await conn.query("DELETE FROM app_settings WHERE id > ?", [m.appSettings]);
  await conn.query("DELETE FROM bill_sequences WHERE id > ?", [m.billSequences]);

  const [curHarpInv] = await conn.query(
    "SELECT id, inventory_status, h_invoice_no, customer_id, payment_remark FROM harp_inventory WHERE id <= ?",
    [m.harpInventory],
  );
  const snapHarpInvMap = new Map(snap.harpInventoryStates.map((h) => [h.id, h]));
  for (const row of curHarpInv as Array<{
    id: number;
    inventory_status: string;
    h_invoice_no: string;
    customer_id: number | null;
    payment_remark: string;
  }>) {
    const orig = snapHarpInvMap.get(row.id);
    if (
      orig &&
      (orig.inventoryStatus !== row.inventory_status ||
        orig.hInvoiceNo !== row.h_invoice_no ||
        orig.customerId !== row.customer_id ||
        orig.paymentRemark !== row.payment_remark)
    ) {
      await conn.query(
        "UPDATE harp_inventory SET inventory_status=?, h_invoice_no=?, customer_id=?, payment_remark=? WHERE id=?",
        [orig.inventoryStatus, orig.hInvoiceNo, orig.customerId, orig.paymentRemark, orig.id],
      );
    }
  }

  const [curHarpRent] = await conn.query(
    "SELECT id, location_status FROM harp_rentals WHERE id <= ?",
    [m.harpRentals],
  );
  const snapHarpRentMap = new Map(snap.harpRentalStatuses.map((h) => [h.id, h]));
  for (const row of curHarpRent as Array<{ id: number; location_status: string }>) {
    const orig = snapHarpRentMap.get(row.id);
    if (orig && orig.locationStatus !== row.location_status) {
      await conn.query("UPDATE harp_rentals SET location_status=? WHERE id=?", [orig.locationStatus, orig.id]);
    }
  }

  const [curSeqs] = await conn.query("SELECT id, next_seq FROM bill_sequences");
  const curSeqMap = new Map((curSeqs as Array<{ id: number; next_seq: number }>).map((r) => [r.id, r.next_seq]));
  for (const seq of snap.sequences) {
    if (curSeqMap.get(seq.id) !== seq.nextSeq) {
      await conn.query("UPDATE bill_sequences SET next_seq = ? WHERE id = ?", [seq.nextSeq, seq.id]);
    }
  }

  const [curStaff] = await conn.query("SELECT id, password_hash, pin_hash FROM staff WHERE legacy_id IN ('5002', '101')");
  const curStaffMap = new Map(
    (curStaff as Array<{ id: number; password_hash: string; pin_hash: string | null }>).map((r) => [r.id, r]),
  );
  for (const st of snap.staffCreds) {
    const cur = curStaffMap.get(st.id);
    if (!cur || cur.password_hash !== st.passwordHash || cur.pin_hash !== st.pinHash) {
      await conn.query("UPDATE staff SET password_hash = ?, pin_hash = ? WHERE id = ?", [
        st.passwordHash,
        st.pinHash,
        st.id,
      ]);
    }
  }

  const [curSettings] = await conn.query("SELECT id, CAST(setting_value AS CHAR) AS setting_value FROM app_settings");
  const curSettingsMap = new Map(
    (curSettings as Array<{ id: number; setting_value: string }>).map((r) => [r.id, r.setting_value]),
  );
  for (const s of snap.appSettingsRows) {
    if (curSettingsMap.get(s.id) !== s.settingValue) {
      await conn.query("UPDATE app_settings SET setting_value = CAST(? AS JSON) WHERE id = ?", [
        s.settingValue,
        s.id,
      ]);
    }
  }

  // Restore any modified existing products, customers, member_cards, suppliers, or stock balances
  const [curProd] = await conn.query(
    "SELECT id, barcode, ubc, sell_price, fixed_price, scheduled_price, scheduled_price_date, last_purchase_cost, avg_cost, name_zh, name_en, short_name, remarks, shelf_location, brand, min_stock, color_name, size_name, unit_id, legacy_c1, legacy_c1s1, legacy_c2, legacy_c3, allow_item_discount, exclude_from_crm_bonus, active FROM products WHERE id <= ?",
    [m.products],
  );
  const snapProdMap = new Map(snap.products.map((p) => [p.id, p]));
  for (const row of curProd as Array<{
    id: number;
    barcode: string;
    ubc: string;
    sell_price: string;
    fixed_price: string | null;
    scheduled_price: string | null;
    scheduled_price_date: string | null;
    last_purchase_cost: string;
    avg_cost: string;
    name_zh: string;
    name_en: string;
    short_name: string;
    remarks: string;
    shelf_location: string;
    brand: string;
    min_stock: number;
    color_name: string;
    size_name: string;
    unit_id: number | null;
    legacy_c1: number;
    legacy_c1s1: number;
    legacy_c2: number;
    legacy_c3: number;
    allow_item_discount: number;
    exclude_from_crm_bonus: number;
    active: number;
  }>) {
    const orig = snapProdMap.get(row.id);
    if (
      orig &&
      (orig.barcode !== row.barcode ||
        orig.ubc !== row.ubc ||
        orig.sellPrice !== row.sell_price ||
        orig.fixedPrice !== row.fixed_price ||
        orig.scheduledPrice !== row.scheduled_price ||
        orig.scheduledPriceDate !== row.scheduled_price_date ||
        orig.lastPurchaseCost !== row.last_purchase_cost ||
        orig.avgCost !== row.avg_cost ||
        orig.nameZh !== row.name_zh ||
        orig.nameEn !== row.name_en ||
        orig.shortName !== row.short_name ||
        orig.remarks !== row.remarks ||
        orig.shelfLocation !== (row.shelf_location ?? "") ||
        orig.brand !== row.brand ||
        orig.minStock !== Number(row.min_stock) ||
        orig.colorName !== row.color_name ||
        orig.sizeName !== row.size_name ||
        orig.unitId !== row.unit_id ||
        orig.legacyC1 !== row.legacy_c1 ||
        orig.legacyC1s1 !== Number(row.legacy_c1s1) ||
        orig.legacyC2 !== Number(row.legacy_c2 ?? 0) ||
        orig.legacyC3 !== Number(row.legacy_c3 ?? 0) ||
        orig.allowItemDiscount !== Number(row.allow_item_discount) ||
        orig.excludeFromCrmBonus !== Number(row.exclude_from_crm_bonus) ||
        orig.active !== Number(row.active))
    ) {
      await conn.query(
        "UPDATE products SET barcode=?, ubc=?, sell_price=?, fixed_price=?, scheduled_price=?, scheduled_price_date=?, last_purchase_cost=?, avg_cost=?, name_zh=?, name_en=?, short_name=?, remarks=?, shelf_location=?, brand=?, min_stock=?, color_name=?, size_name=?, unit_id=?, legacy_c1=?, legacy_c1s1=?, legacy_c2=?, legacy_c3=?, allow_item_discount=?, exclude_from_crm_bonus=?, active=? WHERE id=?",
        [
          orig.barcode,
          orig.ubc,
          orig.sellPrice,
          orig.fixedPrice,
          orig.scheduledPrice,
          orig.scheduledPriceDate,
          orig.lastPurchaseCost,
          orig.avgCost,
          orig.nameZh,
          orig.nameEn,
          orig.shortName,
          orig.remarks,
          orig.shelfLocation,
          orig.brand,
          orig.minStock,
          orig.colorName,
          orig.sizeName,
          orig.unitId,
          orig.legacyC1,
          orig.legacyC1s1,
          orig.legacyC2,
          orig.legacyC3,
          orig.allowItemDiscount,
          orig.excludeFromCrmBonus,
          orig.active,
          orig.id,
        ],
      );
    }
  }

  // Restore categories, subcategories, pos_menus & pos_menu_buttons
  await conn.query("DELETE FROM subcategories WHERE id > ?", [m.subcategories]);
  await conn.query("DELETE FROM categories WHERE id > ?", [m.categories]);
  for (const orig of snap.categoriesRows) {
    await conn.query(
      "INSERT INTO categories (id, legacy_c1, name_zh, name_en, sort_order) VALUES (?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE legacy_c1=VALUES(legacy_c1), name_zh=VALUES(name_zh), name_en=VALUES(name_en), sort_order=VALUES(sort_order)",
      [orig.id, orig.legacyC1, orig.nameZh, orig.nameEn, orig.sortOrder],
    );
  }
  for (const orig of snap.subcategoriesRows) {
    await conn.query(
      "INSERT INTO subcategories (id, category_id, legacy_c1, legacy_c1s1, name_zh, name_en, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE category_id=VALUES(category_id), legacy_c1=VALUES(legacy_c1), legacy_c1s1=VALUES(legacy_c1s1), name_zh=VALUES(name_zh), name_en=VALUES(name_en), sort_order=VALUES(sort_order)",
      [orig.id, orig.categoryId, orig.legacyC1, orig.legacyC1s1, orig.nameZh, orig.nameEn, orig.sortOrder],
    );
  }
  await conn.query("DELETE FROM pos_menu_buttons");
  await conn.query("DELETE FROM pos_menus");
  for (const orig of snap.posMenusRows) {
    await conn.query(
      "INSERT INTO pos_menus (id, shop_id, code, title_zh, title_en, sort_order) VALUES (?, ?, ?, ?, ?, ?)",
      [orig.id, orig.shopId, orig.code, orig.titleZh, orig.titleEn, orig.sortOrder],
    );
  }
  for (const orig of snap.posMenuButtonsRows) {
    await conn.query(
      "INSERT INTO pos_menu_buttons (id, menu_id, product_id, label_zh, label_en, grid_position, color_hex) VALUES (?, ?, ?, ?, ?, ?, ?)",
      [orig.id, orig.menuId, orig.productId, orig.labelZh, orig.labelEn, orig.gridPosition, orig.colorHex],
    );
  }

  // Restore BOSMaint parity tables (secondary_categories, staff, shops, terminals, role_permissions, units, customer_grades, pay_methods, crm_rules)
  await conn.query("DELETE FROM secondary_categories WHERE id > ?", [m.secondaryCategories]);
  for (const orig of snap.secondaryCategoriesRows) {
    await conn.query(
      "INSERT INTO secondary_categories (id, kind, legacy_key, name_zh, name_en, sort_order, active) VALUES (?, ?, ?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE kind=VALUES(kind), legacy_key=VALUES(legacy_key), name_zh=VALUES(name_zh), name_en=VALUES(name_en), sort_order=VALUES(sort_order), active=VALUES(active)",
      [orig.id, orig.kind, orig.legacyKey, orig.nameZh, orig.nameEn, orig.sortOrder, orig.active],
    );
  }

  await conn.query("DELETE FROM staff WHERE id > ?", [m.staff]);
  for (const orig of snap.staffRows) {
    await conn.query(
      "UPDATE staff SET legacy_us=?, legacy_id=?, display_name=?, phone=?, card_no=?, role_id=?, shop_id=?, password_hash=?, pin_hash=?, active=? WHERE id=?",
      [
        orig.legacyUs,
        orig.legacyId,
        orig.displayName,
        orig.phone,
        orig.cardNo,
        orig.roleId,
        orig.shopId,
        orig.passwordHash,
        orig.pinHash,
        orig.active,
        orig.id,
      ],
    );
  }

  await conn.query("DELETE FROM terminals WHERE id > ?", [m.terminals]);
  for (const orig of snap.terminalsRows) {
    await conn.query(
      "UPDATE terminals SET shop_id=?, legacy_mn=?, name=?, octopus_enabled=?, integrated_pax_edc_enabled=?, active=? WHERE id=?",
      [orig.shopId, orig.legacyMn, orig.name, orig.octopusEnabled, orig.integratedPaxEdcEnabled, orig.active, orig.id],
    );
  }

  await conn.query("DELETE FROM shops WHERE id > ?", [m.shops]);
  for (const orig of snap.shopsRows) {
    await conn.query(
      "UPDATE shops SET legacy_sn=?, code=?, name_zh=?, name_en=?, active=? WHERE id=?",
      [orig.legacySn, orig.code, orig.nameZh, orig.nameEn, orig.active, orig.id],
    );
  }

  await conn.query("DELETE FROM role_permissions");
  for (const orig of snap.rolePermissionsRows) {
    await conn.query(
      "INSERT INTO role_permissions (id, role_id, permission_key, allowed) VALUES (?, ?, ?, ?)",
      [orig.id, orig.roleId, orig.permissionKey, orig.allowed],
    );
  }

  await conn.query("DELETE FROM units WHERE id > ?", [m.units]);
  for (const orig of snap.unitsRows) {
    await conn.query(
      "INSERT INTO units (id, legacy_un, name_zh, name_en) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE legacy_un=VALUES(legacy_un), name_zh=VALUES(name_zh), name_en=VALUES(name_en)",
      [orig.id, orig.legacyUn, orig.nameZh, orig.nameEn],
    );
  }

  await conn.query("DELETE FROM customer_grades WHERE id > ?", [m.customerGrades]);
  for (const orig of snap.customerGradesRows) {
    await conn.query(
      "INSERT INTO customer_grades (id, legacy_code, name_zh, name_en, default_discount_rate) VALUES (?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE legacy_code=VALUES(legacy_code), name_zh=VALUES(name_zh), name_en=VALUES(name_en), default_discount_rate=VALUES(default_discount_rate)",
      [orig.id, orig.legacyCode, orig.nameZh, orig.nameEn, orig.defaultDiscountRate],
    );
  }

  await conn.query("DELETE FROM pay_methods WHERE id > ?", [m.payMethods]);
  for (const orig of snap.payMethodsRows) {
    await conn.query(
      "INSERT INTO pay_methods (id, legacy_pm, code, mode, name_zh, name_en, active) VALUES (?, ?, ?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE legacy_pm=VALUES(legacy_pm), code=VALUES(code), mode=VALUES(mode), name_zh=VALUES(name_zh), name_en=VALUES(name_en), active=VALUES(active)",
      [orig.id, orig.legacyPm, orig.code, orig.mode, orig.nameZh, orig.nameEn, orig.active],
    );
  }

  await conn.query("DELETE FROM crm_rules WHERE id > ?", [m.crmRules]);
  for (const orig of snap.crmRulesRows) {
    await conn.query(
      "INSERT INTO crm_rules (id, legacy_rid, rule_name, description_en, action_type, enabled, priority) VALUES (?, ?, ?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE legacy_rid=VALUES(legacy_rid), rule_name=VALUES(rule_name), description_en=VALUES(description_en), action_type=VALUES(action_type), enabled=VALUES(enabled), priority=VALUES(priority)",
      [orig.id, orig.legacyRid, orig.ruleName, orig.descriptionEn, orig.actionType, orig.enabled, orig.priority],
    );
  }

  const [curCards] = await conn.query(
    "SELECT id, customer_id, card_no, active FROM member_cards WHERE id <= ?",
    [m.memberCards],
  );
  const snapCardMap = new Map(snap.memberCards.map((c) => [c.id, c]));
  for (const row of curCards as Array<{ id: number; customer_id: number; card_no: string; active: number }>) {
    const orig = snapCardMap.get(row.id);
    if (orig && (orig.customerId !== row.customer_id || orig.cardNo !== row.card_no || orig.active !== Number(row.active))) {
      await conn.query("UPDATE member_cards SET customer_id=?, card_no=?, active=? WHERE id=?", [
        orig.customerId,
        orig.cardNo,
        orig.active,
        orig.id,
      ]);
    }
  }

  const [curSup] = await conn.query(
    "SELECT id, legacy_id, name_zh, name_en, phone, phone2, contact_name, email, address, remarks, active FROM suppliers WHERE id <= ?",
    [m.suppliers],
  );
  const snapSupMap = new Map(snap.suppliers.map((s) => [s.id, s]));
  for (const row of curSup as Array<{
    id: number;
    legacy_id: string;
    name_zh: string;
    name_en: string;
    phone: string;
    phone2: string;
    contact_name: string;
    email: string;
    address: string;
    remarks: string;
    active: number;
  }>) {
    const orig = snapSupMap.get(row.id);
    if (
      orig &&
      (orig.legacyId !== row.legacy_id ||
        orig.nameZh !== row.name_zh ||
        orig.nameEn !== row.name_en ||
        orig.phone !== row.phone ||
        orig.phone2 !== (row.phone2 ?? "") ||
        orig.contactName !== (row.contact_name ?? "") ||
        orig.email !== (row.email ?? "") ||
        orig.address !== (row.address ?? "") ||
        orig.remarks !== (row.remarks ?? "") ||
        orig.active !== Number(row.active))
    ) {
      await conn.query(
        "UPDATE suppliers SET legacy_id=?, name_zh=?, name_en=?, phone=?, phone2=?, contact_name=?, email=?, address=?, remarks=?, active=? WHERE id=?",
        [
          orig.legacyId,
          orig.nameZh,
          orig.nameEn,
          orig.phone,
          orig.phone2,
          orig.contactName,
          orig.email,
          orig.address,
          orig.remarks,
          orig.active,
          orig.id,
        ],
      );
    }
  }

  const [curCust] = await conn.query(
    "SELECT id, grade_id, name_zh, name_en, phone, phone2, contact_name, email, district_code, remarks, CAST(demographics AS CHAR) AS demographics, points_balance FROM customers WHERE id <= ?",
    [m.customers],
  );
  const snapCustMap = new Map(snap.customers.map((c) => [c.id, c]));
  for (const row of curCust as Array<{
    id: number;
    grade_id: number | null;
    name_zh: string;
    name_en: string;
    phone: string;
    phone2: string;
    contact_name: string;
    email: string;
    district_code: number;
    remarks: string;
    demographics: string | null;
    points_balance: number;
  }>) {
    const orig = snapCustMap.get(row.id);
    if (
      orig &&
      (orig.pointsBalance !== row.points_balance ||
        orig.gradeId !== row.grade_id ||
        orig.nameZh !== row.name_zh ||
        orig.nameEn !== row.name_en ||
        orig.phone !== row.phone ||
        orig.phone2 !== (row.phone2 ?? "") ||
        orig.contactName !== (row.contact_name ?? "") ||
        orig.email !== row.email ||
        orig.districtCode !== Number(row.district_code ?? 0) ||
        orig.remarks !== (row.remarks ?? "") ||
        orig.demographics !== (row.demographics ?? null))
    ) {
      await conn.query(
        "UPDATE customers SET grade_id=?, name_zh=?, name_en=?, phone=?, phone2=?, contact_name=?, email=?, district_code=?, remarks=?, demographics=CAST(? AS JSON), points_balance=? WHERE id=?",
        [
          orig.gradeId,
          orig.nameZh,
          orig.nameEn,
          orig.phone,
          orig.phone2,
          orig.contactName,
          orig.email,
          orig.districtCode,
          orig.remarks,
          orig.demographics,
          orig.pointsBalance,
          orig.id,
        ],
      );
    }
  }

  const [curBal] = await conn.query(
    "SELECT id, on_hand_qty, moving_avg_cost FROM stock_balances WHERE id <= ?",
    [m.stockBalances],
  );
  const snapBalMap = new Map(snap.stockBalances.map((b) => [b.id, b]));
  for (const row of curBal as Array<{ id: number; on_hand_qty: string; moving_avg_cost: string }>) {
    const orig = snapBalMap.get(row.id);
    if (orig && (orig.onHandQty !== row.on_hand_qty || orig.movingAvgCost !== row.moving_avg_cost)) {
      await conn.query("UPDATE stock_balances SET on_hand_qty=?, moving_avg_cost=? WHERE id=?", [
        orig.onHandQty,
        orig.movingAvgCost,
        orig.id,
      ]);
    }
  }
}
