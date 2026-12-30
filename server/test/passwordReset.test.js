// Regression coverage for the two-step primary-admin password reset.
// Run with: npm --prefix server test
//
// The important invariant: step 1 must SELECT passwordUpdatedAt, because the
// reset JWT embeds it and step 2 compares it against the stored value. Mongoose
// projections are inclusive, so a missing field silently signs every token with
// pwdAt: null and makes every genuine direct reset look expired.

const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const path = require('path');

// Load the server's own .env when present so allowlist alignment is checked
// against the values the server actually boots with.
require(path.join(__dirname, '..', 'node_modules', 'dotenv')).config({
  path: path.join(__dirname, '..', '.env'),
});

const User = require('../src/models/User');
const PasswordResetRequest = require('../src/models/PasswordResetRequest');
const config = require('../src/config/constants');
const roleService = require('../src/services/roleService');

// authController destructures this at require time and a real sync would hit
// the database; the reset itself is all we are exercising here.
const originalRoleSync = roleService.syncDesignationRole;
roleService.syncDesignationRole = async () => {};

const auth = require('../src/controllers/authController');

const originalFindOne = User.findOne;
const originalFindById = User.findById;
const originalRequestFindOne = PasswordResetRequest.findOne;
const originalRequestCreate = PasswordResetRequest.create;

const PHONE = '9876543210';
const PRIMARY_PHONE = '9947640062';
const OLD_PWD_AT = new Date('2026-01-01T00:00:00.000Z');
const NEW_PASSWORD = 'Str0ng!Pass2026';

function canonicalPhone(v) {
  let digits = String(v || '').replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) digits = digits.slice(2);
  else if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);
  return digits;
}

function makeRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };
}

function fakeUser(overrides = {}) {
  const user = {
    _id: '507f1f77bcf86cd799439011',
    fullName: 'Primary Admin',
    phoneNumber: PHONE,
    membershipId: 'ALC-001',
    status: config.STATUS.APPROVED,
    role: config.ROLES.ADMIN,
    designation: 'President',
    passwordUpdatedAt: OLD_PWD_AT,
    password: 'existing-hash',
    mustChangePassword: false,
    async save() {},
    toObject() {
      return { ...this };
    },
    hasPassword() {
      return true;
    },
    verifyPassword() {
      return Promise.resolve(true);
    },
  };
  return Object.assign(user, overrides);
}

// Mimic Mongoose's inclusive projection: only the selected fields are present.
function projectUser(user, fields) {
  const allowed = String(fields || '')
    .split(/\s+/)
    .filter(Boolean);
  const out = {};
  for (const key of allowed) {
    if (Object.prototype.hasOwnProperty.call(user, key)) out[key] = user[key];
  }
  return out;
}

let lastStepOneSelect = '';
let lastStepOneQuery = null;

async function verifyIdentity(stored, { phone = PHONE, membershipId = 'ALC001' } = {}) {
  User.findOne = (query) => {
    lastStepOneQuery = query;
    return {
      select(fields) {
        lastStepOneSelect = String(fields);
        return Promise.resolve(projectUser(stored, fields));
      },
    };
  };
  const res = makeRes();
  await auth.verifyAdminPasswordReset({ body: { phoneNumber: phone, membershipId } }, res);
  return res;
}

async function submitReset(token, stored) {
  let target = null;
  let saved = false;
  User.findById = () => ({
    select(fields) {
      assert.match(String(fields), /\+password/);
      target = fakeUser({ passwordUpdatedAt: stored.passwordUpdatedAt, password: stored.password });
      target.save = async () => {
        saved = true;
      };
      return Promise.resolve(target);
    },
  });
  const res = makeRes();
  await auth.resetPasswordDirect({ body: { resetToken: token, newPassword: NEW_PASSWORD, confirmPassword: NEW_PASSWORD } }, res);
  return { res, target, saved };
}

test.after(() => {
  User.findOne = originalFindOne;
  User.findById = originalFindById;
  PasswordResetRequest.findOne = originalRequestFindOne;
  PasswordResetRequest.create = originalRequestCreate;
  roleService.syncDesignationRole = originalRoleSync;
});

test('step 1 selects passwordUpdatedAt and embeds it in the reset token', async () => {
  const stored = fakeUser();
  const res = await verifyIdentity(stored);

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.adminVerified, true);
  assert.equal(res.body.directReset, true);
  assert.match(lastStepOneSelect, /passwordUpdatedAt/);

  const payload = jwt.verify(res.body.resetToken, config.JWT_SECRET);
  assert.equal(payload.purpose, 'password_reset');
  assert.equal(payload.id, stored._id);
  assert.equal(payload.pwdAt, OLD_PWD_AT.toISOString());
});

test('a freshly issued token completes the direct reset (full round trip)', async () => {
  const stored = fakeUser();
  const stepOne = await verifyIdentity(stored);
  assert.equal(stepOne.statusCode, 200, stepOne.body.message);

  const { res, target, saved } = await submitReset(stepOne.body.resetToken, stored);

  assert.equal(res.statusCode, 200, res.body.message);
  assert.equal(res.body.passwordSaved, true);
  assert.equal(saved, true);
  assert.equal(target.password, NEW_PASSWORD);
  assert.equal(target.mustChangePassword, false);
  assert.ok(res.body.token);
  assert.equal(res.body.user.password, undefined);
});

