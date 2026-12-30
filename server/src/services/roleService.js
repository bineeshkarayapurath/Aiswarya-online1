const config = require('../config/constants');
const User = require('../models/User');

// Top-level ADMIN authority is deliberately narrow and capped at exactly 3
// accounts (config.MAX_ADMINS):
//   1. ALC-001 — designation "President",  role ADMIN
//   2. ALC-002 — designation "Secretary",  role ADMIN
//   3. ALC-003 — designation "Executive Member", role ADMIN (the single
//      admin-eligible Executive Member slot)
//
// Treasurer is NOT an admin role (it owns accounts/vouchers only). Every other
// officer — Vice President, Joint Secretary, Librarian, other Executive
// Committee Members, general members — keeps the module access their
// designation grants but is NEVER assigned the ADMIN role or badge. There is no
// manual promotion path; the old set-role endpoint now rejects ADMIN grants.
// Older data and deployments use both ALC-001 and ALC001, so membership IDs are
// compared in compact form.
const membershipKey = (value) =>
  String(value || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');

const MAX_ADMINS = config.MAX_ADMINS;
const EXEC_ADMIN_DESIGNATION = config.ADMIN_EXECUTIVE_DESIGNATION;
const ADMIN_MEMBER_IDS = new Set((config.ADMIN_MEMBER_IDS || []).map(membershipKey).filter(Boolean));
const EXEC_ADMIN_SLOT_ID = membershipKey(config.ADMIN_MEMBER_IDS[2] || 'ALC-003');

// Query variants for resync: both the configured spelling and its compact form.
const ADMIN_MEMBER_ID_VARIANTS = Array.from(
  new Set(
    (config.ADMIN_MEMBER_IDS || []).flatMap((id) => {
      const raw = String(id).trim().toUpperCase();
      return [raw, raw.replace(/[^A-Z0-9]/g, '')];
    })
  )
).filter(Boolean);

class AdminCapError extends Error {
  constructor(message, reason = 'MAX_ADMINS', status = 409) {
    super(message);
    this.name = 'AdminCapError';
    this.code = 'ADMIN_CAP_REACHED';
    this.reason = reason;
    this.status = status;
  }
}

function staticDesignationGrantsAdmin(designation) {
  return Boolean(designation) && config.ADMIN_DESIGNATIONS.includes(designation);
}

// True when the account's membership ID is one of the 3 admin slots. Requires
// an APPROVED account: a pending applicant that happens to hold a listed ID is
// not an admin yet.
function memberIdGrantsAdmin(user) {
  if (!user || user.status !== config.STATUS.APPROVED) return false;
  const id = membershipKey(user.membershipId);
  return Boolean(id) && ADMIN_MEMBER_IDS.has(id);
}

// The single source of truth for "does this account qualify for admin authority
// under the 3-slot rule?" Pure and synchronous, so both the persistence helpers
// and the route middleware can use it without a query.
//
// Only ALC-001 (President), ALC-002 (Secretary) and ALC-003 (Executive Member)
// qualify. A 4th member with a President/Secretary/Executive Member designation
// does NOT qualify, and giving the Treasurer designation to ALC-003 revokes its
// admin eligibility.
function designationGrantsAdmin(user) {
  if (!user || user.status !== config.STATUS.APPROVED) return false;
  const id = membershipKey(user.membershipId);
  if (!id || !ADMIN_MEMBER_IDS.has(id)) return false;
  const designation = String(user.designation || '').trim();
  if (id === EXEC_ADMIN_SLOT_ID) return designation === EXEC_ADMIN_DESIGNATION;
  return staticDesignationGrantsAdmin(designation);
}

// Load all accounts that currently hold (or qualify for) admin authority,
// optionally excluding the account being edited. Stored ADMIN / SUPER_ADMIN
// roles count toward the hard cap even if stale, so a legacy grant can never
// become a fourth admin.
async function findAdminAccounts(excludeId) {
  const filter = {
    ...(excludeId ? { _id: { $ne: excludeId } } : {}),
    $or: [
      { role: { $in: [config.ROLES.ADMIN, config.ROLES.SUPER_ADMIN] } },
      { membershipId: { $in: ADMIN_MEMBER_ID_VARIANTS } },
      { designation: { $in: [...config.ADMIN_DESIGNATIONS, EXEC_ADMIN_DESIGNATION] } },
    ],
  };
  const candidates = await User.find(filter);
  return candidates.filter(
    (u) =>
      u.role === config.ROLES.ADMIN ||
      u.role === config.ROLES.SUPER_ADMIN ||
      designationGrantsAdmin(u)
  );
}

// Hard cap guard for every role/designation mutation. Rejects with
// ADMIN_CAP_REACHED (409) before any document is changed:
//   - a 4th ADMIN / SUPER_ADMIN account, or
//   - a second Executive Member admin slot.
// `wouldBeAdmin` is the intended post-change eligibility, so demotions are
// always allowed.
async function assertAdminCap(candidate, options = {}) {
  const wouldBeAdmin =
    options.wouldBeAdmin === undefined ? designationGrantsAdmin(candidate) : Boolean(options.wouldBeAdmin);
  if (!wouldBeAdmin) return;

  const others = await findAdminAccounts(options.excludeId || (candidate && candidate._id));
  if (others.length >= MAX_ADMINS) {
    throw new AdminCapError(
      `ADMIN_CAP_REACHED: at most ${MAX_ADMINS} ADMIN/SUPER_ADMIN accounts are allowed ` +
        '(President, Secretary, one Executive Member). Revoke an existing admin before promoting another.'
    );
  }

  const candidateIsExec =
    String((candidate && candidate.designation) || '').trim() === EXEC_ADMIN_DESIGNATION ||
    membershipKey(candidate && candidate.membershipId) === EXEC_ADMIN_SLOT_ID;
  if (
    candidateIsExec &&
    others.some(
      (u) =>
        String(u.designation || '').trim() === EXEC_ADMIN_DESIGNATION ||
        membershipKey(u.membershipId) === EXEC_ADMIN_SLOT_ID
    )
  ) {
    throw new AdminCapError(
      `ADMIN_CAP_REACHED: only one "${EXEC_ADMIN_DESIGNATION}" may hold the ADMIN role.`,
      'EXECUTIVE_MEMBER_SLOT'
    );
  }
}

// Mutates `user.role` to match the rule above. Returns true when it changed, so
// the caller knows whether a save is required. Pure (no DB access).
function applyDesignationRole(user) {
  const eligible = designationGrantsAdmin(user);

  if (eligible) {
    if (user.role === config.ROLES.MEMBER) {
      user.role = config.ROLES.ADMIN;
      // 'designation' is the provenance marker for any auto-derived ADMIN
      // (designation- or membership-ID-based). It is what makes the grant
      // revocable: losing the designation/ID demotes the account back to MEMBER.
      user.roleSource = 'designation';
      return true;
    }
    return false;
  }

  // No longer qualifies. Revoke only auto-derived ADMINs; a hand-promoted
  // account (roleSource 'manual') and any SUPER_ADMIN are left alone here —
  // resyncDesignationRoles enforces the hard cap on those separately.
  if (user.role === config.ROLES.ADMIN && user.roleSource === 'designation') {
    user.role = config.ROLES.MEMBER;
    user.roleSource = 'manual';
    return true;
  }
  return false;
}

// Keep a single `user.role` in step with the rule. Persists only on an actual
// transition, so calling this from a read path (getMe / myProfile) does not write
// on every request. Never promotes beyond the 3-admin cap.
async function syncDesignationRole(user) {
  if (!user) return user;
  if (!designationGrantsAdmin(user) || user.role !== config.ROLES.MEMBER) {
    if (applyDesignationRole(user)) await user.save();
    return user;
  }
  try {
    await assertAdminCap(user);
  } catch (err) {
    if (err instanceof AdminCapError) return user;
    throw err;
  }
  if (applyDesignationRole(user)) await user.save();
  return user;
}

// Re-sync every account that could plausibly hold or lose admin authority and
// enforce the hard cap of 3. Called after a designation or membership-ID
// change, and once at startup, so the stored `role` is an exact match for the
// rule and no fourth ADMIN / SUPER_ADMIN can survive a stale write.
async function resyncDesignationRoles() {
  const users = await User.find({});
  const eligible = users.filter((u) => designationGrantsAdmin(u));
  // Priority: official ALC-001/002/003 slots in order, then existing stored
  // ADMIN / SUPER_ADMIN accounts (creation order), then anything else. Existing
  // authorities win ties so a restart never demotes a seeded primary admin.
  const priority = (u) => {
    const idx = (config.ADMIN_MEMBER_IDS || []).findIndex(
      (id) => membershipKey(id) === membershipKey(u.membershipId)
    );
    if (idx !== -1) return idx;
    if (u.role === config.ROLES.SUPER_ADMIN || u.role === config.ROLES.ADMIN) return 3;
    return 4;
  };
  const keepIds = new Set(
    eligible
      .sort((a, b) => priority(a) - priority(b))
      .slice(0, MAX_ADMINS)
      .map((u) => String(u._id))
  );

  for (const user of users) {
    const kept = keepIds.has(String(user._id));
    if (kept) {
      if (applyDesignationRole(user)) await user.save();
      continue;
    }
    if (
      user.role === config.ROLES.ADMIN ||
      user.role === config.ROLES.SUPER_ADMIN
    ) {
      // Over the cap (or no longer eligible): demote even a manual/SUPER_ADMIN
      // grant so a fourth admin can never persist.
      console.warn(
        `[roles] ADMIN_CAP_REACHED: demoting excess admin ${user.membershipId || user.phoneNumber || user._id}`
      );
      user.role = config.ROLES.MEMBER;
      user.roleSource = 'manual';
      await user.save();
    } else if (applyDesignationRole(user)) {
      await user.save();
    }
  }
}

// The role an account should present, derived purely from the current rule.
// Never steps up SUPER_ADMIN, and reports ADMIN only for a genuine admin, so a
// stale stored role can never put an ADMIN badge on a non-admin.
function effectiveRole(user) {
  if (!user) return config.ROLES.MEMBER;
  if (user.role === config.ROLES.SUPER_ADMIN) return config.ROLES.SUPER_ADMIN;
  return designationGrantsAdmin(user) ? config.ROLES.ADMIN : config.ROLES.MEMBER;
}

function canonicalPhone(v) {
  let digits = String(v || '').replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) digits = digits.slice(2);
  else if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);
  return digits;
}

const SUPER_ADMIN_PHONES = new Set((config.SUPER_ADMIN_PHONES || []).map(canonicalPhone).filter(Boolean));

// Broad "core admin" authority helper. It is NOT used to grant password-reset
// bypasses: the forgot-password flow only allows ALC-001 directly, verified in
// authController. This helper remains for general authority checks.
function isCoreAdmin(user) {
  if (!user) return false;
  if (user.role === config.ROLES.SUPER_ADMIN) return true;
  const id = membershipKey(user.membershipId);
  if (designationGrantsAdmin(user)) return true;
  const phone = canonicalPhone(user.phoneNumber);
  return Boolean(phone) && SUPER_ADMIN_PHONES.has(phone);
}

module.exports = {
  MAX_ADMINS,
  EXEC_ADMIN_DESIGNATION,
  EXEC_ADMIN_SLOT_ID,
  ADMIN_MEMBER_IDS,
  AdminCapError,
  membershipKey,
  assertAdminCap,
  findAdminAccounts,
  designationGrantsAdmin,
  staticDesignationGrantsAdmin,
  memberIdGrantsAdmin,
  isCoreAdmin,
  effectiveRole,
  syncDesignationRole,
  resyncDesignationRoles,
};
