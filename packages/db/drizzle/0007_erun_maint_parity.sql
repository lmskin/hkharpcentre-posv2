ALTER TABLE `products`
  ADD COLUMN `shelf_location` varchar(80) NOT NULL DEFAULT '',
  ADD COLUMN `scheduled_price` decimal(18,4) NULL,
  ADD COLUMN `scheduled_price_date` varchar(10) NULL;
--> statement-breakpoint
ALTER TABLE `customers`
  ADD COLUMN `phone2` varchar(40) NOT NULL DEFAULT '',
  ADD COLUMN `contact_name` varchar(120) NOT NULL DEFAULT '',
  ADD COLUMN `district_code` int NOT NULL DEFAULT 0,
  ADD COLUMN `remarks` varchar(300) NOT NULL DEFAULT '',
  ADD COLUMN `demographics` json NULL;
--> statement-breakpoint
ALTER TABLE `suppliers`
  ADD COLUMN `phone2` varchar(40) NOT NULL DEFAULT '',
  ADD COLUMN `contact_name` varchar(120) NOT NULL DEFAULT '',
  ADD COLUMN `email` varchar(160) NOT NULL DEFAULT '',
  ADD COLUMN `address` varchar(300) NOT NULL DEFAULT '',
  ADD COLUMN `remarks` varchar(300) NOT NULL DEFAULT '';
