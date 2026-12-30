const jwt = require('jsonwebtoken');
const config = require('../config/constants');
const User = require('../models/User');
const PasswordResetRequest = require('../models/PasswordResetRequest');
const { signToken } = require('../middleware/auth');
const { syncDesignationRole } = require('../services/roleService');

// Normalise a phone number so "9999999999", "919999999999", "+91 99999 99999"
// all match the same value (Indian mobile = 10 digits). The phone number is the
// username, so this is what every login-path lookup is keyed by.
function canonicalPhone(v) {
  let digits = String(v || '').replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) digits = digits.slice(2);
  else if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);
  return digits;
}

const SUPER_ADMIN_PHONES = config.SUPER_ADMIN_PHONES.map(canonicalPhone);

// The only membership ID allowed to bypass the admin-approval reset queue.
// Input is trimmed + uppercased; both "ALC-001" and "ALC001" are accepted and
// treated as the same primary-admin account.
const PRIMARY_ADMIN_ID_PATTERN = /^ALC-?001$/i;

function normalizeMembershipId(value) {
  return String(value || '').trim().toUpperCase();
}

// Membership IDs are stored with and without hyphens in older data (ALC-001 /
// ALC001). A case-insensitive regex with an optional hyphen after the letter
// prefix matches both spellings without ever treating a phone number as an ID.
function membershipIdPattern(value) {
  const match = normalizeMembershipId(value).match(/^([A-Z]+)-?([0-9]+(?:-[0-9]+)?)$/);
  return match ? new RegExp(`^${match[1]}-?${match[2]}$`, 'i') : null;
}

function isPrimaryAdminMembershipId(value) {
  const normalized = normalizeMembershipId(value);
  return normalized === 'ALC-001' || normalized === 'ALC001';
}

// Find a user by phone regardless of whether the stored value is the bare
// 10-digit number, a 91-prefixed international number, or a leading-zero form.
// lowerPhone is included because older imports only normalised that field.
async function findUserByPhone(phone, extra = {}, select) {
  const digits = canonicalPhone(phone);
  if (!digits || digits.length !== 10) return null;
  const candidates = [digits, `91${digits}`, `0${digits}`];
  for (const field of ['phoneNumber', 'lowerPhone']) {
    for (const candidate of candidates) {
      let query = User.findOne({ ...extra, [field]: candidate });
      if (select) query = query.select(select);
      const user = await query;
      // Re-check in JS: two differently formatted rows can exist, and only the
      // row whose canonical digits equal the input is the real match.
      if (user && canonicalPhone(user.phoneNumber) === digits) return user;
    }
  }
  return null;
}

// Strict step-1 lookup: the phone AND the membership ID must resolve to one
// exact ALC-001 user record. Anything else is a mismatch, never a reset token.
// This is the ONLY reset bypass: a MEMBER or any non-ALC-001 ID still goes
// through the pending admin-approval queue in forgotPassword() below.
//
// Alignment note: the same phone must be in SUPER_ADMIN_PHONES for the
// Authority Zone login after the reset, and ALC-001 in ADMIN_MEMBER_IDS for
// the ADMIN role. Neither list is consulted here to *grant* the bypass — they
// are deployment guardrails checked by adminLogin/roleService.
async function findVerifiedPrimaryAdmin(phone, rawMembershipId) {
  if (!isPrimaryAdminMembershipId(rawMembershipId)) return null;
  // passwordUpdatedAt must be selected: signPasswordResetToken() embeds it so
  // step 2 can reject replayed tokens, and an inclusive projection would
  // otherwise leave it undefined and make every direct reset look expired.
  const digits = canonicalPhone(phone);
  const user = await User.findOne({
    $and: [
      { membershipId: { $regex: PRIMARY_ADMIN_ID_PATTERN } },
      {
        $or: [
          { phoneNumber: digits },
          { phoneNumber: `91${digits}` },
          { lowerPhone: digits },
          { lowerPhone: `91${digits}` },
        ],
      },
    ],
  }).select('_id fullName membershipId phoneNumber status role designation passwordUpdatedAt');
  if (!user || user.status === config.STATUS.REJECTED) return null;
  // Re-check in JS so a record stored with a different phone format cannot
  // slip through the $or above.
  if (canonicalPhone(user.phoneNumber) !== digits) return null;
  if (!isPrimaryAdminMembershipId(user.membershipId)) return null;
  return user;
}

