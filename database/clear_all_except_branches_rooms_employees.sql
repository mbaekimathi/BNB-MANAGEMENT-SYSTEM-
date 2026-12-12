-- ============================================================
-- Wipe EVERYTHING except: branches, rooms and employees.
--
-- KEPT (master data):
--   bnb_branch, bnb_branchsettings          — branch details
--   bnb_room, bnb_roomphoto                 — room details
--   accounts_user (+ its group/permission   — employee details
--   link tables)
--   auth_* / django_content_type /          — Django internals,
--   django_migrations / django_session        required by the app
--
-- DELETED (all clients, sales and reports):
--   bookings, companions, package sales, payments (+ corrections),
--   referrals, vouchers, credit transfers, suspensions, clear
--   requests, tickets (+ items/attachments), room activities,
--   extra packages, suppliers, expenses, stock purchases, till
--   sessions/drawings, kiosk items/receipts/purchases/movements,
--   KRA codes, and all HR records (attendance, leave, payroll,
--   task types/assignments).
--
-- Rows are deleted leaf-first so FK constraints are satisfied.
-- Run in MySQL Workbench / mysql client against bnb_management.
-- ============================================================

USE bnb_management;

-- ---- PREVIEW (optional): what will be removed ----------------
SELECT
  (SELECT COUNT(*) FROM bnb_booking)                   AS bookings,
  (SELECT COUNT(*) FROM bnb_bookingguest)              AS companions,
  (SELECT COUNT(*) FROM bnb_bookingpackage)            AS package_sales,
  (SELECT COUNT(*) FROM bnb_bookingpayment)            AS payments,
  (SELECT COUNT(*) FROM bnb_ticket)                    AS tickets,
  (SELECT COUNT(*) FROM bnb_roomactivity)              AS room_activities,
  (SELECT COUNT(*) FROM bnb_expense)                   AS expenses,
  (SELECT COUNT(*) FROM bnb_stockpurchase)             AS stock_purchases,
  (SELECT COUNT(*) FROM bnb_tillsession)               AS till_sessions,
  (SELECT COUNT(*) FROM bnb_kioskreceipt)              AS kiosk_sales,
  (SELECT COUNT(*) FROM hr_attendance)                 AS attendance_rows,
  (SELECT COUNT(*) FROM hr_payrollentry)               AS payroll_rows;
-- -------------------------------------------------------------

START TRANSACTION;

-- 1. Client / booking data (leaf-first).
DELETE pc
FROM   bnb_bookingpaymentcorrection pc
JOIN   bnb_bookingpayment p ON pc.payment_id = p.id;

DELETE FROM bnb_bookingpayment;
DELETE FROM bnb_ticketitem;
DELETE FROM bnb_ticketattachment;
DELETE FROM bnb_ticket;
DELETE FROM bnb_bookingpackage;
DELETE FROM bnb_bookingguest;
DELETE FROM bnb_credittransfer;
DELETE FROM bnb_referral;
DELETE FROM bnb_voucher;
DELETE FROM bnb_clientsuspension;
DELETE FROM bnb_clientclearrequest;
DELETE FROM bnb_booking;

-- 2. Money / stock records.
DELETE FROM bnb_expense;
DELETE FROM bnb_stockpurchase;
DELETE FROM bnb_tilldrawing;
DELETE FROM bnb_tillsession;
DELETE FROM bnb_kioskmovement;
DELETE FROM bnb_kioskreceipt;
DELETE FROM bnb_kioskpurchase;

-- 3. Catalogs and remaining sales records.
DELETE FROM bnb_kioskitem;
DELETE FROM bnb_supplier;
DELETE FROM bnb_extrapackage;
DELETE FROM bnb_roomactivity_rooms;
DELETE FROM bnb_roomactivity;
DELETE FROM bnb_kracode;

-- 4. HR records (attendance, leave, payroll, tasks) — the employee
--    accounts themselves in accounts_user are kept.
DELETE FROM hr_taskassignment;
DELETE FROM hr_tasktype;
DELETE FROM hr_attendance;
DELETE FROM hr_leaverequest;
DELETE FROM hr_payrollentry;

-- 5. Optional housekeeping — uncomment if you also want to clear
--    the admin action history and outstanding login tokens.
-- DELETE FROM django_admin_log;
-- DELETE FROM token_blacklist_blacklistedtoken;
-- DELETE FROM token_blacklist_outstandingtoken;

-- Check the result, then COMMIT (or ROLLBACK to undo).
COMMIT;

-- ---- VERIFY: every count should be 0 --------------------------
SELECT
  (SELECT COUNT(*) FROM bnb_booking)                   AS bookings_left,
  (SELECT COUNT(*) FROM bnb_bookingpayment)            AS payments_left,
  (SELECT COUNT(*) FROM bnb_bookingpackage)            AS packages_left,
  (SELECT COUNT(*) FROM bnb_bookingguest)              AS companions_left,
  (SELECT COUNT(*) FROM bnb_ticket)                    AS tickets_left,
  (SELECT COUNT(*) FROM bnb_roomactivity)              AS activities_left,
  (SELECT COUNT(*) FROM bnb_referral)                  AS referrals_left,
  (SELECT COUNT(*) FROM bnb_voucher)                   AS vouchers_left,
  (SELECT COUNT(*) FROM bnb_credittransfer)            AS transfers_left,
  (SELECT COUNT(*) FROM bnb_clientsuspension)          AS suspensions_left,
  (SELECT COUNT(*) FROM bnb_clientclearrequest)        AS clear_requests_left,
  (SELECT COUNT(*) FROM bnb_expense)                   AS expenses_left,
  (SELECT COUNT(*) FROM bnb_stockpurchase)             AS stock_left,
  (SELECT COUNT(*) FROM bnb_tillsession)               AS sessions_left,
  (SELECT COUNT(*) FROM bnb_tilldrawing)               AS drawings_left,
  (SELECT COUNT(*) FROM bnb_kioskitem)                 AS kiosk_items_left,
  (SELECT COUNT(*) FROM bnb_kioskreceipt)              AS kiosk_receipts_left,
  (SELECT COUNT(*) FROM bnb_kioskpurchase)             AS kiosk_purchases_left,
  (SELECT COUNT(*) FROM bnb_kioskmovement)             AS kiosk_moves_left,
  (SELECT COUNT(*) FROM bnb_supplier)                  AS suppliers_left,
  (SELECT COUNT(*) FROM bnb_extrapackage)              AS packages_catalog_left,
  (SELECT COUNT(*) FROM bnb_kracode)                   AS kra_codes_left,
  (SELECT COUNT(*) FROM hr_attendance)                 AS attendance_left,
  (SELECT COUNT(*) FROM hr_leaverequest)               AS leave_left,
  (SELECT COUNT(*) FROM hr_payrollentry)               AS payroll_left,
  (SELECT COUNT(*) FROM hr_taskassignment)             AS assignments_left,
  (SELECT COUNT(*) FROM hr_tasktype)                   AS task_types_left;

-- ---- VERIFY: these must still have their rows -----------------
SELECT
  (SELECT COUNT(*) FROM bnb_branch)        AS branches_kept,
  (SELECT COUNT(*) FROM bnb_branchsettings) AS branch_settings_kept,
  (SELECT COUNT(*) FROM bnb_room)          AS rooms_kept,
  (SELECT COUNT(*) FROM bnb_roomphoto)     AS room_photos_kept,
  (SELECT COUNT(*) FROM accounts_user)     AS employees_kept;
