import { useState } from 'react';
import toast from 'react-hot-toast';
import { FaMobileAlt, FaIdCardAlt, FaKey, FaLock, FaArrowLeft } from 'react-icons/fa';
import api from '../api/client';
import { canonicalPhone, normalizeMembershipId } from '../lib/club';
import { validatePassword, scorePassword, STRENGTH_LABELS, STRENGTH_TONES } from '../lib/password';
import PasswordInput from './PasswordInput';

/**
 * Shared forgot-password UI for the member and authority login screens.
 *
 * Step 1 verifies phone + membership ID on the backend. Only the primary admin
 * (ALC-001 / ALC001) receives a short-lived token that unlocks step 2. Every
 * other account keeps the existing admin-approval request flow.
 */
export default function ForgotPasswordForm({ t, initialPhone = '', onBack, onAuthenticated, onDone }) {
  const [view, setView] = useState('identity'); // identity | password | requestDone | resetDone
  const [phone, setPhone] = useState(initialPhone);
  const [membershipId, setMembershipId] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [identityError, setIdentityError] = useState('');
  const [passwordError, setPasswordError] = useState('');
  const [resetToken, setResetToken] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [session, setSession] = useState(null);

  const clearPasswordState = () => {
    setResetToken('');
    setNewPassword('');
    setConfirmPassword('');
    setPasswordError('');
  };

  const submitIdentity = async (e) => {
    e.preventDefault();
    setIdentityError('');
    setPasswordError('');

    const normalizedPhone = canonicalPhone(phone);
    const normalizedMemberId = normalizeMembershipId(membershipId);
    if (normalizedPhone.length !== 10) {
      const msg = t('passwordReset.invalidPhone');
      setIdentityError(msg);
      return toast.error(msg);
    }
    if (!normalizedMemberId) {
      const msg = t('passwordReset.membershipIdRequired');
      setIdentityError(msg);
      return toast.error(msg);
    }

    setSubmitting(true);
    try {
      const res = await api.post('/auth/forgot-password/verify-admin', {
        phoneNumber: normalizedPhone,
        membershipId: normalizedMemberId,
      });
      if (res.data?.adminVerified && res.data?.resetToken) {
        clearPasswordState();
        setView('password');
      } else {
        setResetToken('');
        setView('requestDone');
      }
    } catch (err) {
      const msg =
        err.response?.data?.code === 'PRIMARY_ADMIN_MISMATCH'
          ? t('passwordReset.identityMismatch')
          : err.response?.data?.message || t('passwordReset.requestFailed');
      setIdentityError(msg);
      toast.error(msg);
    } finally {
      setSubmitting(false);
    }
  };

  const submitReset = async (e) => {
    e.preventDefault();
    setPasswordError('');

    const problem = validatePassword(newPassword);
    if (problem) {
      setPasswordError(problem);
      return toast.error(problem);
    }
    if (newPassword !== confirmPassword) {
      const msg = t('passwordReset.passwordMismatch');
      setPasswordError(msg);
      return toast.error(msg);
    }

    setSubmitting(true);
    try {
      const res = await api.post('/auth/forgot-password/reset-admin', {
        resetToken,
        newPassword,
        confirmPassword,
      });
      setSession(res.data?.token && res.data?.user ? { token: res.data.token, user: res.data.user } : null);
      clearPasswordState();
      setView('resetDone');
      toast.success(res.data?.message || t('passwordReset.adminResetSuccess'));
    } catch (err) {
      const msg = err.response?.data?.message || t('passwordReset.resetFailed');
      setPasswordError(msg);
      toast.error(msg);
    } finally {
      setSubmitting(false);
    }
  };

  const back = () => {
    clearPasswordState();
    setIdentityError('');
    setSession(null);
    if (view === 'password') {
      setView('identity');
      return;
    }
    if (onBack) onBack();
  };

  const signIn = () => {
    if (session && onAuthenticated) onAuthenticated(session.token, session.user);
    else if (onDone) onDone();
    else if (onBack) onBack();
  };

  const score = scorePassword(newPassword);
  const confirmMismatch = Boolean(confirmPassword && newPassword !== confirmPassword);

  if (view === 'resetDone') {
    return (
      <div className="space-y-4">
        <div className="rounded-xl border border-emerald-200 bg-white p-4 text-sm text-slate-700">
          <p className="font-semibold text-emerald-900">{t('passwordReset.adminResetSuccess')}</p>
        </div>
        <button type="button" onClick={signIn} className="btn-primary w-full">
          {t('passwordReset.signInNow')}
        </button>
        <button
          type="button"
          onClick={back}
          className="w-full text-xs font-semibold text-slate-500 hover:text-emerald-900"
        >
          <FaArrowLeft className="mr-1 inline" /> {t('passwordReset.backToLogin')}
        </button>
      </div>
    );
  }

  if (view === 'requestDone') {
    return (
      <div className="space-y-4">
        <div className="rounded-xl border border-emerald-200 bg-white p-4 text-sm text-slate-700">
          <p className="font-semibold text-emerald-900">{t('passwordReset.successTitle')}</p>
          <p className="mt-2 text-xs leading-relaxed text-slate-600">{t('passwordReset.successBody')}</p>
        </div>
        <button
          type="button"
          onClick={back}
          className="w-full text-xs font-semibold text-slate-500 hover:text-emerald-900"
        >
          <FaArrowLeft className="mr-1 inline" /> {t('passwordReset.backToLogin')}
        </button>
      </div>
    );
  }

  if (view === 'password') {
    return (
      <form onSubmit={submitReset} className="space-y-4">
        <div className="rounded-xl bg-emerald-50 p-3 text-xs leading-relaxed text-emerald-900">
          <p className="font-bold">{t('passwordReset.primaryAdminTitle')}</p>
          <p className="mt-1">{t('passwordReset.primaryAdminHint')}</p>
          <p className="mt-1">{t('passwordReset.directVerified')}</p>
        </div>
        <PasswordInput
          label={t('passwordReset.newPassword')}
          icon={<FaLock className="text-xs" />}
          value={newPassword}
          onChange={(e) => {
            setNewPassword(e.target.value);
            setPasswordError('');
          }}
          autoComplete="new-password"
        />
        {newPassword && (
          <div>
            <div className="mb-1 flex gap-1">
              {[1, 2, 3, 4].map((i) => (
                <div
                  key={i}
                  className={`h-1.5 flex-1 rounded-full transition ${
                    i <= score ? STRENGTH_TONES[score] : 'bg-slate-200'
                  }`}
                />
              ))}
            </div>
            <p className="text-[11px] text-slate-400">
              {t('passwordReset.strength')}: {STRENGTH_LABELS[score]}
            </p>
          </div>
        )}
        <PasswordInput
          label={t('passwordReset.reenterPassword')}
          icon={<FaLock className="text-xs" />}
          value={confirmPassword}
          onChange={(e) => {
            setConfirmPassword(e.target.value);
            setPasswordError('');
          }}
          autoComplete="new-password"
        />
        {(confirmMismatch || passwordError) && (
          <p role="alert" className="text-xs font-semibold text-red-600">
            {confirmMismatch ? t('passwordReset.passwordMismatch') : passwordError}
          </p>
        )}
        <button type="submit" disabled={submitting} className="btn-primary w-full">
          {submitting ? t('passwordReset.saving') : t('passwordReset.resetPassword')}
        </button>
        <button
          type="button"
          onClick={back}
          className="w-full text-xs font-semibold text-slate-500 hover:text-emerald-900"
        >
          <FaArrowLeft className="mr-1 inline" /> {t('passwordReset.backToLogin')}
        </button>
      </form>
    );
  }

  return (
    <form onSubmit={submitIdentity} className="space-y-4">
      <div className="rounded-xl bg-emerald-50 p-3 text-xs leading-relaxed text-emerald-900">
        <p className="font-bold">{t('passwordReset.verifyTitle')}</p>
        <p className="mt-1">{t('passwordReset.verifyHint')}</p>
      </div>

      {identityError && (
        <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs font-semibold text-red-700">
          {identityError}
        </div>
      )}

      <div>
        <label className="label">
          <FaMobileAlt className="mr-1 text-emerald-900" /> {t('passwordReset.phone')}
        </label>
        <div className="flex gap-2">
          <span className="input !w-16 text-center text-emerald-900">+91</span>
          <input
            className="input"
            inputMode="numeric"
            maxLength={12}
            placeholder="98765 43210 or +91 98765 43210"
            value={phone}
            onChange={(e) => {
              setPhone(e.target.value.replace(/\D/g, '').slice(0, 12));
              setIdentityError('');
            }}
          />
        </div>
      </div>
      <div>
        <label className="label">
          <FaIdCardAlt className="mr-1 text-emerald-900" /> {t('passwordReset.membershipId')}
        </label>
        <input
          className="input"
          placeholder="e.g. ALC-001"
          value={membershipId}
          onChange={(e) => {
            setMembershipId(e.target.value);
            setIdentityError('');
          }}
        />
      </div>
      <button type="submit" disabled={submitting} className="btn-primary w-full">
        <FaKey />
        {submitting ? t('passwordReset.submitting') : t('passwordReset.verify')}
      </button>
      <button
        type="button"
        onClick={back}
        className="w-full text-xs font-semibold text-slate-500 hover:text-emerald-900"
      >
        <FaArrowLeft className="mr-1 inline" /> {t('passwordReset.backToLogin')}
      </button>
    </form>
  );
}