// Look the account up by whatever the member typed, WITH the password hash
// attached. The hash is select:false on the schema, so a credential check has to
// opt in — doing it inside this one helper means no caller can forget, and none
// of them has to run a second query to get it.
function findByIdentifier(identifier) {
  const input = String(identifier || '').trim();
  const idPattern = membershipIdPattern(input);
  if (idPattern) return User.findOne({ membershipId: idPattern }).select('+password');
  return findUserByPhone(input, {}, '+password');
}

// Every auth response goes through here. `password` is select:false so a plain
// find() cannot return it, but a document that was just loaded with
// .select('+password') — or assigned a plaintext password moments before
// save() hashed it — still carries the value in memory. Stripping it centrally
// is what makes "never leak the hash" a property of the module rather than
// something each endpoint has to remember.
function publicUser(user) {
  const obj = user.toObject ? user.toObject() : { ...user };
  delete obj.password;
  delete obj.lowerPhone;
  return obj;
}

// Enforce the configured password policy. Returns an error message, or null when
// the password is acceptable. Shared by registration and the first-login
// set-password flow so both apply exactly the same rules.
function validatePassword(password) {
  const value = String(password == null ? '' : password);
  if (!value) return 'Password is required';
  if (value.length < config.PASSWORD.minLength) {
    return `Password must be at least ${config.PASSWORD.minLength} characters`;
  }
  if (value.length > config.PASSWORD.maxLength) {
    return `Password must be at most ${config.PASSWORD.maxLength} characters`;
  }
  // A single repeated character ("aaaaaaaa") satisfies every naive length rule
  // while being the first thing any offline cracking run tries.
  if (/^(.)\1+$/.test(value)) return 'Password is too simple';
  return null;
}

// Registration: the member picks their phone number and password up front, and
// the pair becomes their credential for life. confirmPassword is compared here as
// well as in the form, so a client that skips the check cannot set a password the
// member did not intend to confirm.
exports.register = async (req, res) => {
  try {
    const {
      identifier,
      password,
      confirmPassword,
      fullName,
      dob,
      address,
      occupation,
      education,
      recommenderName,
      recommenderMemberId,
      email,
    } = req.body;

    if (!identifier || !fullName || !dob || !address) {
      return res
        .status(400)
        .json({ message: 'identifier, fullName, dob, and address are required' });
    }
    if (!password) {
      return res.status(400).json({ message: 'password is required' });
    }
    if (confirmPassword != null && String(confirmPassword) !== String(password)) {
      return res.status(400).json({ message: 'Passwords do not match' });
    }
    const passwordProblem = validatePassword(password);
    if (passwordProblem) return res.status(400).json({ message: passwordProblem });

    const phone = canonicalPhone(identifier);
    if (phone.length !== 10) {
      return res
        .status(400)
        .json({ message: 'A valid 10-digit phone number is required' });
    }

    // Canonical lookup across phoneNumber AND lowerPhone, including 91- and
    // 0-prefixed spellings. A plain findOne({ phoneNumber: phone }) missed those
    // legacy rows and then hit the unique index on save with a raw E11000 500 —
    // the "already exists / repeat" error after a reset.
    const existing = await findUserByPhone(phone);
    if (existing && existing.status !== 'PENDING_APPROVAL') {
      return res.status(400).json({ message: 'This phone number is already registered' });
    }

    const dobDate = new Date(dob);
    const age = Math.floor(
      (Date.now() - dobDate.getTime()) / (365.25 * 24 * 60 * 60 * 1000)
    );

    // Member photo: a public HTTPS URL from POST /api/upload (local storage or
    // ImgBB) wins when present; otherwise fall back to the locally stored file.
    const externalPhotoUrl = String(req.body.photoUrl || '').trim();
    const photoUrl = externalPhotoUrl
      ? externalPhotoUrl
      : req.file
        ? `photos/${req.file.filename}`
        : undefined;

    // A rejected member re-applying reuses the same record but gets a fresh
    // password, so the credentials they are submitting are the live ones.
    const user =
      existing && existing.status === 'PENDING_APPROVAL'
        ? existing
        : new User({ phoneNumber: phone });

    user.fullName = fullName;
    user.dob = dobDate;
    user.age = age;
    user.address = address;
    user.occupation = occupation || '';
    user.education = education || '';
    user.email = email || '';
    user.recommender = {
      name: recommenderName || '',
      memberId: recommenderMemberId || '',
    };
    user.registrationNo = config.CLUB.regNo;
    user.status = config.STATUS.PENDING;
    // Assigned raw here; the pre-save hook is what turns it into a bcrypt hash.
    // Nothing between this line and user.save() may read it back.
    user.password = String(password);

    if (photoUrl) user.photoUrl = photoUrl;

    await user.save();

    return res.status(201).json({
      message: 'Registration successful',
      user: publicUser(user),
    });
  } catch (err) {
    // A race between two submissions (or a stale differently-formatted row) can
    // still hit the phoneNumber / lowerPhone / membershipId unique indexes.
    // Report a clean conflict instead of leaking the raw Mongo duplicate-key
    // error as a 500.
    if (err && err.code === 11000) {
      return res.status(409).json({ message: 'This phone number is already registered' });
    }
    return res.status(500).json({ message: err.message || 'Registration failed' });
  }
};