test('a replayed token is rejected after the password changes', async () => {
  const stored = fakeUser();
  const stepOne = await verifyIdentity(stored);
  const changed = fakeUser({ passwordUpdatedAt: new Date('2026-02-01T00:00:00.000Z') });

  const { res, target, saved } = await submitReset(stepOne.body.resetToken, changed);

  assert.equal(res.statusCode, 400);
  assert.match(res.body.message, /invalid or expired/);
  assert.equal(saved, false);
  assert.equal(target.password, 'existing-hash');
});

test('a wrong phone for an ALC-001 lookup returns PRIMARY_ADMIN_MISMATCH', async () => {
  User.findOne = () => ({ select: () => Promise.resolve(null) });
  const res = makeRes();
  await auth.verifyAdminPasswordReset(
    { body: { phoneNumber: '9999999999', membershipId: 'ALC-001' } },
    res
  );

  assert.equal(res.statusCode, 400);
  assert.equal(res.body.code, 'PRIMARY_ADMIN_MISMATCH');
  assert.equal(res.body.resetToken, undefined);
});

test('first-time setup: no password yet gets a token and saves the first password', async () => {
  const stored = fakeUser({
    phoneNumber: PRIMARY_PHONE,
    lowerPhone: PRIMARY_PHONE,
    password: undefined,
    passwordUpdatedAt: null,
  });
  const stepOne = await verifyIdentity(stored, { phone: PRIMARY_PHONE, membershipId: 'ALC-001' });

  assert.equal(stepOne.statusCode, 200, stepOne.body.message);
  assert.equal(stepOne.body.adminVerified, true);
  const payload = jwt.verify(stepOne.body.resetToken, config.JWT_SECRET);
  assert.equal(payload.pwdAt, null);

  const { res, target, saved } = await submitReset(stepOne.body.resetToken, stored);
  assert.equal(res.statusCode, 200, res.body.message);
  assert.equal(saved, true);
  assert.equal(target.password, NEW_PASSWORD);
  assert.equal(target.mustChangePassword, false);
});

test('a stored 91-prefixed phone verifies for the same primary admin number', async () => {
  const stored = fakeUser({ phoneNumber: `91${PRIMARY_PHONE}`, lowerPhone: `91${PRIMARY_PHONE}` });
  const res = await verifyIdentity(stored, { phone: PRIMARY_PHONE, membershipId: 'alc-001' });

  assert.equal(res.statusCode, 200, res.body.message);
  assert.ok(lastStepOneQuery && lastStepOneQuery.$and);
  assert.deepEqual(lastStepOneQuery.$and[1].$or, [
    { phoneNumber: PRIMARY_PHONE },
    { phoneNumber: `91${PRIMARY_PHONE}` },
    { lowerPhone: PRIMARY_PHONE },
    { lowerPhone: `91${PRIMARY_PHONE}` },
  ]);
});

test('a regular member still goes to the admin-approval queue', async () => {
  const member = fakeUser({
    phoneNumber: PRIMARY_PHONE,
    lowerPhone: PRIMARY_PHONE,
    membershipId: 'ALC-2026-0002',
    role: config.ROLES.MEMBER,
  });
  let created = null;
  User.findOne = () => ({ select: () => Promise.resolve(projectUser(member, '_id fullName membershipId phoneNumber status role designation')) });
  PasswordResetRequest.findOne = () => ({ select: () => Promise.resolve(null) });
  PasswordResetRequest.create = async (doc) => {
    created = doc;
    return doc;
  };

  const res = makeRes();
  await auth.forgotPassword(
    { body: { phoneNumber: PRIMARY_PHONE, membershipId: 'ALC-2026-0002' } },
    res
  );

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.adminVerified, false);
  assert.equal(res.body.directReset, false);
  assert.equal(res.body.resetToken, undefined);
  assert.equal(created.status, 'PENDING');
  assert.equal(created.membershipId, 'ALC-2026-0002');
});

test('admin login admits ALC-001 even when the phone allowlist is stale', async () => {
  const stored = fakeUser({
    phoneNumber: PRIMARY_PHONE,
    lowerPhone: PRIMARY_PHONE,
    membershipId: 'ALC001',
    role: config.ROLES.ADMIN,
  });
  User.findOne = () => ({
    select(fields) {
      assert.match(String(fields), /\+password/);
      return Promise.resolve(stored);
    },
  });

  const res = makeRes();
  await auth.adminLogin({ body: { phone: `91${PRIMARY_PHONE}`, password: 'anything' } }, res);

  assert.equal(res.statusCode, 200, res.body.message);
  assert.ok(res.body.token);
  assert.equal(res.body.user.password, undefined);
});

test('member login accepts ALC001 without a hyphen', async () => {
  const stored = fakeUser({ phoneNumber: PRIMARY_PHONE, membershipId: 'ALC-001' });
  User.findOne = (query) => {
    assert.ok(query.membershipId instanceof RegExp);
    return { select: () => Promise.resolve(stored) };
  };

  const res = makeRes();
  await auth.login({ body: { identifier: 'ALC001', password: 'anything' } }, res);

  assert.equal(res.statusCode, 200, res.body.message);
  assert.ok(res.body.token);
});

test('deployment allowlists include the primary admin ID and phone', (t) => {
  const phones = (config.SUPER_ADMIN_PHONES || []).map(canonicalPhone);
  const ids = (config.ADMIN_MEMBER_IDS || []).map((id) => String(id).trim().toUpperCase());
  if (!phones.length) return t.skip('SUPER_ADMIN_PHONES is not configured in this environment');

  assert.ok(ids.includes('ALC-001'));
  assert.ok(phones.includes(canonicalPhone(PRIMARY_PHONE)));
});
