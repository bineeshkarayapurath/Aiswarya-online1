/* eslint-disable no-console */
// Full member/admin reset for a clean re-registration (dry-run by default).
//
// There is NO separate "requests" collection in this app: membership
// applications are User documents with status PENDING_APPROVAL / APPROVED /
// REJECTED (GET /api/admin/requests queries users by status). If a legacy
// `requests` collection exists in the database, this script clears it too.
//
// Removes:
//   - users                 (all members, applications and ALC-001/002/003 admins)
//   - requests              (legacy collection, only if it exists)
//   - passwordresetrequests, eventregistrations, bookrequests,
//     accountdeletionlogs   (user-scoped records; all reference deleted users)
//   - stale ObjectId references to deleted users in shared business collections
//     (set to null / pulled from votes; financial ledger rows themselves stay)
//   - membership sequence counters (membership/member -> 0, ALC-* -> deleted)
//
// Unique indexes on users (phoneNumber, lowerPhone, membershipId) are kept and
// verified, so the same phone numbers can be registered fresh without any
// E11000 "already exists / repeat" error.
//
// Usage (run from repo root or server/):
//   node server/scripts/resetMembersAndAdmins.js            -> DRY RUN (no changes)
//   node server/scripts/resetMembersAndAdmins.js --apply    -> DELETE everything above
//   MONGO_URI="mongodb+srv://..." node server/scripts/resetMembersAndAdmins.js --apply
//   node server/scripts/resetMembersAndAdmins.js --help

const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const mongoose = require('mongoose');
const config = require('../src/config/constants');
const { maskMongoUri, assertMongoUri } = require('../src/config/db');
const User = require('../src/models/User');
const PasswordResetRequest = require('../src/models/PasswordResetRequest');
const EventRegistration = require('../src/models/EventRegistration');
const BookRequest = require('../src/models/BookRequest');
const AccountDeletionLog = require('../src/models/AccountDeletionLog');

const USER_SCOPED_MODELS = [
  PasswordResetRequest,
  EventRegistration,
  BookRequest,
  AccountDeletionLog,
];

// Shared collections that hold optional references to User documents. Nulling
// the reference (rather than deleting the business row) keeps accounts,
// vouchers, minutes, gallery albums and polls intact.
const SHARED_REF_FIELDS = {
  transactionvouchers: ['member', 'createdBy'],
  accounttransfers: ['createdBy'],
  accountsettings: ['updatedBy'],
  programminutes: ['submittedBy', 'approvedBy'],
  galleries: ['createdBy'],
  upcomingevents: ['createdBy'],
  communityservices: ['createdBy'],
  eventprograms: ['createdBy'],
  polls: ['createdBy', 'votes'],
};

// Build an executable plan for stale-reference cleanup from the set of user ids
// about to be deleted. Pure, so it can be unit-tested without a live database.
function buildReferenceCleanupPlan(userIds) {
  // Preserve ObjectId instances (not stringified) so raw collection queries
  // match ObjectId-valued ref fields. Deduplicate by string representation.
  const byKey = new Map();
  for (const id of userIds || []) {
    if (id == null) continue;
    const key = String(id);
    if (!byKey.has(key)) byKey.set(key, id);
  }
  const ids = Array.from(byKey.values());
  if (!ids.length) return [];
  const plan = [];
  for (const [collection, fields] of Object.entries(SHARED_REF_FIELDS)) {
    for (const field of fields) {
      plan.push(
        field === 'votes'
          ? { collection, field, op: 'pull', filter: { votes: { $in: ids } } }
          : { collection, field, op: 'unset', filter: { [field]: { $in: ids } } }
      );
    }
  }
  return plan;
}

function canonicalPhone(v) {
  let digits = String(v || '').replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) digits = digits.slice(2);
  else if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);
  return digits;
}

function summarizeUsers(docs) {
  const byStatus = {};
  const adminIds = [];
  const phones = new Set();
  const membershipIds = new Set();
  for (const u of docs) {
    byStatus[u.status || '(none)'] = (byStatus[u.status || '(none)'] || 0) + 1;
    if (u.membershipId) {
      membershipIds.add(compactMembershipId(u.membershipId));
    }
    if (u.phoneNumber) phones.add(canonicalPhone(u.phoneNumber));
    if (/^ALC-?00[123]$/i.test(String(u.membershipId || '').trim().toUpperCase())) {
      adminIds.push(`${u.membershipId} (${u.phoneNumber || 'no phone'})`);
    }
  }
  return { total: docs.length, byStatus, adminIds, phones: phones.size, membershipIds: membershipIds.size };
}

