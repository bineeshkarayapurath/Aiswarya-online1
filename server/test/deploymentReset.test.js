// Regression coverage for Render/Mongo diagnostics and clean re-registration.
// Run with: npm --prefix server test

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const db = require('../src/config/db');
const { buildReferenceCleanupPlan, summarizeUsers } = require('../scripts/resetMembersAndAdmins');
const { canonicalPhone, loadAdmins, ADMIN_IDS } = require('../scripts/seedInitialAdmins');
const User = require('../src/models/User');
const auth = require('../src/controllers/authController');

test('maskMongoUri hides Atlas credentials but keeps host and database', () => {
  const masked = db.maskMongoUri('mongodb+srv://alice:s3cr%40t@cluster0.abcde.mongodb.net/club?retryWrites=true');
  assert.ok(!masked.includes('s3cr'));
  assert.ok(masked.includes('cluster0.abcde.mongodb.net/club'));
  assert.ok(masked.includes('****'));
});

test('assertMongoUri fails fast on production localhost but allows dev localhost and Atlas', () => {
  const srv = 'mongodb+srv://user:pass@cluster0.abcde.mongodb.net/club?retryWrites=true&w=majority';
  assert.equal(db.assertMongoUri(srv, 'production'), null);
  assert.equal(db.assertMongoUri('mongodb://127.0.0.1:27017/club', 'development'), null);
  const prodLocal = db.assertMongoUri('mongodb://localhost:27017/club', 'production');
  assert.ok(prodLocal && prodLocal.includes('MONGO_URI points at localhost'));
  assert.ok(db.assertMongoUri('', 'production'));
  assert.ok(db.assertMongoUri('postgres://oops', 'production'));
});

test('explainMongoError gives Atlas Network Access and password-encoding hints', () => {
  const selection = db.explainMongoError(
    { name: 'MongoServerSelectionError', message: 'Could not connect to any servers in your MongoDB Atlas cluster' },
    'mongodb+srv://****@cluster0.abcde.mongodb.net/club'
  );
  assert.ok(selection.some((h) => h.includes('0.0.0.0/0')));
  assert.ok(selection.some((h) => h.includes('****') && !h.includes('pass')));

  const authFail = db.explainMongoError({ name: 'MongoServerError', code: 18, message: 'Authentication failed' }, 'mongodb+srv://****@x/club');
  assert.ok(authFail.some((h) => h.includes('URL-encode')));
});

test('reference cleanup plan pulls array votes and nulls single refs', () => {
  const plan = buildReferenceCleanupPlan(['507f1f77bcf86cd799439011', '507f1f77bcf86cd799439011']);
  const votes = plan.find((p) => p.collection === 'polls' && p.field === 'votes');
  assert.equal(votes.op, 'pull');
  assert.equal(votes.filter.votes.$in.length, 1);
  const vouchers = plan.find((p) => p.collection === 'transactionvouchers' && p.field === 'member');
  assert.equal(vouchers.op, 'unset');
  assert.deepEqual(vouchers.filter, { member: { $in: ['507f1f77bcf86cd799439011'] } });
  assert.deepEqual(buildReferenceCleanupPlan([]), []);
});

test('summarizeUsers reports statuses, admin IDs and distinct phones', () => {
  const summary = summarizeUsers([
    { status: 'PENDING_APPROVAL', phoneNumber: '9947640062', membershipId: 'ALC-001' },
    { status: 'APPROVED', phoneNumber: '919947640062', membershipId: 'ALC002' },
    { status: 'REJECTED', phoneNumber: '9999999999', membershipId: 'ALC-003' },
  ]);
  assert.equal(summary.total, 3);
  assert.equal(summary.byStatus.PENDING_APPROVAL, 1);
  assert.equal(summary.phones, 2);
  assert.equal(summary.adminIds.length, 3);
});

test('seed input validation requires 3 distinct admins with strong passwords', () => {
  const env = {};
  for (let i = 1; i <= 3; i += 1) {
    env[`ADMIN_${i}_PHONE`] = `98${String(i).repeat(8)}`;
    env[`ADMIN_${i}_NAME`] = `Admin ${i}`;
    env[`ADMIN_${i}_DOB`] = '1980-01-01';
    env[`ADMIN_${i}_PASSWORD`] = `Str0ng!Pass${i}`;
  }
  Object.assign(process.env, env);
  try {
    const admins = loadAdmins([]);
    assert.deepEqual(admins.map((a) => a.membershipId), ADMIN_IDS);
    assert.deepEqual(admins.map((a) => a.designation), ['President', 'Secretary', 'Executive Member']);
    assert.equal(canonicalPhone('+91 9888888888'), '9888888888');
    process.env.ADMIN_2_PHONE = process.env.ADMIN_1_PHONE;
    assert.throws(() => loadAdmins([]), /distinct/);
  } finally {
    for (const k of Object.keys(env)) delete process.env[k];
  }
});

test('register rejects an existing phone stored with a 91-prefix instead of 500 duplicate key', async () => {
  const originalFindOne = User.findOne;
  User.findOne = () =>
    Promise.resolve({ phoneNumber: '919876543210', status: 'APPROVED', membershipId: 'ALC-001' });
  let res;
  try {
    res = await new Promise((resolve) => {
      auth.register(
        { body: { identifier: '9876543210', password: 'Str0ng!Pass2026', fullName: 'Test', dob: '1990-01-01', address: 'Address' } },
        { status(code) { this.statusCode = code; return this; }, json(body) { resolve({ status: this.statusCode, body }); } }
      );
    });
  } finally {
    User.findOne = originalFindOne;
  }
  assert.equal(res.status, 400);
  assert.match(res.body.message, /already registered/);
});

test('register converts an E11000 duplicate-key race into a clean 409', async () => {
  const originalFindOne = User.findOne;
  const originalSave = User.prototype.save;
  User.findOne = () => Promise.resolve(null);
  User.prototype.save = async function save() {
    const err = new Error('E11000 duplicate key error');
    err.code = 11000;
    throw err;
  };
  let res;
  try {
    res = await new Promise((resolve) => {
      auth.register(
        { body: { identifier: '9876543210', password: 'Str0ng!Pass2026', fullName: 'Test', dob: '1990-01-01', address: 'Address' } },
        { status(code) { this.statusCode = code; return this; }, json(body) { resolve({ status: this.statusCode, body }); } }
      );
    });
  } finally {
    User.findOne = originalFindOne;
    User.prototype.save = originalSave;
  }
  assert.equal(res.status, 409);
  assert.match(res.body.message, /already registered/);
});
