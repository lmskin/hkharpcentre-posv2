ALTER TABLE `bills` ADD `fulfilled_business_date` varchar(10);--> statement-breakpoint
ALTER TABLE `bills` ADD `pickup_date` varchar(10);--> statement-breakpoint
ALTER TABLE `bills` ADD `is_deposit_order` boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX `idx_bills_shop_fulfilled` ON `bills` (`shop_id`,`fulfilled_business_date`,`status`);--> statement-breakpoint
ALTER TABLE `delivery_orders` ADD `delivery_no` varchar(40);--> statement-breakpoint
ALTER TABLE `delivery_orders` ADD `address_line1` varchar(200) DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `delivery_orders` ADD `address_line2` varchar(200) DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `delivery_orders` ADD `address_line3` varchar(200) DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `delivery_orders` ADD `delivered_date` varchar(10);--> statement-breakpoint
CREATE UNIQUE INDEX `uq_delivery_orders_no` ON `delivery_orders` (`delivery_no`);
