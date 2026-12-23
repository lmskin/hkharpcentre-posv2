UPDATE `bills`
SET `invoice_no` = CONCAT(SUBSTRING(`invoice_no`, 1, 3), SUBSTRING(`invoice_no`, 10, 2), SUBSTRING(`invoice_no`, 14))
WHERE `invoice_no` REGEXP '^[RT][0-9]{18}$';