// Member login: phone number (or membership ID) + password.
//
// Every failure returns the same 401 with the same message. Distinguishing
// "no such account" from "wrong password" would let anyone enumerate which phone
// numbers are registered with the club.
function invalidCredentials(res) {
  return res.status(401).json({ message: 'Incorrect phone number or password' });
}

exports.login = async (req, res) => {
  try {
    const { identifier, password } = req.body;
    if (!identifier) {
      return res.status(400).json({ message: 'identifier is required' });
    }

    const user = await findByIdentifier(identifier);
    if (!user) return invalidCredentials(res);
    if (!user.hasPassword()) {
      // A passwordless record cannot be logged into yet. Saying so is what lets
      // the UI offer the first-login set-password step. Note this necessarily
      // reveals that the number IS registered — accepted deliberately, because
      // the alternative was locking every pre-existing member out of their own
      // account with no way back.
      //
      // This check must come BEFORE any password requirement. A first-time member
      // has no password to type, so demanding one here made the set-password step
      // unreachable: the UI would refuse to submit, and a member who typed anything
      // to get past it would create a throwaway password instead.
      return res.json({
        needsPassword: true,
        identifier: user.phoneNumber,
      });
    }

    // Past this point the account really does have a password, so a blank one is
    // just a failed login. Answer 401, not 400, so an empty field is
    // indistinguishable from a wrong guess and leaks nothing extra.
    if (!password) return invalidCredentials(res);

    const ok = await user.verifyPassword(password);
    if (!ok) return invalidCredentials(res);

    // Tell the member their application is still pending rather than pretending
    // the credentials are wrong — a correct password must never read as a
    // failure, or they will keep retyping it.
    if (user.status !== config.STATUS.APPROVED) {
      return res.status(403).json({
        message:
          user.status === config.STATUS.PENDING
            ? 'Your membership application is still pending approval.'
            : 'Your membership application was not approved. Please contact the club office.',
        pending: user.status === config.STATUS.PENDING,
      });
    }

    // Admin access is derived automatically from the membership ID allowlist or
    // a President / Secretary designation, so the session carries the right role
    // without anyone having to run set-role by hand.
    await syncDesignationRole(user);

    const token = signToken(user);
    return res.json({ token, user: publicUser(user) });
  } catch (err) {
    return res.status(500).json({ message: err.message || 'Login failed' });
  }
};

