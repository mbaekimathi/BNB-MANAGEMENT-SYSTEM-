-- ============================================================
-- Delete all clients + their transactions for the KAPOK branch.
--
-- Clients are a rollup over bookings, so this wipes the branch's
-- bookings and everything hanging off them: companions, package
-- sales, payments (+ correction log), referrals, credit vouchers
-- and client suspensions.
--
-- KEPT on purpose: the branch itself, rooms, staff, till
-- sessions/drawings, expenses, stock purchases, kiosk records,
-- tickets, room activities. Tickets/expenses that pointed at the
-- deleted rows keep their record with the link cleared to NULL.
--
-- Run in MySQL Workbench / mysql client against bnb_management.
-- ============================================================

USE bnb_management;

-- The branch to wipe — edit the name here if needed.
SET @branch := (SELECT id FROM bnb_branch WHERE name = 'KAPOK');

-- ---- PREVIEW (optional): what will be removed ----------------
SELECT @branch AS kapok_branch_id;
SELECT COUNT(DISTINCT client_key) AS clients,
       COUNT(*)                   AS bookings
FROM   bnb_booking WHERE branch_id = @branch;
SELECT
  (SELECT COUNT(*) FROM bnb_bookingpayment p
     JOIN bnb_booking b ON p.booking_id = b.id
     WHERE b.branch_id = @branch)                          AS payments,
  (SELECT COUNT(*) FROM bnb_bookingpaymentcorrection pc
     JOIN bnb_bookingpayment p ON pc.payment_id = p.id
     JOIN bnb_booking b ON p.booking_id = b.id
     WHERE b.branch_id = @branch)                          AS payment_corrections,
  (SELECT COUNT(*) FROM bnb_bookingpackage pk
     JOIN bnb_booking b ON pk.booking_id = b.id
     WHERE b.branch_id = @branch)                          AS packages,
  (SELECT COUNT(*) FROM bnb_bookingguest g
     JOIN bnb_booking b ON g.booking_id = b.id
     WHERE b.branch_id = @branch)                          AS companions,
  (SELECT COUNT(*) FROM bnb_referral
     WHERE branch_id = @branch)                            AS referrals,
  (SELECT COUNT(*) FROM bnb_voucher
     WHERE branch_id = @branch)                            AS vouchers,
  (SELECT COUNT(*) FROM bnb_clientsuspension
     WHERE branch_id = @branch)                            AS suspensions;
-- -------------------------------------------------------------

START TRANSACTION;

-- 1. Clear the SET_NULL links on records that survive, so the
--    FK constraints don't block the deletes.
UPDATE bnb_expense e
JOIN   bnb_referral r ON e.referral_id = r.id
SET    e.referral_id = NULL
WHERE  r.branch_id = @branch;

UPDATE bnb_ticket t
JOIN   bnb_booking b ON t.booking_id = b.id
SET    t.booking_id = NULL
WHERE  b.branch_id = @branch;

-- Any voucher (even one issued by another branch) that was spent
-- on a kapok booking loses its redemption link.
UPDATE bnb_voucher v
JOIN   bnb_booking b ON v.redeemed_booking_id = b.id
SET    v.redeemed_booking_id = NULL
WHERE  b.branch_id = @branch;

-- 2. Delete leaf-first so FK constraints are satisfied.
DELETE pc
FROM   bnb_bookingpaymentcorrection pc
JOIN   bnb_bookingpayment p ON pc.payment_id = p.id
JOIN   bnb_booking b ON p.booking_id = b.id
WHERE  b.branch_id = @branch;

DELETE p
FROM   bnb_bookingpayment p
JOIN   bnb_booking b ON p.booking_id = b.id
WHERE  b.branch_id = @branch;

DELETE pk
FROM   bnb_bookingpackage pk
JOIN   bnb_booking b ON pk.booking_id = b.id
WHERE  b.branch_id = @branch;

DELETE g
FROM   bnb_bookingguest g
JOIN   bnb_booking b ON g.booking_id = b.id
WHERE  b.branch_id = @branch;

DELETE FROM bnb_referral         WHERE branch_id = @branch;
DELETE FROM bnb_voucher          WHERE branch_id = @branch;
DELETE FROM bnb_clientsuspension WHERE branch_id = @branch;
DELETE FROM bnb_booking          WHERE branch_id = @branch;

-- Check the result, then COMMIT (or ROLLBACK to undo).
SELECT ROW_COUNT() AS bookings_deleted;
COMMIT;
