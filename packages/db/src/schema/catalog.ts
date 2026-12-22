import {
  mysqlTable,
  int,
  varchar,
  decimal,
  boolean,
  datetime,
  json,
  uniqueIndex,
  index,
} from "drizzle-orm/mysql-core";
import { sql } from "drizzle-orm";
import { shops } from "./org-auth";

export const categories = mysqlTable(
  "categories",
  {
    id: int("id").primaryKey().autoincrement(),
    legacyC1: int("legacy_c1").notNull(),
    nameZh: varchar("name_zh", { length: 120 }).notNull(),
    nameEn: varchar("name_en", { length: 120 }).notNull(),
    sortOrder: int("sort_order").notNull().default(0),
  },
  (t) => [uniqueIndex("uq_categories_c1").on(t.legacyC1)],
);

export const subcategories = mysqlTable(
  "subcategories",
  {
    id: int("id").primaryKey().autoincrement(),
    categoryId: int("category_id").references(() => categories.id, { onDelete: "cascade" }),
    legacyC1: int("legacy_c1").notNull(),
    legacyC1s1: int("legacy_c1s1").notNull(),
    nameZh: varchar("name_zh", { length: 120 }).notNull(),
    nameEn: varchar("name_en", { length: 120 }).notNull(),
    sortOrder: int("sort_order").notNull().default(0),
  },
  (t) => [
    uniqueIndex("uq_subcategories_c1_c1s1").on(t.legacyC1, t.legacyC1s1),
    index("idx_subcategories_c1").on(t.legacyC1),
  ],
);

export const secondaryCategories = mysqlTable(
  "secondary_categories",
  {
    id: int("id").primaryKey().autoincrement(),
    kind: varchar("kind", { length: 8 }).notNull(), // 'C2' | 'C3'
    legacyKey: int("legacy_key").notNull(),
    nameZh: varchar("name_zh", { length: 160 }).notNull(),
    nameEn: varchar("name_en", { length: 160 }).notNull().default(""),
    sortOrder: int("sort_order").notNull().default(0),
    active: boolean("active").notNull().default(true),
  },
  (t) => [
    uniqueIndex("uq_secondary_cat_kind_key").on(t.kind, t.legacyKey),
    index("idx_secondary_cat_kind").on(t.kind, t.sortOrder),
  ],
);

export const units = mysqlTable(
  "units",
  {
    id: int("id").primaryKey().autoincrement(),
    legacyUn: int("legacy_un").notNull(),
    nameZh: varchar("name_zh", { length: 40 }).notNull(),
    nameEn: varchar("name_en", { length: 40 }).notNull(),
  },
  (t) => [uniqueIndex("uq_units_un").on(t.legacyUn)],
);

export const products = mysqlTable(
  "products",
  {
    id: int("id").primaryKey().autoincrement(),
    shopId: int("shop_id")
      .notNull()
      .references(() => shops.id),
    barcode: varchar("barcode", { length: 40 }).notNull(), // V47 ProductOnSale.BC
    ubc: varchar("ubc", { length: 40 }).notNull().default(""),
    nameZh: varchar("name_zh", { length: 200 }).notNull(),
    nameEn: varchar("name_en", { length: 200 }).notNull().default(""),
    shortName: varchar("short_name", { length: 120 }).notNull().default(""),
    remarks: varchar("remarks", { length: 500 }).notNull().default(""),
    shelfLocation: varchar("shelf_location", { length: 80 }).notNull().default(""),
    brand: varchar("brand", { length: 80 }).notNull().default(""),
    minStock: int("min_stock").notNull().default(0),
    colorName: varchar("color_name", { length: 80 }).notNull().default(""),
    sizeName: varchar("size_name", { length: 80 }).notNull().default(""),
    categoryId: int("category_id").references(() => categories.id),
    legacyC1: int("legacy_c1").notNull().default(0),
    legacyC1s1: int("legacy_c1s1").notNull().default(0),
    legacyC2: int("legacy_c2").notNull().default(0),
    legacyC3: int("legacy_c3").notNull().default(0),
    unitId: int("unit_id").references(() => units.id),
    sellPrice: decimal("sell_price", { precision: 18, scale: 4 }).notNull().default("0.0000"),
    fixedPrice: decimal("fixed_price", { precision: 18, scale: 4 }),
    scheduledPrice: decimal("scheduled_price", { precision: 18, scale: 4 }),
    scheduledPriceDate: varchar("scheduled_price_date", { length: 10 }),
    lastPurchaseCost: decimal("last_purchase_cost", { precision: 18, scale: 4 }).notNull().default("0.0000"),
    avgCost: decimal("avg_cost", { precision: 18, scale: 4 }).notNull().default("0.0000"),
    allowItemDiscount: boolean("allow_item_discount").notNull().default(true),
    excludeFromCrmBonus: boolean("exclude_from_crm_bonus").notNull().default(false),
    active: boolean("active").notNull().default(true),
    updatedAt: datetime("updated_at").notNull().default(sql`CURRENT_TIMESTAMP`),
  },
  (t) => [
    uniqueIndex("uq_products_shop_barcode").on(t.shopId, t.barcode),
    index("idx_products_ubc").on(t.ubc),
    index("idx_products_c1").on(t.legacyC1),
  ],
);

export const posMenus = mysqlTable(
  "pos_menus",
  {
    id: int("id").primaryKey().autoincrement(),
    shopId: int("shop_id")
      .notNull()
      .references(() => shops.id),
    code: varchar("code", { length: 32 }).notNull(),
    titleZh: varchar("title_zh", { length: 120 }).notNull(),
    titleEn: varchar("title_en", { length: 120 }).notNull(),
    sortOrder: int("sort_order").notNull().default(0),
  },
  (t) => [uniqueIndex("uq_pos_menus_shop_code").on(t.shopId, t.code)],
);

export const posMenuButtons = mysqlTable(
  "pos_menu_buttons",
  {
    id: int("id").primaryKey().autoincrement(),
    menuId: int("menu_id")
      .notNull()
      .references(() => posMenus.id, { onDelete: "cascade" }),
    productId: int("product_id").references(() => products.id),
    labelZh: varchar("label_zh", { length: 80 }).notNull(),
    labelEn: varchar("label_en", { length: 80 }).notNull(),
    gridPosition: int("grid_position").notNull().default(0),
    colorHex: varchar("color_hex", { length: 16 }),
  },
  (t) => [uniqueIndex("uq_menu_btn_pos").on(t.menuId, t.gridPosition)],
);

export const labelTemplates = mysqlTable("label_templates", {
  id: int("id").primaryKey().autoincrement(),
  name: varchar("name", { length: 80 }).notNull(),
  widthMm: int("width_mm").notNull(),
  heightMm: int("height_mm").notNull(),
  definition: json("definition").notNull(),
});