// First-login password setup for records that predate the phone/password system.
//
// Without a second channel there is nothing to prove ownership of a passwordless
// account except what the member already told us at registration, so the date of
// birth is required and must match. That is a deliberate trade: it is a weak
// knowledge factor, but it is far better than letting anyone who knows a member's
// phone number claim their account by setting a password.
//
// This route only ever SETS a first password. It cannot change an existing one,
// so it can never be used to take over a live account.
exports.setPassword = async (req, res) => {
  try {
    const { identifier, password, confirmPassword, dob } = req.body;
    if (!identifier || !password) {
      return res.status(400).json({ message: 'identifier and password are required' });
    }
    if (confirmPassword != null && String(confirmPassword) !== String(password)) {
      return res.status(400).json({ message: 'Passwords do not match' });
    }
    const passwordProblem = validatePassword(password);
    if (passwordProblem) return res.status(400).json({ message: passwordProblem });

    const existing = await findByIdentifier(identifier);
    if (!existing) return invalidCredentials(res);

    // Refuse when a password is already set. Without this, this endpoint would be
    // a password-reset oracle for every account in the club.
    if (existing.hasPassword()) {
      return res
        .status(400)
        .json({ message: 'A password is already set for this account' });
    }

    // Ownership check. Compare calendar days only, so a timezone difference
    // between the member's browser and the server cannot reject a correct date.
    if (!dob) {
      return res.status(400).json({ message: 'Date of birth is required' });
    }
    const claimed = new Date(dob);
    if (Number.isNaN(claimed.getTime())) {
      return res.status(400).json({ message: 'Date of birth is invalid' });
    }
    // A record with no date of birth on file can never satisfy this check, so
    // say who has to fix it instead of leaving the member guessing.
    if (!existing.dob || Number.isNaN(new Date(existing.dob).getTime())) {
      return res.status(400).json({
        message:
          'Our records have no date of birth for this number. Please contact the club office to have it corrected.',
      });
    }

    // Allow one day of slack. Dates written with a timezone offset (as a
    // spreadsheet import or an Atlas edit can) land on the previous UTC day, which
    // would otherwise lock the member out of their own account permanently.
    // One day is negligible next to the strength of this factor.
    const dayIndex = (d) => Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
    const daysApart =
      Math.abs(dayIndex(claimed) - dayIndex(new Date(existing.dob))) / 86400000;
    if (daysApart > 1) {
      return res.status(401).json({
        message: 'Date of birth does not match our records',
      });
    }

    existing.password = String(password);
    await existing.save();

    return res.json({
      message: 'Password set. Please sign in.',
      identifier: existing.phoneNumber,
    });
  } catch (err) {
    return res.status(500).json({ message: err.message || 'Could not set password' });
  }
};

// Authority Zone login.
//
// Officers authenticate with the same phone + password credential as everyone
// else; what makes the session an authority session is the role, not a second
// secret. Access is therefore granted on either of two independent grounds:
//
//   1. the number is listed in SUPER_ADMIN_PHONES, or
//   2. the account already holds ADMIN / SUPER_ADMIN (directly, or through one
//      of the 3 official slots: President, Secretary, or the single designated
//      Executive Member).
//
// No account is auto-created here. The previous flow minted a throwaway record
// for any officer number on first login, which was safe only because possession of
// the handset was proven by an SMS OTP. With OTP gone, that would mean anyone who
// learned an officer's number could claim the account and set its password — so
// an officer without an account is told to register instead.
exports.adminLogin = async (req, res) => {
  try {
    const { phone, password } = req.body;
    if (!phone) {
      return res.status(400).json({ message: 'phone is required' });
    }

    const canonical = canonicalPhone(phone);
    if (!canonical) return invalidCredentials(res);

    // Known officer numbers are looked up directly. The primary admin is also
    // admitted from the ALC-001 record itself, so a stale SUPER_ADMIN_PHONES
    // deployment value can never lock the club out of its own Authority Zone.
    // Other numbers are still rejected without a database query.
    const allowlisted = SUPER_ADMIN_PHONES.includes(canonical);
    const user = allowlisted
      ? await findUserByPhone(canonical, {}, '+password')
      : await findUserByPhone(
          canonical,
          { membershipId: { $regex: PRIMARY_ADMIN_ID_PATTERN } },
          '+password'
        );
    if (!user) {
      return res.status(403).json({
        message: allowlisted
          ? 'No authority account exists for this number. Please register as a member first, then ask the club secretary to assign your Executive Committee designation.'
          : 'Unauthorised phone number for the Authority Zone',
      });
    }
    if (!user.hasPassword()) {
      // As in member login: reach this branch without a password, because a
      // designated officer who predates the password system has none to type.
      return res.json({ needsPassword: true, identifier: user.phoneNumber });
    }

    if (!password) return invalidCredentials(res);

    const ok = await user.verifyPassword(password);
    if (!ok) return invalidCredentials(res);

    if (user.status !== config.STATUS.APPROVED) {
      return res
        .status(403)
        .json({ message: 'This account is pending approval and cannot access the Authority Zone' });
    }

    // An officer who registered through the public form and is on the admin
    // allowlist (or was assigned President / Secretary) gets the matching role
    // here, so the session is authorised without anyone running set-role.
    await syncDesignationRole(user);

    const isAuthority =
      user.role === config.ROLES.ADMIN ||
      user.role === config.ROLES.SUPER_ADMIN ||
      isPrimaryAdminMembershipId(user.membershipId) ||
      config.EXEC_ACCESS.includes(user.designation);
    if (!isAuthority) {
      return res.status(403).json({
        message:
          'This account does not hold an Executive Committee designation. Please contact the club secretary.',
      });
    }

    return res.json({ token: signToken(user), user: publicUser(user) });
  } catch (err) {
    return res.status(500).json({ message: err.message || 'Login failed' });
  }
};

