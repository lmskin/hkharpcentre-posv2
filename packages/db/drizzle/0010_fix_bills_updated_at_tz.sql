UPDATE `bills`
SET `updated_at` = GREATEST(`issued_at`, COALESCE(`paid_at`, `issued_at`))
WHERE TIMESTAMPDIFF(HOUR, `issued_at`, `updated_at`) >= 7
  AND `updated_at` > NOW() - INTERVAL 2 DAY;
