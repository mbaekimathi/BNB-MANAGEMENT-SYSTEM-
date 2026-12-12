-- ============================================================
-- Delete ALL clients + their transactions across EVERY branch.
--
-- Clients are a rollup over bookings, so this wipes every booking
-- in the system and everything hanging off them: companions,
-- package sales, payments (+ correction log), referrals, credit
-- vouchers, credit transfers, client suspensions and client
-- clear requests.
--
-- KEPT on purpose: branches, rooms, staff, till sessions/drawings,
-- expenses, stock purchases, kiosk records, tickets, room
-- activities, packages. Tickets/expenses that pointed at the
-- deleted rows keep their record with the link cleared to NULL.
--
-- Run in MySQL Workbench / mysql client against bnb_management.
-- ============================================================

USE bnb_management;

-- ---- PREVIEW (optional): what will be removed ----------------
SELECT COUNT(DISTINCT client_key) AS clients,
       COUNT(*)                   AS bookings
FROM   bnb_booking;
SELECT
  (SELECT COUNT(*) FROM bnb_bookingpayment)            AS payments,
  (SELECT COUNT(*) FROM bnb_bookingpaymentcorrection)  AS payment_corrections,
  (SELECT COUNT(*) FROM bnb_bookingpackage)            AS packages,
  (SELECT COUNT(*) FROM bnb_bookingguest)              AS companions,
  (SELECT COUNT(*) FROM bnb_referral)                  AS referrals,
  (SELECT COUNT(*) FROM bnb_voucher)                   AS vouchers,
  (SELECT COUNT(*) FROM bnb_credittransfer)            AS credit_transfers,
  (SELECT COUNT(*) FROM bnb_clientsuspension)          AS suspensions,
  (SELECT COUNT(*) FROM bnb_clientclearrequest)        AS clear_requests;
-- -------------------------------------------------------------

START TRANSACTION;

-- 1. Clear the SET_NULL links on records that survive, so the
--    FK constraints don't block the deletes.
UPDATE bnb_expense SET referral_id = NULL WHERE referral_id IS NOT NULL;
UPDATE bnb_ticket  SET booking_id  = NULL WHERE booking_id  IS NOT NULL;

-- 2. Delete leaf-first so FK constraints are satisfied.
DELETE pc
FROM   bnb_bookingpaymentcorrection pc
JOIN   bnb_bookingpayment p ON pc.payment_id = p.id;

DELETE FROM bnb_bookingpayment;
DELETE FROM bnb_bookingpackage;
DELETE FROM bnb_bookingguest;
DELETE FROM bnb_credittransfer;
DELETE FROM bnb_referral;
DELETE FROM bnb_voucher;
DELETE FROM bnb_clientsuspension;
DELETE FROM bnb_clientclearrequest;
DELETE FROM bnb_booking;

-- Check the result, then COMMIT (or ROLLBACK to undo).
SELECT ROW_COUNT() AS bookings_deleted;
COMMIT;

-- ---- VERIFY: all counts should be 0 --------------------------
SELECT
  (SELECT COUNT(*) FROM bnb_booking)                   AS bookings_left,
  (SELECT COUNT(*) FROM bnb_bookingpayment)            AS payments_left,
  (SELECT COUNT(*) FROM bnb_bookingpackage)            AS packages_left,
  (SELECT COUNT(*) FROM bnb_bookingguest)              AS companions_left,
  (SELECT COUNT(*) FROM bnb_referral)                  AS referrals_left,
  (SELECT COUNT(*) FROM bnb_voucher)                   AS vouchers_left,
  (SELECT COUNT(*) FROM bnb_credittransfer)            AS transfers_left,
  (SELECT COUNT(*) FROM bnb_clientsuspension)          AS suspensions_left,
  (SELECT COUNT(*) FROM bnb_clientclearrequest)        AS clear_requests_left;