// One definition of "current password stamp" shared by token issue and check.
// null is a real value: an account with no password yet stamps null, so a
// first-time setup token matches until that first password is saved. The
// pre('save') bcrypt hook advances passwordUpdatedAt on every subsequent
// change, which is what makes a replayed token stop matching.
function passwordStamp(user) {
  return user.passwordUpdatedAt ? new Date(user.passwordUpdatedAt).toISOString() : null;
}

function signPasswordResetToken(user) {
  return jwt.sign(
    { id: user._id, purpose: 'password_reset', pwdAt: passwordStamp(user) },
    config.JWT_SECRET,
    { expiresIn: '10m' }
  );
}

// Public forgot-password intake.
// - ALC-001 (also accepted as ALC001, any case) is verified strictly by phone
//   + membership ID on the server. A mismatch returns a clear error and never
//   advances to the password step. The same token covers both accounts with an
//   existing hash (direct reset) and accounts with no password yet (first-time
//   setup before login) — the client shows New Password / Re-enter for both.
// - Every other account keeps the existing PENDING admin-approval flow.
// - Unknown non-primary details stay non-enumerating.
exports.forgotPassword = async (req, res) => {
  const generic = {
    ok: true,
    adminVerified: false,
    directReset: false,
    message:
      'If the account details match a registered member, a password reset request has been submitted to the club office for admin approval.',
  };
  const mismatch = {
    ok: false,
    adminVerified: false,
    directReset: false,
    code: 'PRIMARY_ADMIN_MISMATCH',
    message: 'Phone number and Membership ID do not match the primary admin account.',
  };
  try {
    const phone = canonicalPhone(req.body.phoneNumber || req.body.identifier);
    const rawMembershipId = String(req.body.membershipId || '').trim();

    // Both fields are required for this flow.
    if (!phone || phone.length !== 10 || !rawMembershipId) {
      return res.status(400).json({ message: 'Phone number and membership ID are required' });
    }

    // Step 1 — primary-admin identity check. Both values must belong to one
    // exact ALC-001 record; a failure is explicit, not a reset token.
    if (isPrimaryAdminMembershipId(rawMembershipId)) {
      const user = await findVerifiedPrimaryAdmin(phone, rawMembershipId);
      if (!user) return res.status(400).json(mismatch);

      return res.json({
        ok: true,
        adminVerified: true,
        primaryAdmin: true,
        directReset: true,
        message: 'Account verified. You may set a new password now.',
        resetToken: signPasswordResetToken(user),
      });
    }

    // Everyone else: existing admin-approval flow, unchanged. Only the lookup
    // is normalised so a 91-prefixed or hyphenated spelling still finds the
    // same member; the response and pending-request behaviour stay identical.
    const memberIdMatch = membershipIdPattern(rawMembershipId);
    const user = await findUserByPhone(
      phone,
      { membershipId: memberIdMatch || normalizeMembershipId(rawMembershipId) },
      '_id fullName membershipId phoneNumber status role designation'
    );

    // No match: generic non-enumerating response.
    if (!user) return res.json(generic);
    if (user.status === config.STATUS.REJECTED) return res.json(generic);

    const existing = await PasswordResetRequest.findOne({ user: user._id, status: 'PENDING' }).select('_id');
    if (!existing) {
      await PasswordResetRequest.create({
        user: user._id,
        fullName: user.fullName || '',
        membershipId: user.membershipId || '',
        phoneNumber: user.phoneNumber || phone,
        status: 'PENDING',
        requestedAt: new Date(),
      });
    }

    return res.json({
      ok: true,
      adminVerified: false,
      directReset: false,
      message:
        'Your password reset request has been sent to the club admin. You can reset your password after admin approval.',
    });
  } catch (err) {
    return res.json(generic);
  }
};

// Explicit step-1 endpoint used by the two-step modal. It runs the exact same
// strict primary-admin verification; regular members still get the untouched
// admin-approval path from forgotPassword.
exports.verifyAdminPasswordReset = exports.forgotPassword;

