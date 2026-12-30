/* eslint-disable no-console */
// Bootstrap the first 3 admins (ALC-001, ALC-002, ALC-003) from a clean database.
//
// Strict 3-admin composition (config.MAX_ADMINS):
//   1. ALC-001 — designation "President",      role ADMIN
//   2. ALC-002 — designation "Secretary",      role ADMIN
//   3. ALC-003 — designation "Executive Member", role ADMIN (the single
//      admin-eligible Executive Member slot)
// Treasurer is NOT an admin role. The script fails loudly on >3 admins or a
// duplicate Executive Member admin slot (ADMIN_CAP_REACHED).
//
// Dry-run by default; --apply creates/updates the three records with APPROVED
// status, sequential membership IDs and hashed passwords. Never prints passwords.
//
// Provide the three real officer phones + passwords through environment
// variables or a JSON file (preferred — keeps passwords out of shell history):
//
//   node server/scripts/seedInitialAdmins.js --file ./admins.json --apply
//   node server/scripts/seedInitialAdmins.js --file ./admins.json --verify
//
// admins.json:
// [
//   { "phone": "98XXXXXXXX", "fullName": "President Name", "dob": "1970-01-01",
//     "password": "a-long-unique-password", "designation": "President", "role": "ADMIN" },
//   { "phone": "98XXXXXXXX", "fullName": "Secretary Name", "dob": "1975-01-01",
//     "password": "another-long-password", "designation": "Secretary", "role": "ADMIN" },
//   { "phone": "98XXXXXXXX", "fullName": "Executive Member Name", "dob": "1980-01-01",
//     "password": "third-long-password", "designation": "Executive Member", "role": "ADMIN" }
// ]
//
// Equivalent env vars: ADMIN_1_PHONE / _NAME / _DOB / _PASSWORD / _DESIGNATION /
// _ROLE (and ADMIN_2_*, ADMIN_3_*). ADMIN_INITIAL_PASSWORD, ADMIN_DOB and
// ADMIN_ADDRESS act as shared fallbacks.
//
// Render environment guardrails (server.js refuses production boot without them):
//   SUPER_ADMIN_PHONES=<phone1>,<phone2>,<phone3>   # exact 10-digit numbers
//   ADMIN_MEMBER_IDS=ALC-001,ALC-002,ALC-003        # default, grants ADMIN
//   JWT_SECRET=<strong random value>
//   FIELD_ENCRYPTION_KEY=<stable strong random value>
// Browsers reach the admin login at POST /api/auth/admin/login — no separate
// secret, just the same phone + password as member login, gated on the account's
// authority status.

const fs = require('fs');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const mongoose = require('mongoose');
const config = require('../src/config/constants');
const { maskMongoUri, assertMongoUri } = require('../src/config/db');
const User = require('../src/models/User');
const {
  resyncDesignationRoles,
  effectiveRole,
  findAdminAccounts,
  designationGrantsAdmin,
  EXEC_ADMIN_DESIGNATION,
  MAX_ADMINS,
} = require('../src/services/roleService');

const ADMIN_IDS = ['ALC-001', 'ALC-002', 'ALC-003'];
const DEFAULT_DESIGNATIONS = ['President', 'Secretary', 'Executive Member'];

function canonicalPhone(v) {
  let digits = String(v || '').replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) digits = digits.slice(2);
  else if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);
  return digits;
}

