-- =====================================================================
-- ReadFlix Pro SaaS — Complete MySQL Schema (phpMyAdmin / MySQL 5.7+ / 8.0+ / MariaDB 10.2+)
-- Mapped from latest Mongoose models:
--   SuperAdmin, Library, Branch, Seat, Staff (+ staff_branches), Student, Payment, WaAuth
--
-- Hosting notes:
--   1. Shared hosting (cPanel / Hostinger) par pehle panel se DB create karke
--      phir phpMyAdmin mein us DB ko select karke yeh file Import karein.
--      (Neeche CREATE DATABASE / USE commented hain taaki permission error na aaye.)
--   2. API responses mein existing React web app (easy-libe.vercel.app) ke liye
--      har object mein `_id` alias zaroor return karein (`_id: row.id`).
--   3. Existing MongoDB ObjectIds preserve karne hon to `id` ko `CHAR(24)` karein
--      (fresh setup ke liye `BIGINT UNSIGNED AUTO_INCREMENT` best hai).
--   4. MySQL 5.7 / MariaDB compatibility ke liye JSON columns par expression
--      DEFAULT nahi lagaya gaya hai — defaults backend code se insert karein.
--   5. Dates aur auto-reminder cron logic IST (+05:30) mein hi handle karein.
-- =====================================================================

-- CREATE DATABASE IF NOT EXISTS readflix_pro
--   CHARACTER SET utf8mb4
--   COLLATE utf8mb4_unicode_ci;
-- USE readflix_pro;

SET NAMES utf8mb4;
SET time_zone = '+05:30';