// Step 2 — password reset for the primary admin only. Requires the short-lived
// signed token issued by step 1, so this endpoint cannot be called directly.
exports.resetPasswordDirect = async (req, res) => {
  try {
    const { resetToken, newPassword, confirmPassword } = req.body;
    if (!resetToken || !newPassword) {
      return res.status(400).json({ message: 'resetToken and newPassword are required' });
    }
    if (String(confirmPassword || '') !== String(newPassword)) {
      return res.status(400).json({ message: 'Passwords do not match' });
    }

    const problem = validatePassword(newPassword);
    if (problem) return res.status(400).json({ message: problem });

    let payload;
    try {
      payload = jwt.verify(String(resetToken), config.JWT_SECRET);
    } catch {
      return res.status(400).json({ message: 'Reset link is invalid or expired. Please try again.' });
    }
    if (!payload || payload.purpose !== 'password_reset' || !payload.id) {
      return res.status(400).json({ message: 'Reset link is invalid or expired. Please try again.' });
    }

    const user = await User.findById(payload.id).select('+password');
    if (!user) return res.status(400).json({ message: 'Account not found' });
    // Works for both an account that already has a hash (direct reset) and one
    // that has never had a password (first-time setup before login): both
    // issue and check use passwordStamp(), so null matches null until save().
    if (payload.pwdAt !== passwordStamp(user)) {
      return res.status(400).json({ message: 'Reset link is invalid or expired. Please try again.' });
    }
    if (user.status === config.STATUS.REJECTED) {
      return res.status(403).json({ message: 'This account is not allowed to reset password' });
    }

    // Re-check server-side; never trust the token or any client-side flag.
    if (!isPrimaryAdminMembershipId(user.membershipId)) {
      return res.status(403).json({ message: 'Direct password reset is only available for the primary admin' });
    }

    user.password = String(newPassword);
    user.mustChangePassword = false;
    await user.save();
    // Keep the role in sync before issuing the session, just like normal login.
    await syncDesignationRole(user);

    return res.json({
      ok: true,
      passwordSaved: true,
      message: 'Primary admin password saved successfully. You can now sign in with the new password.',
      token: signToken(user),
      user: publicUser(user),
    });
  } catch (err) {
    return res.status(500).json({ message: err.message || 'Could not reset password' });
  }
};

// Explicit step-2 endpoint alias for the two-step modal.
exports.resetAdminPassword = exports.resetPasswordDirect;

// Authenticated password change. Used for the forced "set a new password" step
// after an admin-issued temporary password, and also safe for normal use.
exports.changePassword = async (req, res) => {
  try {
    const { currentPassword, newPassword, confirmPassword } = req.body;
    if (!currentPassword || !newPassword) {
      return res.status(400).json({ message: 'currentPassword and newPassword are required' });
    }
    if (confirmPassword != null && String(confirmPassword) !== String(newPassword)) {
      return res.status(400).json({ message: 'Passwords do not match' });
    }

    const problem = validatePassword(newPassword);
    if (problem) return res.status(400).json({ message: problem });

    if (String(currentPassword) === String(newPassword)) {
      return res.status(400).json({ message: 'New password must be different from the current password' });
    }

    const user = await User.findById(req.user._id).select('+password');
    if (!user) return res.status(401).json({ message: 'User not found' });

    // If the account has no password yet, this is not the right flow.
    if (!user.hasPassword()) {
      return res.status(400).json({ message: 'No password is set for this account yet' });
    }

    const ok = await user.verifyPassword(currentPassword);
    if (!ok) {
      return res.status(401).json({ message: 'Current password is incorrect' });
    }

    user.password = String(newPassword);
    user.mustChangePassword = false;
    await user.save();

    // Re-sync role so the returned session payload is current.
    await syncDesignationRole(user);
    const fresh = await User.findById(user._id);
    const token = signToken(fresh || user);
    return res.json({
      message: 'Password updated successfully',
      token,
      user: publicUser(fresh || user),
    });
  } catch (err) {
    return res.status(500).json({ message: err.message || 'Could not change password' });
  }
};

exports.getMe = async (req, res) => {
  // A designation change made by another officer takes effect on the next
  // profile fetch, so a promoted/deposed member never keeps a stale role.
  await syncDesignationRole(req.user);
  return res.json({ user: publicUser(req.user) });
};
