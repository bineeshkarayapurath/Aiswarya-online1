import { useState } from 'react';
import toast from 'react-hot-toast';
import { FaMobileAlt, FaIdCardAlt, FaKey, FaLock, FaArrowLeft } from 'react-icons/fa';
import api from '../api/client';
import { normalizePhone } from '../lib/club';
import { validatePassword, scorePassword, STRENGTH_LABELS, STRENGTH_TONES } from '../lib/password';
import PasswordInput from './PasswordInput';

/**
 * Shared forgot-password UI for the member and authority login screens.
 *
 * The intake is identical for everyone: phone + membership ID. Only the backend
 * decides whether to issue a direct-reset token (ALC-001) or queue an admin
 * approval request (everyone else), so no client-side flag is ever trusted.
 */
export default function ForgotPasswordForm({ t, initialPhone = '', onBack, onAuthenticated, onDone }) {
  const [phone, setPhone] = useState(initialPhone);
  const [membershipId, setMembershipId] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState(false);
  const [message, setMessage] = useState('');
  const [resetToken, setResetToken] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  const submitForgot = async (e) => {
    e.preventDefault();
    const normalizedPhone = normalizePhone(phone);
    if (normalizedPhone.length !== 10) return toast.error(t('passwordReset.invalidPhone'));
    if (!membershipId.trim()) return toast.error(t('passwordReset.membershipIdRequired'));

    setSubmitting(true);
    try {
      const res = await api.post('/auth/forgot-password', {
        phoneNumber: normalizedPhone,
        membershipId: membershipId.trim().toUpperCase(),
      });
      if (res.data?.directReset && res.data?.resetToken) {
        setResetToken(res.data.resetToken);
        setMessage(res.data.message || t('passwordReset.directVerified'));
        setDone(false);
      } else {
        setResetToken('');
        setDone(true);
        setMessage(res.data?.message || t('passwordReset.requestSent'));
      }
    } catch (err) {
      toast.error(err.response?.data?.message || t('passwordReset.requestFailed'));
    } finally {
      setSubmitting(false);
    }
  };

  const submitDirectReset = async (e) => {
    e.preventDefault();
    const problem = validatePassword(newPassword);
    if (problem) return toast.error(problem);
    if (newPassword !== confirmPassword) return toast.error(t('passwordReset.mismatch'));

    setSubmitting(true);
    try {
      const res = await api.post('/auth/reset-password-direct', {
        resetToken,
        newPassword,
        confirmPassword,
      });
      toast.success(res.data?.message || t('passwordReset.resetSuccess'));
      setResetToken('');
      setNewPassword('');
      setConfirmPassword('');
      if (res.data?.token && res.data?.user && onAuthenticated) {
        onAuthenticated(res.data.token, res.data.user);
      } else if (onDone) {
        onDone();
      }
    } catch (err) {
      toast.error(err.response?.data?.message || t('passwordReset.resetFailed'));
    } finally {
      setSubmitting(false);
    }
  };

  const back = () => {
    setResetToken('');
    setNewPassword('');
    setConfirmPassword('');
    setDone(false);
    setMessage('');
    if (onBack) onBack();
  };

  const score = scorePassword(newPassword);

  if (resetToken) {
    return (
      <form onSubmit={submitDirectReset} className="space-y-4">
        <div className="rounded-xl bg-emerald-50 p-3 text-xs leading-relaxed text-emerald-900">
          <p className="font-bold">{t('passwordReset.primaryAdminTitle')}</p>
          <p className="mt-1">{t('passwordReset.primaryAdminHint')}</p>
          {message && <p className="mt-1">{message}</p>}
        </div>
        <PasswordInput
          label={t('passwordReset.newPassword')}
          icon={<FaLock className="text-xs" />}
          value={newPassword}
          onChange={(e) => setNewPassword(e.target.value)}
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
          label={t('passwordReset.confirmPassword')}
          icon={<FaLock className="text-xs" />}
          value={confirmPassword}
          onChange={(e) => setConfirmPassword(e.target.value)}
          autoComplete="new-password"
        />
        {confirmPassword && newPassword !== confirmPassword && (
          <p className="text-xs font-semibold text-red-600">{t('passwordReset.mismatch')}</p>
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
    <form onSubmit={submitForgot} className="space-y-4">
      <div className="rounded-xl bg-emerald-50 p-3 text-xs leading-relaxed text-emerald-900">
        {t('passwordReset.subtitle')}
      </div>
      {done ? (
        <div className="rounded-xl border border-emerald-200 bg-white p-4 text-sm text-slate-700">
          <p className="font-semibold text-emerald-900">{t('passwordReset.successTitle')}</p>
          <p className="mt-2 text-xs leading-relaxed text-slate-600">
            {message || t('passwordReset.successBody')}
          </p>
        </div>
      ) : (
        <>
          <div>
            <label className="label">
              <FaMobileAlt className="mr-1 text-emerald-900" /> {t('passwordReset.phone')}
            </label>
            <div className="flex gap-2">
              <span className="input !w-16 text-center text-emerald-900">+91</span>
              <input
                className="input"
                inputMode="numeric"
                maxLength={10}
                placeholder="98765 43210"
                value={phone}
                onChange={(e) => setPhone(e.target.value.replace(/\D/g, '').slice(0, 10))}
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
              onChange={(e) => setMembershipId(e.target.value)}
            />
          </div>
          <button type="submit" disabled={submitting} className="btn-primary w-full">
            <FaKey />
            {submitting ? t('passwordReset.submitting') : t('passwordReset.submit')}
          </button>
        </>
      )}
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