-- ---------------------------------------------------------------------
-- 1. super_admins (MongoDB: SuperAdmin)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS super_admins (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  name VARCHAR(120) NOT NULL DEFAULT 'Super Admin',
  email VARCHAR(191) NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uk_super_admins_email (email)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------
-- 2. libraries (MongoDB: Library)
--    JSON fields (backend default values):
--      business_types: ["library"]
--      features: {
--        "multi_branch": false,
--        "reserve_non_reserve": false,
--        "whatsapp_automation": false,
--        "whatsapp_bulk_only": false,
--        "staff_enabled": false
--      }
--      slot_plans: [
--        { "hours": 6,  "monthly_fee": 600,  "non_reserved_fee": 450 },
--        { "hours": 12, "monthly_fee": 900,  "non_reserved_fee": 700 },
--        { "hours": 24, "monthly_fee": 1400, "non_reserved_fee": 1000 }
--      ]
--      offers: [
--        { "label": "3 Month Offer", "type": "percent", "value": 10, "hours": 0, "min_months": 3, "new_only": false }
--      ]
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS libraries (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  name VARCHAR(160) NOT NULL,
  owner_name VARCHAR(120) NOT NULL,
  phone VARCHAR(20) NOT NULL,
  email VARCHAR(191) NOT NULL DEFAULT '',
  password_hash VARCHAR(255) NOT NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,

  -- Super Admin controlled config
  business_type ENUM('library', 'hostel', 'coaching') NOT NULL DEFAULT 'library',
  business_types JSON NULL,
  features JSON NULL,

  -- Owner configurable settings
  upi_id VARCHAR(120) NOT NULL DEFAULT '',
  registration_fee DECIMAL(10, 2) NOT NULL DEFAULT 0.00,
  demo_enabled TINYINT(1) NOT NULL DEFAULT 1,
  demo_days TINYINT UNSIGNED NOT NULL DEFAULT 2,
  late_fee_grace_days INT UNSIGNED NOT NULL DEFAULT 5,
  late_fee_amount DECIMAL(10, 2) NOT NULL DEFAULT 100.00,
  auto_receipt_wa TINYINT(1) NOT NULL DEFAULT 1,
  reminder_time VARCHAR(5) NOT NULL DEFAULT '17:00',       -- HH:mm in IST
  last_auto_reminder_date VARCHAR(10) NOT NULL DEFAULT '',  -- YYYY-MM-DD in IST
  slot_plans JSON NULL,
  offers JSON NULL,

  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uk_libraries_phone (phone),
  KEY idx_libraries_email (email),
  KEY idx_libraries_active_reminder (is_active, reminder_time, last_auto_reminder_date)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------
-- 3. branches (MongoDB: Branch)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS branches (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  library_id BIGINT UNSIGNED NOT NULL,
  name VARCHAR(140) NOT NULL,
  address VARCHAR(255) NOT NULL DEFAULT '',
  phone VARCHAR(20) NOT NULL DEFAULT '',
  total_seats INT UNSIGNED NOT NULL DEFAULT 30,
  max_non_reserved INT UNSIGNED NOT NULL DEFAULT 20,
  is_default TINYINT(1) NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_branches_library (library_id),
  CONSTRAINT fk_branches_library
    FOREIGN KEY (library_id) REFERENCES libraries (id)
    ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------
-- 4. seats (MongoDB: Seat)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS seats (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  library_id BIGINT UNSIGNED NOT NULL,
  branch_id BIGINT UNSIGNED NOT NULL,
  seat_number INT UNSIGNED NOT NULL,
  label VARCHAR(60) NOT NULL DEFAULT '',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uk_seats_branch_number (branch_id, seat_number),
  KEY idx_seats_library (library_id),
  CONSTRAINT fk_seats_library
    FOREIGN KEY (library_id) REFERENCES libraries (id)
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT fk_seats_branch
    FOREIGN KEY (branch_id) REFERENCES branches (id)
    ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------
-- 5. staff (MongoDB: Staff)
--    JSON permissions default (set in backend):
--      {
--        "can_assign_student": true,
--        "can_renew_fee": true,
--        "can_vacate_student": false,
--        "can_reopen_student": true,
--        "can_view_payments": false,
--        "can_manage_seats": false,
--        "can_send_bulk_wa": false,
--        "can_edit_settings": false
--      }
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS staff (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  library_id BIGINT UNSIGNED NOT NULL,
  name VARCHAR(120) NOT NULL,
  phone VARCHAR(20) NOT NULL,
  email VARCHAR(191) NOT NULL DEFAULT '',
  password_hash VARCHAR(255) NOT NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  is_full_access TINYINT(1) NOT NULL DEFAULT 0,
  permissions JSON NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uk_staff_phone (phone),
  KEY idx_staff_library (library_id),
  KEY idx_staff_email (email),
  CONSTRAINT fk_staff_library
    FOREIGN KEY (library_id) REFERENCES libraries (id)
    ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------
-- 6. staff_branches (replaces MongoDB Staff.branch_ids array)
--    Rule: Agar is staff ke liye koi row nahi hai = ALL branches access.
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS staff_branches (
  staff_id BIGINT UNSIGNED NOT NULL,
  branch_id BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (staff_id, branch_id),
  KEY idx_staff_branches_branch (branch_id),
  CONSTRAINT fk_staff_branches_staff
    FOREIGN KEY (staff_id) REFERENCES staff (id)
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT fk_staff_branches_branch
    FOREIGN KEY (branch_id) REFERENCES branches (id)
    ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------
-- 7. students (MongoDB: Student)
--    Note: seat_id uses ON DELETE SET NULL taaki seat delete/resize hone
--          par student record delete na ho.
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS students (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  library_id BIGINT UNSIGNED NOT NULL,
  branch_id BIGINT UNSIGNED NOT NULL,
  seat_type ENUM('reserved', 'non_reserved') NOT NULL DEFAULT 'reserved',
  seat_id BIGINT UNSIGNED NULL DEFAULT NULL,
  seat_number INT UNSIGNED NULL DEFAULT NULL,

  name VARCHAR(120) NOT NULL,
  phone VARCHAR(20) NOT NULL,
  email VARCHAR(191) NOT NULL DEFAULT '',
  notes TEXT NULL,

  start_hour TINYINT UNSIGNED NOT NULL DEFAULT 0,       -- 0 to 23
  duration_hours TINYINT UNSIGNED NOT NULL DEFAULT 12,  -- 1 to 24
  plan_months INT UNSIGNED NOT NULL DEFAULT 1,
  fee_amount DECIMAL(10, 2) NOT NULL DEFAULT 0.00,
  is_demo TINYINT(1) NOT NULL DEFAULT 0,

  join_date DATETIME NOT NULL,
  expiry_date DATETIME NOT NULL,
  status ENUM('active', 'vacated') NOT NULL DEFAULT 'active',
  vacated_at DATETIME NULL DEFAULT NULL,
  reopen_count INT UNSIGNED NOT NULL DEFAULT 0,
  last_reminded_date VARCHAR(10) NOT NULL DEFAULT '',   -- YYYY-MM-DD in IST

  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_students_library (library_id),
  KEY idx_students_branch_status (branch_id, status),
  KEY idx_students_seat_status (seat_id, status),
  KEY idx_students_status_expiry (status, expiry_date),
  KEY idx_students_phone (phone),
  CONSTRAINT fk_students_library
    FOREIGN KEY (library_id) REFERENCES libraries (id)
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT fk_students_branch
    FOREIGN KEY (branch_id) REFERENCES branches (id)
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT fk_students_seat
    FOREIGN KEY (seat_id) REFERENCES seats (id)
    ON DELETE SET NULL ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------
-- 8. payments (MongoDB: Payment)
--    Note: student_id nullable with ON DELETE SET NULL taaki historical
--          receipts kabhi na udein (student_name/phone snapshot saved hain).
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS payments (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  library_id BIGINT UNSIGNED NOT NULL,
  branch_id BIGINT UNSIGNED NOT NULL,
  student_id BIGINT UNSIGNED NULL DEFAULT NULL,
  receipt_no VARCHAR(64) NOT NULL,

  student_name VARCHAR(120) NOT NULL,
  student_phone VARCHAR(20) NOT NULL DEFAULT '',
  seat_type ENUM('reserved', 'non_reserved') NOT NULL DEFAULT 'reserved',
  seat_number INT UNSIGNED NULL DEFAULT NULL,
  join_date DATETIME NULL DEFAULT NULL,
  expiry_date DATETIME NULL DEFAULT NULL,

  type ENUM('join', 'renew', 'reopen', 'shift_extra', 'late_fine') NOT NULL DEFAULT 'join',
  amount DECIMAL(10, 2) NOT NULL DEFAULT 0.00,
  late_fee DECIMAL(10, 2) NOT NULL DEFAULT 0.00,
  payment_mode ENUM('Cash', 'UPI', 'Bank') NOT NULL DEFAULT 'Cash',
  months INT UNSIGNED NOT NULL DEFAULT 1,
  note VARCHAR(255) NOT NULL DEFAULT '',
  collected_by VARCHAR(120) NOT NULL DEFAULT 'Owner',
  paid_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,

  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_payments_library_paid (library_id, paid_at),
  KEY idx_payments_branch_paid (branch_id, paid_at),
  KEY idx_payments_student (student_id),
  KEY idx_payments_receipt (receipt_no),
  CONSTRAINT fk_payments_library
    FOREIGN KEY (library_id) REFERENCES libraries (id)
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT fk_payments_branch
    FOREIGN KEY (branch_id) REFERENCES branches (id)
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT fk_payments_student
    FOREIGN KEY (student_id) REFERENCES students (id)
    ON DELETE SET NULL ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------
-- 9. wa_auth (MongoDB: WaAuth — WhatsApp Baileys credentials/keys)
--    IMPORTANT:
--      - MongoDB field `key` renamed to `auth_key` (reserved keyword).
--      - `auth_value` is LONGTEXT (Baileys keys can exceed 64KB TEXT limit).
--      - Existing waauths data migrate karne ki jagah fresh QR scan karwayein.
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS wa_auth (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  library_id BIGINT UNSIGNED NOT NULL,
  auth_key VARCHAR(191) NOT NULL,
  auth_value LONGTEXT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uk_wa_auth_library_key (library_id, auth_key),
  CONSTRAINT fk_wa_auth_library
    FOREIGN KEY (library_id) REFERENCES libraries (id)
    ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- =====================================================================
-- Optional: Seed Super Admin (bcrypt hash generated by Node.js bcryptjs)
-- Example:
--   node -e "console.log(require('bcryptjs').hashSync('StrongPass@123', 10))"
-- Then run:
--   INSERT INTO super_admins (name, email, password_hash)
--   VALUES ('Super Admin', 'admin@readflix.in', '$2a$10$REPLACE_WITH_REAL_HASH');
-- =====================================================================