function compactId(v) {
  return String(v || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function loadAdmins(argv) {
  const fileIdx = argv.indexOf('--file');
  let raw;
  if (fileIdx !== -1) {
    const file = argv[fileIdx + 1];
    if (!file) throw new Error('--file requires a JSON file path');
    const parsed = JSON.parse(fs.readFileSync(path.resolve(file), 'utf8'));
    raw = Array.isArray(parsed) ? parsed : parsed.admins;
  } else {
    raw = ADMIN_IDS.map((_, i) => {
      const n = i + 1;
      const e = (k) => process.env[`ADMIN_${n}_${k}`];
      return {
        phone: e('PHONE'),
        fullName: e('NAME'),
        dob: e('DOB') || process.env.ADMIN_DOB,
        password: e('PASSWORD') || process.env.ADMIN_INITIAL_PASSWORD,
        designation: e('DESIGNATION') || DEFAULT_DESIGNATIONS[i],
        role: e('ROLE') || 'ADMIN',
        address: e('ADDRESS') || process.env.ADMIN_ADDRESS || config.CLUB.address,
      };
    });
  }
  if (!Array.isArray(raw) || raw.length > MAX_ADMINS) {
    throw new Error(
      `ADMIN_CAP_REACHED: at most ${MAX_ADMINS} admins may be seeded ` +
        '(ALC-001 President, ALC-002 Secretary, ALC-003 Executive Member)'
    );
  }
  if (raw.length !== MAX_ADMINS) {
    throw new Error('Exactly 3 admins are required (ALC-001, ALC-002, ALC-003)');
  }
  const distinctPhones = new Set(raw.map((a) => canonicalPhone(a.phone || a.phoneNumber || a.identifier)));
  if (distinctPhones.size !== 3) {
    throw new Error('The 3 admin phone numbers must be distinct');
  }

  const admins = raw.map((a, i) => {
    const phone = canonicalPhone(a.phone || a.phoneNumber || a.identifier);
    const password = String(a.password || '');
    const dob = a.dob || a.dateOfBirth;
    const designation = String(a.designation == null ? DEFAULT_DESIGNATIONS[i] : a.designation).trim();
    const role = String(a.role || 'ADMIN').trim().toUpperCase();
    const fullName = String(a.fullName || a.name || '').trim();

    if (phone.length !== 10) throw new Error(`Admin ${i + 1}: a valid 10-digit phone is required`);
    if (!fullName) throw new Error(`Admin ${i + 1}: fullName is required`);
    if (!dob || Number.isNaN(new Date(dob).getTime())) {
      throw new Error(`Admin ${i + 1}: a valid dob (YYYY-MM-DD) is required`);
    }
    if (password.length < config.PASSWORD.minLength || password.length > config.PASSWORD.maxLength) {
      throw new Error(
        `Admin ${i + 1}: password must be ${config.PASSWORD.minLength}-${config.PASSWORD.maxLength} characters`
      );
    }
    if (/^(.)\1+$/.test(password)) throw new Error(`Admin ${i + 1}: password is too simple`);
    if (designation && !config.DESIGNATION_ROLES.includes(designation)) {
      throw new Error(`Admin ${i + 1}: invalid designation "${designation}"`);
    }
    if (!['ADMIN', 'SUPER_ADMIN'].includes(role)) {
      throw new Error(`Admin ${i + 1}: role must be ADMIN or SUPER_ADMIN`);
    }
    return {
      membershipId: ADMIN_IDS[i],
      phone,
      fullName,
      dob: new Date(dob),
      age: Math.floor((Date.now() - new Date(dob).getTime()) / (365.25 * 24 * 60 * 60 * 1000)),
      address: String(a.address || config.CLUB.address),
      email: String(a.email || config.CLUB.email),
      password,
      designation,
      role,
    };
  });
  validateAdminComposition(admins);
  return admins;
}

// Strict composition guard: President, Secretary and exactly ONE Executive
// Member admin slot. Treasurer is never an admin role, and a second Executive
// Member admin or >3 admins fails loudly with ADMIN_CAP_REACHED.
function validateAdminComposition(admins) {
  if (!Array.isArray(admins) || admins.length !== MAX_ADMINS) {
    throw new Error(
      `ADMIN_CAP_REACHED: exactly ${MAX_ADMINS} admin slots are allowed ` +
        '(President, Secretary, one Executive Member)'
    );
  }
  const designations = admins.map((a) => String(a.designation || '').trim());
  const expected = ['President', 'Secretary', EXEC_ADMIN_DESIGNATION];
  designations.forEach((d, i) => {
    if (d !== expected[i]) {
      throw new Error(
        `ADMIN_CAP_REACHED: ${ADMIN_IDS[i]} must be "${expected[i]}"; got "${d || '(none)'}". ` +
          'Treasurer is NOT an admin role, and only one Executive Member admin slot is allowed.'
      );
    }
  });
  if (designations.filter((d) => d === EXEC_ADMIN_DESIGNATION).length !== 1) {
    throw new Error(
      `ADMIN_CAP_REACHED: exactly one "${EXEC_ADMIN_DESIGNATION}" admin slot is allowed`
    );
  }
  if (new Set(admins.map((a) => canonicalPhone(a.phone))).size !== MAX_ADMINS) {
    throw new Error('ADMIN_CAP_REACHED: the 3 admin phone numbers must be distinct');
  }
  return true;
}

async function verifyLogins(admins, baseUrl) {
  const url = `${String(baseUrl || '').replace(/\/+$/, '')}/api/auth/admin/login`;
  console.log(`\nVerifying POST ${url} for all 3 admins...`);
  let ok = true;
  for (const a of admins) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: a.phone, password: a.password }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.token) {
        console.log(
          `  OK   ${a.membershipId} phone=${a.phone} role=${data.user?.role} designation=${data.user?.designation || '(none)'}`
        );
      } else {
        ok = false;
        console.log(`  FAIL ${a.membershipId} phone=${a.phone} HTTP ${res.status}: ${data.message || 'no token'}`);
      }
    } catch (err) {
      ok = false;
      console.log(`  FAIL ${a.membershipId} phone=${a.phone}: ${err.message}`);
    }
  }
  if (!ok) {
    console.log(
      '  Hint: check SUPER_ADMIN_PHONES on the server you are testing, and confirm ' +
        'the seeded passwords match. ALC-001 is additionally admitted via its ALC-001 membership ID.'
    );
  }
  return ok;
}

