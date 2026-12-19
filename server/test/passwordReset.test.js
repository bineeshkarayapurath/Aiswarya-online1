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

const User = require('../src/models/User');
const config = require('../src/config/constants');
const roleService = require('../src/services/roleService');

// authController destructures this at require time and a real sync would hit
// the database; the reset itself is all we are exercising here.
const originalRoleSync = roleService.syncDesignationRole;
roleService.syncDesignationRole = async () => {};

const auth = require('../src/controllers/authController');

const originalFindOne = User.findOne;
const originalFindById = User.findById;

const PHONE = '9876543210';
const OLD_PWD_AT = new Date('2026-01-01T00:00:00.000Z');
const NEW_PASSWORD = 'Str0ng!Pass2026';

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

async function verifyIdentity(stored, { phone = PHONE, membershipId = 'ALC001' } = {}) {
  User.findOne = () => ({
    select(fields) {
      lastStepOneSelect = String(fields);
      return Promise.resolve(projectUser(stored, fields));
    },
  });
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
      target = fakeUser({ passwordUpdatedAt: stored.passwordUpdatedAt });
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
