// Mirrors the module-access mapping enforced server-side (server constants
// MODULE_PERMISSIONS) so the Authority Dashboard can hide tiles the logged-in
// administrator's designation cannot open.
export const DESIGNATIONS = {
  PRESIDENT: 'President',
  VICE_PRESIDENT: 'Vice President',
  SECRETARY: 'Secretary',
  JOINT_SECRETARY: 'Joint Secretary',
  TREASURER: 'Treasurer',
  LIBRARIAN: 'Librarian',
  EXECUTIVE_MEMBER: 'Executive Committee Member',
  // The single admin-eligible Executive Member slot (ALC-003). Only that one
  // account may hold ADMIN with this designation; Treasurer is not an admin.
  ADMIN_EXECUTIVE_MEMBER: 'Executive Member',
};

export const DESIGNATION_ROLES = Object.values(DESIGNATIONS);

// Executive officers granted administrative capacity: overview, approval
// workflows and sub-committee / program management.
const EXEC_GROUP = [
  DESIGNATIONS.PRESIDENT,
  DESIGNATIONS.VICE_PRESIDENT,
  DESIGNATIONS.SECRETARY,
  DESIGNATIONS.JOINT_SECRETARY,
  DESIGNATIONS.EXECUTIVE_MEMBER,
  DESIGNATIONS.ADMIN_EXECUTIVE_MEMBER,
];

// Designations admitted to the Authority Zone. EXEC_GROUP plus the Librarian:
// the Librarian owns the Catalog and the Book Issue / Return register and must
// be able to open the dashboard, but it is deliberately NOT part of EXEC_GROUP,
// so it still only sees the modules MODULE_PERMISSIONS grants it (never
// approvals, members, programs, accounts, settings, ...). Mirrors the server's
// config.EXEC_ACCESS.
const AUTHORITY_DESIGNATIONS = [...EXEC_GROUP, DESIGNATIONS.LIBRARIAN];

export const MODULE_PERMISSIONS = {
  approvals: EXEC_GROUP,
  members: EXEC_GROUP,
  committee: ['President', 'Secretary'],
  catalog: ['Librarian'],
  issues: ['Librarian'],
  programs: EXEC_GROUP,
  // Event & Program registration: executive officers plus the Librarian
  // designated on the Executive Committee list.
  programRegistration: [...EXEC_GROUP, 'Librarian'],
  upcomingEvents: EXEC_GROUP,
  bookRequests: EXEC_GROUP,
  polls: EXEC_GROUP,
  accounts: ['Treasurer'],
  vouchers: ['Treasurer'],
  communityService: EXEC_GROUP,
  gallery: EXEC_GROUP,
  vanitha: EXEC_GROUP,
  bala: EXEC_GROUP,
  yuvatha: EXEC_GROUP,
  assets: EXEC_GROUP,
  settings: ['President', 'Secretary'],
  passwordResets: EXEC_GROUP,
};

// An authority account without a designation keeps full access (legacy
// default) so existing administrators are never locked out. ADMIN-role
// accounts (Executive Committee admins) always have full module access.
export function canAccessModule(key, designation, role) {
  if (role === 'ADMIN' || role === 'SUPER_ADMIN') return true;
  if (!designation) return true;
  const allowed = MODULE_PERMISSIONS[key];
  return Array.isArray(allowed) && allowed.includes(designation);
}

export function canManageModule(key, designation, role) {
  return canAccessModule(key, designation, role);
}

// Designations that carry top-level admin access on their own. Mirrors the
// server's config.ADMIN_DESIGNATIONS.
const ADMIN_GROUP = [DESIGNATIONS.PRESIDENT, DESIGNATIONS.SECRETARY];

// Membership IDs that carry top-level admin access regardless of designation.
// Mirrors the server's config.ADMIN_MEMBER_IDS (ALC-001 / ALC-002 / ALC-003).
// This is the authoritative admin allowlist: no other Executive Committee
// member, Vice President or general member ever shows the ADMIN badge.
export const ADMIN_MEMBER_IDS = ['ALC-001', 'ALC-002', 'ALC-003'];

// Compact keys let ALC-001 and ALC001 compare equal on the client too.
const ADMIN_MEMBER_ID_KEYS = ADMIN_MEMBER_IDS.map((id) => id.replace(/[^A-Z0-9]/g, ''));

export function isDesignationAdmin(designation) {
  return Boolean(designation) && ADMIN_GROUP.includes(designation);
}

export function isMemberIdAdmin(member) {
  const id = String(member?.membershipId || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
  return Boolean(id) && ADMIN_MEMBER_ID_KEYS.includes(id);
}

// Does this account belong in the Authority Zone at all? The admin allowlist and
// President / Secretary qualify, and every other executive designation qualifies
// too — including the Librarian — since they keep their module access even
// though they are not admins. Used to gate the dashboard route and its navbar
// entry so an officer without the ADMIN role is still admitted.
export function isAuthorityUser(user) {
  if (!user) return false;
  if (user.role === 'ADMIN' || user.role === 'SUPER_ADMIN') return true;
  if (isMemberIdAdmin(user)) return true;
  return AUTHORITY_DESIGNATIONS.includes(String(user.designation || '').trim());
}

// The Librarian designation. A Librarian is a club member with an extra duty —
// the Book Catalog and the Book Issue / Return register — not a top-level
// administrator. Wherever "member view" and "officer tool" must coexist this is
// what distinguishes them from a genuine admin.
export function isLibrarian(user) {
  return String(user?.designation || '').trim() === DESIGNATIONS.LIBRARIAN;
}

// Where a signed-in account should land. Genuine administrators and executive
// officers open the Authority Dashboard. The Librarian is a member first: its
// home is the member dashboard, which carries the Book Issue Register for it, so
// it lands there while still keeping the Admin Panel entry in the navbar. An
// account that is both a Librarian and a top-level admin still goes to the
// Authority Dashboard.
export function dashboardPath(user) {
  if (!isAuthorityUser(user)) return '/member/dashboard';
  if (
    isLibrarian(user) &&
    user.role !== 'ADMIN' &&
    user.role !== 'SUPER_ADMIN' &&
    !isMemberIdAdmin(user)
  ) {
    return '/member/dashboard';
  }
  return '/admin/dashboard';
}

// The role a member effectively presents. ADMIN is reported only for the
// membership-ID allowlist and President / Secretary; the server also computes
// this and sends it as member.role, but recomputing here keeps the table honest
// even for a payload that predates the server-side change.
export function effectiveRole(member) {
  if (!member) return 'MEMBER';
  if (member.role === 'SUPER_ADMIN') return 'SUPER_ADMIN';
  if (member.role === 'ADMIN') return 'ADMIN';
  if (member.status === 'APPROVED' && (isDesignationAdmin(member.designation) || isMemberIdAdmin(member))) {
    return 'ADMIN';
  }
  return 'MEMBER';
}

// The label to print wherever the UI would otherwise show a flat "MEMBER":
// the member's exact office when they hold one, otherwise the access role, and
// only "Member" for a member with neither. Presentation only — it never grants
// or hides access, which stays with effectiveRole() / canAccessModule().
export function roleLabel(member) {
  const designation = String(member?.designation || '').trim();
  if (designation) return designation;
  const role = member?.role;
  if (role && role !== 'MEMBER') return role;
  return 'Member';
}
