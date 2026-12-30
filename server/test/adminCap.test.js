// Strict 3-admin composition & hard cap: President, Secretary, one Executive
// Member (no Treasurer admin, no fourth admin). Run with: npm --prefix server test

// Set the 3 test officer phones BEFORE any require of config/controllers so the
// Authority Zone allowlist matches the seeded admins in this child process.
process.env.SUPER_ADMIN_PHONES = '9847000001,9847000002,9847000003';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');

const config = require('../src/config/constants');
const User = require('../src/models/User');
const roleService = require('../src/services/roleService');
const adminController = require('../src/controllers/adminController');
const authController = require('../src/controllers/authController');
const { loadAdmins, validateAdminComposition, DEFAULT_DESIGNATIONS } = require('../scripts/seedInitialAdmins');

const PHONES = ['9847000001', '9847000002', '9847000003', '9847000004'];
const PASSWORDS = ['Str0ng!Admin1', 'Str0ng!Admin2', 'Str0ng!Admin3', 'Str0ng!User4'];
const SLOTS = [
  { membershipId: 'ALC-001', designation: 'President' },
  { membershipId: 'ALC-002', designation: 'Secretary' },
  { membershipId: 'ALC-003', designation: 'Executive Member' },
];

function makeAdminSpec(i, overrides = {}) {
  return {
    phone: PHONES[i],
    fullName: `Admin ${i + 1}`,
    dob: `198${i}-05-10`,
    password: PASSWORDS[i],
    designation: SLOTS[i] ? SLOTS[i].designation : 'Executive Member',
    role: 'ADMIN',
    ...overrides,
  };
}

function makeUser(i, overrides = {}) {
  const slot = SLOTS[i];
  let saved = false;
  const user = {
    _id: `id-${i + 1}`,
    fullName: `User ${i + 1}`,
    phoneNumber: PHONES[i],
    lowerPhone: PHONES[i],
    membershipId: slot ? slot.membershipId : `ALC-00${i + 1}`,
    designation: slot ? slot.designation : '',
    status: config.STATUS.APPROVED,
    role: config.ROLES.ADMIN,
    roleSource: 'designation',
    dob: new Date('1980-05-10'),
    address: 'Kuppakolly',
    designationUpdatedAt: null,
    get saved() { return saved; },
    toObject() { return { ...this }; },
    async save() { saved = true; },
    hasPassword: () => true,
    verifyPassword: async (pw) => pw === PASSWORDS[i],
  };
  return Object.assign(user, overrides);
}

function makeThreeAdmins() {
  return SLOTS.map((_, i) => makeUser(i));
}

function withStubbedFind(docs, fn) {
  const original = User.find;
  User.find = async (filter = {}) => {
    const exclude = filter && filter._id && filter._id.$ne;
    return docs.filter((u) => !exclude || String(u._id) !== String(exclude));
  };
  return Promise.resolve()
    .then(fn)
    .finally(() => { User.find = original; });
}

function writeSpecFile(specs) {
  const file = path.join(os.tmpdir(), `admin-cap-${process.pid}-${Date.now()}.json`);
  fs.writeFileSync(file, JSON.stringify(specs));
  return file;
}

