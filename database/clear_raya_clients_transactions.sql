-- Clear Raya Hotel's guest activity: every booking (the "transactions" page and
-- the source rows behind the clients rollup), its guests/packages/payments,
-- plus the branch's referrals, client credit vouchers and client suspensions.
--
-- Kept untouched: the branch itself, rooms, packages, tickets, till sessions,
-- expenses/stock/kiosk records not tied to a referral, staff accounts.
-- Tickets that pointed at a deleted booking keep their row (booking_id -> NULL).
--
-- Usage:  mysql -u bnb_user -p bnb_management < clear_raya_clients_transactions.sql

START TRANSACTION;

SET @raya := (SELECT id FROM bnb_branch WHERE LOWER(name) = 'raya hotel' LIMIT 1);

-- Check the matched branch before the deletes below commit — run this first if unsure.
SELECT @raya AS raya_branch_id, (SELECT name FROM bnb_branch WHERE id = @raya) AS matched_branch;

-- Payment edit history on the branch's bookings.
DELETE pc FROM bnb_bookingpaymentcorrection pc
JOIN bnb_bookingpayment p ON p.id = pc.payment_id
JOIN bnb_booking b ON b.id = p.booking_id
WHERE b.branch_id = @raya;

-- Payments recorded on the branch's bookings.
DELETE p FROM bnb_bookingpayment p
JOIN bnb_booking b ON b.id = p.booking_id
WHERE b.branch_id = @raya;

-- Extra packages sold on the branch's bookings.
DELETE bp FROM bnb_bookingpackage bp
JOIN bnb_booking b ON b.id = bp.booking_id
WHERE b.branch_id = @raya;

-- Companion guests on the branch's bookings.
DELETE bg FROM bnb_bookingguest bg
JOIN bnb_booking b ON b.id = bg.booking_id
WHERE b.branch_id = @raya;

-- Referral commission payout expenses logged against this branch's referrals.
DELETE e FROM bnb_expense e
JOIN bnb_referral r ON r.id = e.referral_id
WHERE r.branch_id = @raya;

-- The branch's referrals.
DELETE FROM bnb_referral WHERE branch_id = @raya;

-- Client credit vouchers held by the branch.
DELETE FROM bnb_voucher WHERE branch_id = @raya;

-- Client suspensions / holds.
DELETE FROM bnb_clientsuspension WHERE branch_id = @raya;

-- The bookings themselves — the branch's transactions and client records.
DELETE FROM bnb_booking WHERE branch_id = @raya;

COMMIT;

-- Verify: all counts should be 0.
SELECT
  (SELECT COUNT(*) FROM bnb_booking WHERE branch_id = @raya)     AS bookings_left,
  (SELECT COUNT(*) FROM bnb_referral WHERE branch_id = @raya)    AS referrals_left,
  (SELECT COUNT(*) FROM bnb_voucher WHERE branch_id = @raya)     AS vouchers_left,
  (SELECT COUNT(*) FROM bnb_clientsuspension WHERE branch_id = @raya) AS suspensions_left;