function compactMembershipId(value) {
  return String(value || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

async function run() {
  const apply = process.argv.includes('--apply');
  if (process.argv.includes('--help')) {
    console.log(
      'Usage: node server/scripts/resetMembersAndAdmins.js [--apply]\n' +
        'Default is DRY RUN. Set MONGO_URI to the Atlas SRV URI for the target database.'
    );
    return;
  }
  const uriProblem = assertMongoUri(config.MONGO_URI, config.NODE_ENV);
  if (uriProblem) throw new Error(uriProblem);

  const serverSelectionTimeoutMS = parseInt(
    process.env.MONGO_SERVER_SELECTION_TIMEOUT_MS || '15000',
    10
  );
  await mongoose.connect(config.MONGO_URI, { serverSelectionTimeoutMS });
  const db = mongoose.connection.db;

  try {
    const maskedUri = maskMongoUri(config.MONGO_URI);
    console.log(`\nTarget database: ${db.databaseName} @ ${maskedUri}`);
    console.log(`Mode: ${apply ? 'APPLY (will DELETE all member/admin data)' : 'DRY RUN (no changes)'}\n`);

    const users = await User.find({}, { _id: 1, status: 1, phoneNumber: 1, membershipId: 1 }).lean();
    const summary = summarizeUsers(users);
    console.log('users:', summary.total, JSON.stringify(summary.byStatus));
    console.log('  distinct phone numbers:', summary.phones);
    console.log('  distinct membership IDs:', summary.membershipIds);
    console.log('  admin records (ALC-001/002/003):', summary.adminIds.join(', ') || '(none)');
    console.log(
      '  stored ADMIN/SUPER_ADMIN roles:',
      (await User.countDocuments({ role: { $in: [config.ROLES.ADMIN, config.ROLES.SUPER_ADMIN] } }))
    );

    const scopedCounts = {};
    for (const model of USER_SCOPED_MODELS) {
      scopedCounts[model.collection.name] = await model.countDocuments({});
    }
    const collections = (await db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name);
    const hasLegacyRequests = collections.includes('requests');
    const legacyRequestsCount = hasLegacyRequests ? await db.collection('requests').countDocuments({}) : 0;

    console.log('\nUser-scoped collections:');
    for (const [name, count] of Object.entries(scopedCounts)) console.log(`  ${name}: ${count}`);
    console.log(`  requests (legacy): ${hasLegacyRequests ? legacyRequestsCount : '(not present)'}`);

    const counters = await db.collection('counters').find({}).toArray();
    console.log(
      '  counters:',
      counters.map((c) => `${c.key}=${c.seq}`).join(', ') || '(none)'
    );

    const plan = buildReferenceCleanupPlan(users.map((u) => u._id));
    const staleRefs = [];
    for (const step of plan) {
      if (!(await db.listCollections({ name: step.collection }, { nameOnly: true }).hasNext())) continue;
      const count = await db.collection(step.collection).countDocuments(step.filter);
      if (count) staleRefs.push(`${step.collection}.${step.field}: ${count}`);
    }
    console.log('\nStale user references in shared collections:');
    console.log(' ', staleRefs.length ? staleRefs.join('\n  ') : '(none)');

    const indexes = await User.collection.indexes();
    console.log(
      '\nusers unique indexes:',
      indexes.filter((i) => i.unique).map((i) => Object.keys(i.key).join('+')).join(', ') || '(none)'
    );

    if (!apply) {
      console.log('\nDRY RUN complete. Re-run with --apply to delete the records above.\n');
      return;
    }

    console.log('\nApplying cleanup...');
    const delUsers = await User.deleteMany({});
    let delLegacyRequests = 0;
    if (hasLegacyRequests) {
      delLegacyRequests = (await db.collection('requests').deleteMany({})).deletedCount;
    }
    const deletedScoped = {};
    for (const model of USER_SCOPED_MODELS) {
      deletedScoped[model.collection.name] = (await model.deleteMany({})).deletedCount;
    }

    let cleanedRefs = 0;
    for (const step of plan) {
      if (!(await db.listCollections({ name: step.collection }, { nameOnly: true }).hasNext())) continue;
      const update = step.op === 'pull' ? { $pull: { [step.field]: { $in: users.map((u) => u._id) } } } : { $set: { [step.field]: null } };
      cleanedRefs += (await db.collection(step.collection).updateMany(step.filter, update)).modifiedCount;
    }

    const resetMembershipCounters = await db
      .collection('counters')
      .updateMany({ key: { $in: ['membership', 'member'] } }, { $set: { seq: 0 } });
    const delAdminCounters = await db.collection('counters').deleteMany({ key: /^ALC/i });

    // Guarantee the unique indexes still exist before anyone re-registers.
    await User.createIndexes();
    const remainingUsers = await User.countDocuments({});
    const remainingLegacy = hasLegacyRequests ? await db.collection('requests').countDocuments({}) : 0;

    console.log(`  users deleted:                   ${delUsers.deletedCount}`);
    console.log(`  legacy requests deleted:         ${delLegacyRequests}`);
    for (const [name, count] of Object.entries(deletedScoped)) {
      console.log(`  ${name.padEnd(30)} ${count}`);
    }
    console.log(`  stale refs cleaned:              ${cleanedRefs}`);
    console.log(`  membership counters zeroed:      ${resetMembershipCounters.modifiedCount}`);
    console.log(`  ALC-* counters deleted:          ${delAdminCounters.deletedCount}`);
    console.log(`  remaining users / legacy reqs:   ${remainingUsers} / ${remainingLegacy}`);

    if (remainingUsers || remainingLegacy) {
      throw new Error('Cleanup incomplete: user or legacy request documents still remain');
    }
    if (
      await User.countDocuments({ role: { $in: [config.ROLES.ADMIN, config.ROLES.SUPER_ADMIN] } })
    ) {
      throw new Error('Cleanup incomplete: an ADMIN/SUPER_ADMIN account still remains');
    }
    console.log(
      '\nClean slate ready. Next: seed the first 3 admins with ' +
        '`node server/scripts/seedInitialAdmins.js --apply`, or register them via POST /api/auth/register.\n'
    );
  } finally {
    await mongoose.disconnect();
  }
}

if (require.main === module) {
  run().catch((err) => {
    console.error('[reset] Failed:', err.message);
    process.exit(1);
  });
}

module.exports = { buildReferenceCleanupPlan, summarizeUsers, canonicalPhone, compactMembershipId, USER_SCOPED_MODELS, SHARED_REF_FIELDS };
