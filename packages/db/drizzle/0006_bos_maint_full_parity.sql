CREATE TABLE IF NOT EXISTS `secondary_categories` (
  `id` int NOT NULL AUTO_INCREMENT,
  `kind` varchar(8) NOT NULL,
  `legacy_key` int NOT NULL,
  `name_zh` varchar(160) NOT NULL,
  `name_en` varchar(160) NOT NULL DEFAULT '',
  `sort_order` int NOT NULL DEFAULT 0,
  `active` boolean NOT NULL DEFAULT true,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_secondary_cat_kind_key` (`kind`, `legacy_key`),
  KEY `idx_secondary_cat_kind` (`kind`, `sort_order`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_ci;
--> statement-breakpoint
ALTER TABLE `products` ADD `legacy_c2` int DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `products` ADD `legacy_c3` int DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `staff` ADD `phone` varchar(40) DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `staff` ADD `card_no` varchar(40) DEFAULT '' NOT NULL;
--> statement-breakpoint
INSERT IGNORE INTO `secondary_categories` (`kind`, `legacy_key`, `name_zh`, `name_en`, `sort_order`, `active`) VALUES
  ('C2', 0, 'NA', 'NA', 0, 1),
  ('C3', 0, 'NA', 'NA', 0, 1);