async function run() {
  const argv = process.argv.slice(2);
  const apply = argv.includes('--apply');
  const verify = argv.includes('--verify');
  if (argv.includes('--help')) {
    console.log('Usage: node server/scripts/seedInitialAdmins.js [--file admins.json] [--apply] [--verify]');
    return;
  }
  const admins = loadAdmins(argv);
  const phones = admins.map((a) => a.phone);
  if (new Set(phones).size !== 3) throw new Error('The 3 admin phone numbers must be distinct');

  console.log('\nTarget membership IDs:', ADMIN_IDS.join(', '));
  console.log('Mode:', apply ? 'APPLY (create/update 3 admins)' : 'DRY RUN (no changes)');
  console.log('\nPlanned admin accounts (passwords never printed):');
  for (const a of admins) {
    console.log(
      `  ${a.membershipId}  phone=${a.phone}  ${a.fullName}  dob=${a.dob.toISOString().slice(0, 10)}` +
        `  designation=${a.designation || '(none)'}  role=${a.role}`
    );
  }

  const configuredPhones = new Set(config.SUPER_ADMIN_PHONES.map(canonicalPhone));
  const missing = phones.filter((p) => !configuredPhones.has(p));
  console.log('\nRequired Render env guardrails:');
  console.log(`  SUPER_ADMIN_PHONES=${phones.join(',')}`);
  console.log(`  ADMIN_MEMBER_IDS=${config.ADMIN_MEMBER_IDS.join(',')}`);
  console.log(`  JWT_SECRET=<strong random value>`);
  console.log(`  FIELD_ENCRYPTION_KEY=<stable strong random value>`);
  if (missing.length) {
    console.log(
      `  [WARN] SUPER_ADMIN_PHONES in this environment does not include: ${missing.join(', ')}. ` +
        'Add the line above in Render → Environment and redeploy, or ALC-002 / ALC-003 will be ' +
        'rejected by POST /api/auth/admin/login.'
    );
  } else {
    console.log('  [OK] SUPER_ADMIN_PHONES already covers all 3 admin numbers.');
  }

  // --verify alone only calls the live HTTP API; no database connection needed.
  if (apply || !verify) {
    const uriProblem = assertMongoUri(config.MONGO_URI, config.NODE_ENV);
    if (uriProblem) throw new Error(uriProblem);
    await mongoose.connect(config.MONGO_URI, {
      serverSelectionTimeoutMS: parseInt(process.env.MONGO_SERVER_SELECTION_TIMEOUT_MS || '15000', 10),
    });

    try {
      console.log(`\nDatabase: ${mongoose.connection.db.databaseName} @ ${maskMongoUri(config.MONGO_URI)}`);
      const targetKeys = new Set(admins.flatMap((a) => [compactId(a.membershipId), a.phone]));
      const extraAdmins = (await findAdminAccounts()).filter(
        (u) =>
          ![compactId(u.membershipId), canonicalPhone(u.phoneNumber)].some((k) => targetKeys.has(k))
      );
      if (extraAdmins.length) {
        throw new Error(
          `ADMIN_CAP_REACHED: ${extraAdmins.length} existing admin account(s) outside the 3 official ` +
            'slots were found. Run `node server/scripts/resetMembersAndAdmins.js --apply` before seeding.'
        );
      }
      for (const a of admins) {
        const byId = await User.findOne({
          membershipId: { $in: [a.membershipId, compactId(a.membershipId)] },
        });
        const byPhone = await User.findOne({
          $or: [
            { phoneNumber: { $in: [a.phone, `91${a.phone}`, `0${a.phone}`] } },
            { lowerPhone: { $in: [a.phone, `91${a.phone}`] } },
          ],
        });
        if (byId && byPhone && String(byId._id) !== String(byPhone._id)) {
          throw new Error(
            `${a.membershipId} and phone ${a.phone} belong to different records. ` +
              'Run server/scripts/resetMembersAndAdmins.js --apply first.'
          );
        }
        const existing = byId || byPhone;
        if (existing) {
          const existingId = String(existing.membershipId || '');
          if (existingId && compactId(existingId) !== compactId(a.membershipId)) {
            throw new Error(
              `Phone ${a.phone} is already assigned to ${existingId}. ` +
                'Run server/scripts/resetMembersAndAdmins.js --apply first.'
            );
          }
          console.log(`  ${a.membershipId}: found existing record (${existing._id}) — will update`);
        } else {
          console.log(`  ${a.membershipId}: new record`);
        }
      }

      if (!apply) {
        console.log('\nDRY RUN complete. Re-run with --apply to write these 3 admin accounts.\n');
      } else {
        for (const a of admins) {
          let user = await User.findOne({
            membershipId: { $in: [a.membershipId, compactId(a.membershipId)] },
          });
          if (!user) {
            user = await User.findOne({
              $or: [
                { phoneNumber: { $in: [a.phone, `91${a.phone}`, `0${a.phone}`] } },
                { lowerPhone: { $in: [a.phone, `91${a.phone}`] } },
              ],
            });
          }
          if (!user) user = new User({ phoneNumber: a.phone });
          user.fullName = a.fullName;
          user.phoneNumber = a.phone; // lowerPhone is refreshed by the pre-save hook
          user.dob = a.dob;
          user.age = a.age;
          user.address = a.address; // encrypted by the schema setter
          user.email = a.email;
          user.membershipId = a.membershipId;
          user.status = config.STATUS.APPROVED;
          user.role = a.role;
          user.roleSource = a.role === config.ROLES.SUPER_ADMIN ? 'manual' : 'designation';
          user.designation = a.designation;
          user.designationUpdatedAt = a.designation ? new Date() : null;
          user.approvedBy = user.approvedBy || 'Initial admin bootstrap';
          user.approvedAt = user.approvedAt || new Date();
          user.mustChangePassword = false;
          user.password = a.password; // pre('save') hashes it and sets passwordUpdatedAt
          await user.save();
          console.log(`  Saved ${user.membershipId} (${user.phoneNumber}) role=${user.role}`);
        }
        await resyncDesignationRoles();
        for (const a of admins) {
          const saved = await User.findOne({
            membershipId: { $in: [a.membershipId, compactId(a.membershipId)] },
          });
          if (!saved || effectiveRole(saved) !== a.role) {
            throw new Error(`Role verification failed for ${a.membershipId}`);
          }
        }
        console.log('\n3 admins seeded and roles verified.\n');
      }
    } finally {
      await mongoose.disconnect();
    }
    }

  if (verify) {
    const baseUrl =
      process.env.VERIFY_BASE_URL ||
      (config.PUBLIC_API_URL && /^https?:\/\//i.test(config.PUBLIC_API_URL)
        ? config.PUBLIC_API_URL.replace(/\/api\/?$/i, '')
        : `http://localhost:${config.PORT}`);
    const ok = await verifyLogins(admins, baseUrl);
    if (!ok) process.exitCode = 1;
  }
}

if (require.main === module) {
  run().catch((err) => {
    console.error('[seed] Failed:', err.message);
    process.exit(1);
  });
}

module.exports = {
  canonicalPhone,
  compactId,
  loadAdmins,
  validateAdminComposition,
  ADMIN_IDS,
  DEFAULT_DESIGNATIONS,
};
