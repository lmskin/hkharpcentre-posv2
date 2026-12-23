ALTER TABLE `bills` ADD COLUMN `updated_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP;
--> statement-breakpoint
UPDATE `bills` SET `updated_at` = GREATEST(`issued_at`, COALESCE(`paid_at`, `issued_at`));
--> statement-breakpoint
CREATE INDEX `idx_bills_updated_at` ON `bills` (`updated_at`, `id`);