async function post(controller, body, user) {
  const app = express();
  app.use(express.json());
  app.post('/test', (req, res, next) => {
    req.user = user;
    next();
  }, controller);
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  try {
    const { port } = server.address();
    const res = await fetch(`http://127.0.0.1:${port}/test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('config enforces MAX_ADMINS=3, exact 3 slots and Executive Member designation', () => {
  assert.equal(config.MAX_ADMINS, 3);
  assert.deepEqual(config.ADMIN_MEMBER_IDS, ['ALC-001', 'ALC-002', 'ALC-003']);
  assert.deepEqual(config.ADMIN_DESIGNATIONS, ['President', 'Secretary']);
  assert.equal(config.ADMIN_EXECUTIVE_DESIGNATION, 'Executive Member');
  assert.equal(config.SUPER_ADMIN_PHONES.length, 3);
  assert.ok(config.DESIGNATION_ROLES.includes('Executive Member'));
  assert.deepEqual(DEFAULT_DESIGNATIONS, ['President', 'Secretary', 'Executive Member']);
  assert.equal(roleService.EXEC_ADMIN_SLOT_ID, 'ALC003');
});

test('3-admin seed succeeds; >3 admins, duplicate Executive Member or Treasurer admin fail loudly', () => {
  const good = loadAdmins(['--file', writeSpecFile([0, 1, 2].map((i) => makeAdminSpec(i)))]);
  assert.equal(good.length, 3);
  assert.deepEqual(good.map((a) => a.designation), ['President', 'Secretary', 'Executive Member']);
  assert.deepEqual(good.map((a) => a.membershipId), ['ALC-001', 'ALC-002', 'ALC-003']);

  const four = [0, 1, 2, 3].map((i) => makeAdminSpec(i));
  assert.throws(() => loadAdmins(['--file', writeSpecFile(four)]), /ADMIN_CAP_REACHED: at most 3 admins/);

  const twoExec = [0, 1, 2].map((i) => makeAdminSpec(i));
  twoExec[1] = makeAdminSpec(1, { designation: 'Executive Member' });
  assert.throws(() => loadAdmins(['--file', writeSpecFile(twoExec)]), /ADMIN_CAP_REACHED/);

  const treasurer = [0, 1, 2].map((i) => makeAdminSpec(i));
  treasurer[2] = makeAdminSpec(2, { designation: 'Treasurer' });
  assert.throws(() => loadAdmins(['--file', writeSpecFile(treasurer)]), /Treasurer is NOT an admin role/);

  assert.equal(validateAdminComposition(good), true);
  assert.throws(() => validateAdminComposition([...good, makeUser(3)]), /ADMIN_CAP_REACHED/);
});

test('designationGrantsAdmin only allows the 3 official slots; Treasurer and 4th user are never admin', () => {
  const [p, s, e] = makeThreeAdmins();
  const fourth = makeUser(3, { role: config.ROLES.MEMBER, roleSource: 'manual', designation: 'President' });
  const execFourth = makeUser(3, { role: config.ROLES.MEMBER, roleSource: 'manual', designation: 'Executive Member' });
  const treasurerSlot3 = makeUser(2, { designation: 'Treasurer', role: config.ROLES.MEMBER });

  for (const u of [p, s, e]) {
    assert.equal(roleService.designationGrantsAdmin(u), true);
    assert.equal(roleService.effectiveRole(u), config.ROLES.ADMIN);
  }
  assert.equal(roleService.designationGrantsAdmin(fourth), false);
  assert.equal(roleService.effectiveRole(fourth), config.ROLES.MEMBER);
  assert.equal(roleService.designationGrantsAdmin(execFourth), false);
  assert.equal(roleService.designationGrantsAdmin(treasurerSlot3), false);
  assert.equal(roleService.effectiveRole(treasurerSlot3), config.ROLES.MEMBER);
  assert.equal(roleService.designationGrantsAdmin({ ...p, status: 'PENDING_APPROVAL' }), false);
});

test('assertAdminCap blocks a 4th admin and a second Executive Member admin without mutation', async () => {
  const admins = makeThreeAdmins();
  const candidate = makeUser(3, { role: config.ROLES.MEMBER, designation: 'President' });

  await withStubbedFind(admins, async () => {
    await assert.rejects(
      () => roleService.assertAdminCap(candidate, { wouldBeAdmin: true }),
      (err) => err.code === 'ADMIN_CAP_REACHED' && err.reason === 'MAX_ADMINS' && err.status === 409
    );
    assert.equal(candidate.role, config.ROLES.MEMBER);
  });

  const execCandidate = makeUser(3, { role: config.ROLES.MEMBER, designation: 'Executive Member' });
  await withStubbedFind(admins, async () => {
    await assert.rejects(
      () => roleService.assertAdminCap(execCandidate, { wouldBeAdmin: true }),
      (err) => err.code === 'ADMIN_CAP_REACHED'
    );
  });

  // With only 2 admins, the 3rd (Executive Member) slot is allowed.
  await withStubbedFind(admins.slice(0, 2), async () => {
    await roleService.assertAdminCap(makeUser(2, { designation: 'Executive Member' }), { wouldBeAdmin: true });
  });
});

test('resyncDesignationRoles demotes any excess ADMIN/SUPER_ADMIN so at most 3 survive', async () => {
  const admins = makeThreeAdmins();
  const fourth = makeUser(3, {
    role: config.ROLES.SUPER_ADMIN,
    roleSource: 'manual',
    designation: 'President',
  });
  const all = [...admins, fourth];
  await withStubbedFind(all, async () => {
    await roleService.resyncDesignationRoles();
  });
  assert.equal(all.filter((u) => u.role === config.ROLES.ADMIN || u.role === config.ROLES.SUPER_ADMIN).length, 3);
  assert.equal(fourth.role, config.ROLES.MEMBER);
  for (const u of admins) assert.equal(u.role, config.ROLES.ADMIN);
});

test('POST /api/admin/set-role rejects manual ADMIN promotion with 409 ADMIN_CAP_REACHED', async () => {
  const admins = makeThreeAdmins();
  const target = makeUser(3, { role: config.ROLES.MEMBER, roleSource: 'manual' });
  const originalFindOne = User.findOne;
  User.findOne = async () => target;
  try {
    await withStubbedFind(admins, async () => {
      const res = await post(adminController.setRole, { membershipId: 'ALC-004', role: 'ADMIN' }, admins[0]);
      assert.equal(res.status, 409);
      assert.equal(res.body.code, 'ADMIN_CAP_REACHED');
      assert.equal(target.role, config.ROLES.MEMBER);
      assert.equal(target.saved, false);
    });
  } finally {
    User.findOne = originalFindOne;
  }
});

test('POST /api/admin/committee/designation blocks 4th admin and second Executive Member', async () => {
  const admins = makeThreeAdmins();
  const fourth = makeUser(3, { role: config.ROLES.MEMBER, roleSource: 'manual', designation: '' });
  const originalFindOne = User.findOne;
  const originalFindById = User.findById;
  User.findOne = async () => fourth;
  User.findById = async () => fourth;
  const originalResync = roleService.resyncDesignationRoles;
  roleService.resyncDesignationRoles = async () => {};
  try {
    await withStubbedFind(admins, async () => {
      const res = await post(
        adminController.setDesignation,
        { membershipId: 'ALC-004', designation: 'Executive Member' },
        admins[0]
      );
      assert.equal(res.status, 409);
      assert.equal(res.body.code, 'ADMIN_CAP_REACHED');
      assert.equal(fourth.designation, '');
      assert.equal(fourth.saved, false);
    });

    // Giving ALC-003 (the single exec slot) Treasurer demotes it without error.
    const execAdmin = admins[2];
    User.findOne = async () => execAdmin;
    User.findById = async () => execAdmin;
    await withStubbedFind(admins, async () => {
      const ok = await post(
        adminController.setDesignation,
        { membershipId: 'ALC-003', designation: 'Treasurer' },
        admins[0]
      );
      assert.equal(ok.status, 200, JSON.stringify(ok.body));
      assert.equal(execAdmin.designation, 'Treasurer');
      assert.equal(roleService.designationGrantsAdmin(execAdmin), false);
    });
  } finally {
    User.findOne = originalFindOne;
    User.findById = originalFindById;
    roleService.resyncDesignationRoles = originalResync;
  }
});

test('POST /api/auth/admin/login succeeds for all 3 seeded admins', async () => {
  const admins = makeThreeAdmins();
  const originalFindOne = User.findOne;
  User.findOne = (filter) => {
    const wanted = [
      ...(filter && filter.phoneNumber ? [filter.phoneNumber] : []),
      ...(filter && filter.lowerPhone ? [filter.lowerPhone] : []),
      ...((filter && filter.$or) || []).flatMap((part) => part.phoneNumber?.$in || part.lowerPhone?.$in || []),
    ];
    const found = admins.find((u) => wanted.includes(u.phoneNumber)) || null;
    // findUserByPhone may chain .select('+password') before awaiting.
    return { select: async () => found, then: (resolve) => resolve(found) };
  };
  try {
    for (let i = 0; i < 3; i += 1) {
      const res = await post(
        authController.adminLogin,
        { phone: PHONES[i], password: PASSWORDS[i] },
        admins[i]
      );
      assert.equal(res.status, 200, `admin ${i + 1} login: ${JSON.stringify(res.body)}`);
      assert.ok(res.body.token);
      assert.equal(res.body.user.membershipId, SLOTS[i].membershipId);
      assert.equal(res.body.user.designation, SLOTS[i].designation);
      assert.equal(res.body.user.role, config.ROLES.ADMIN);
    }
  } finally {
    User.findOne = originalFindOne;
  }
});
