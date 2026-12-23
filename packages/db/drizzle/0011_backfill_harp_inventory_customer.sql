-- Backfill missing customer_id, customer_name, and customer_tel on harp_inventory rows
-- linked to bills/customers (e.g. held harp orders promoted on deposit payment before customer sync).
UPDATE `harp_inventory` hi
INNER JOIN `bills` b ON hi.`h_invoice_no` <> '' AND b.`invoice_no` = hi.`h_invoice_no`
SET hi.`customer_id` = b.`customer_id`
WHERE hi.`customer_id` IS NULL
  AND b.`customer_id` IS NOT NULL;
--> statement-breakpoint
UPDATE `harp_inventory` hi
INNER JOIN `customers` c ON c.`id` = hi.`customer_id`
SET
  hi.`customer_name` = CASE
    WHEN TRIM(hi.`customer_name`) = '' THEN
      LEFT(
        TRIM(
          CONCAT(
            COALESCE(NULLIF(TRIM(c.`name_en`), ''), NULLIF(TRIM(c.`name_zh`), ''), ''),
            CASE WHEN NULLIF(TRIM(c.`legacy_id`), '') IS NOT NULL THEN CONCAT(' (', TRIM(c.`legacy_id`), ')') ELSE '' END
          )
        ),
        200
      )
    ELSE hi.`customer_name`
  END,
  hi.`customer_tel` = CASE
    WHEN TRIM(hi.`customer_tel`) = '' THEN
      LEFT(COALESCE(NULLIF(TRIM(c.`phone`), ''), NULLIF(TRIM(c.`phone2`), ''), ''), 80)
    ELSE hi.`customer_tel`
  END
WHERE TRIM(hi.`customer_name`) = '' OR TRIM(hi.`customer_tel`) = '';
