import { useState } from 'react';
import { Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { motion } from 'framer-motion';
import toast from 'react-hot-toast';
import { FaUserLock, FaIdCardAlt, FaMobileAlt, FaLock, FaCalendarAlt, FaArrowLeft, FaKey } from 'react-icons/fa';
import api from '../api/client';
import { normalizePhone } from '../lib/club';
import { validatePassword, scorePassword, STRENGTH_LABELS, STRENGTH_TONES } from '../lib/password';
import { useAuth } from '../context/AuthContext';
import { isAuthorityUser, dashboardPath } from '../lib/permissions';
import PasswordInput from '../components/PasswordInput';
import { useLocale } from '../context/LocaleContext';

export default function MemberLogin() {
  const navigate = useNavigate();
  const { user, setAuth } = useAuth();
  const { t } = useLocale();
  const [searchParams] = useSearchParams();
  const rawRedirect = searchParams.get('redirect') || '';
  const redirect = rawRedirect.startsWith('/') && !rawRedirect.startsWith('//') ? rawRedirect : '';
  const [identifier, setIdentifier] = useState('');
  const [isMemberId, setIsMemberId] = useState(false);
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const [needsPassword, setNeedsPassword] = useState(false);
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [dob, setDob] = useState('');
  const [saving, setSaving] = useState(false);

  // Forgot-password flow.
  const [showForgot, setShowForgot] = useState(false);
  const [forgotPhone, setForgotPhone] = useState('');
  const [forgotMembershipId, setForgotMembershipId] = useState('');
  const [forgotSubmitting, setForgotSubmitting] = useState(false);
  const [forgotDone, setForgotDone] = useState(false);
  const [forgotMessage, setForgotMessage] = useState('');
  const [directResetToken, setDirectResetToken] = useState('');
  const [directNewPassword, setDirectNewPassword] = useState('');
  const [directConfirmPassword, setDirectConfirmPassword] = useState('');

  if (user) {
    return (
      <Navigate
        to={
          user.mustChangePassword
            ? '/member/set-password'
            : redirect ||
              (isAuthorityUser(user)
                ? dashboardPath(user)
                : user.status === 'APPROVED'
                  ? '/member/dashboard'
                  : '/pending')
        }
        replace
      />
    );
  }

  const cleanIdentifier = () =>
    isMemberId ? identifier.trim().toUpperCase() : normalizePhone(identifier);

  const login = async (e) => {
    e.preventDefault();
    const id = cleanIdentifier();
    if (!isMemberId && normalizePhone(identifier).length !== 10) {
      return toast.error(t('passwordReset.invalidPhone'));
    }
    if (isMemberId && id.length < 8) return toast.error(t('passwordReset.invalidMemberId'));

    setSubmitting(true);
    try {
      const res = await api.post('/auth/login', { identifier: id, password });

      if (res.data.needsPassword) {
        setIdentifier(res.data.identifier || id);
        setIsMemberId(false);
        setNeedsPassword(true);
        return;
      }

      setAuth(res.data.token, res.data.user);
      if (res.data.user?.mustChangePassword) {
        toast.success(t('passwordReset.mustChangeToast'));
        navigate('/member/set-password');
        return;
      }
      toast.success(t('passwordReset.welcomeBack'));
      navigate(redirect || dashboardPath(res.data.user));
    } catch (e) {
      const msg = e.response?.data?.message;
      if (e.response?.data?.pending) {
        sessionStorage.setItem('al_pending_phone', normalizePhone(identifier));
        navigate('/pending');
      } else if (e.response?.status === 403 && msg) {
        toast.error(msg);
      } else {
        toast.error(msg || t('passwordReset.loginFailed'));
      }
    } finally {
      setSubmitting(false);
    }
  };

  const setNewPasswordAndSave = async (e) => {
    e.preventDefault();
    const problem = validatePassword(newPassword);
    if (problem) return toast.error(problem);
    if (newPassword !== confirmPassword) return toast.error(t('passwordReset.mismatch'));
    if (!dob) return toast.error(t('passwordReset.dobRequired'));

    setSaving(true);
    try {
      await api.post('/auth/set-password', {
        identifier: cleanIdentifier(),
        password: newPassword,
        confirmPassword,
        dob,
      });
      toast.success(t('passwordReset.firstPasswordSet'));
      setNeedsPassword(false);
      setNewPassword('');
      setConfirmPassword('');
      setDob('');
    } catch (e) {
      toast.error(e.response?.data?.message || t('passwordReset.setPasswordFailed'));
    } finally {
      setSaving(false);
    }
  };

  const submitForgotPassword = async (e) => {
    e.preventDefault();
    const phone = normalizePhone(forgotPhone);
    const membershipId = forgotMembershipId.trim().toUpperCase();
    if (phone.length !== 10) return toast.error(t('passwordReset.invalidPhone'));
    if (!membershipId) return toast.error(t('passwordReset.membershipIdRequired'));

    setForgotSubmitting(true);
    try {
      const res = await api.post('/auth/forgot-password', { phoneNumber: phone, membershipId });
      if (res.data?.directReset && res.data?.resetToken) {
        setDirectResetToken(res.data.resetToken);
        setForgotMessage(res.data.message || t('passwordReset.directVerified'));
        setForgotDone(false);
      } else {
        setDirectResetToken('');
        setForgotDone(true);
        setForgotMessage(res.data?.message || t('passwordReset.requestSent'));
      }
    } catch (err) {
      toast.error(err.response?.data?.message || t('passwordReset.requestFailed'));
    } finally {
      setForgotSubmitting(false);
    }
  };

  const submitDirectReset = async (e) => {
    e.preventDefault();
    const problem = validatePassword(directNewPassword);
    if (problem) return toast.error(problem);
    if (directNewPassword !== directConfirmPassword) return toast.error(t('passwordReset.mismatch'));
    setForgotSubmitting(true);
    try {
      const res = await api.post('/auth/reset-password-direct', {
        resetToken: directResetToken,
        newPassword: directNewPassword,
        confirmPassword: directConfirmPassword,
      });
      toast.success(res.data?.message || t('passwordReset.resetSuccess'));
      setShowForgot(false);
      setDirectResetToken('');
      setDirectNewPassword('');
      setDirectConfirmPassword('');
      setForgotPhone('');
      setForgotMembershipId('');
      setForgotMessage('');
      setForgotDone(false);
    } catch (err) {
      toast.error(err.response?.data?.message || t('passwordReset.resetFailed'));
    } finally {
      setForgotSubmitting(false);
    }
  };

  const score = scorePassword(newPassword);
  const directScore = scorePassword(directNewPassword);

  return (
    <div className="mx-auto max-w-md px-4 py-16">
      <div className="card p-8">
        <div className="mb-6 text-center">
          <div className="mx-auto mb-3 flex h-14 w-14 items-center justify-center rounded-2xl bg-emerald-900 text-2xl text-gold-300 shadow-lg">
            <FaUserLock />
          </div>
          <h1 className="text-2xl font-extrabold text-emerald-900">
            {needsPassword ? t('passwordReset.createPasswordTitle') : t('passwordReset.memberLoginTitle')}
          </h1>
          <p className="mt-1 text-sm text-slate-500">
            {needsPassword ? t('passwordReset.createPasswordSubtitle') : t('passwordReset.memberLoginSubtitle')}
          </p>
        </div>

        <motion.div
          key={needsPassword ? 'setpw' : showForgot ? (directResetToken ? 'direct' : 'forgot') : 'login'}
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.25 }}
        >
          {needsPassword ? (
            <form onSubmit={setNewPasswordAndSave} className="space-y-4">
              <div className="rounded-xl bg-amber-50 p-3 text-xs leading-relaxed text-amber-800">
                {t('passwordReset.firstLoginHint')}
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
                  <p className="text-[11px] text-slate-400">{t('passwordReset.strength')}: {STRENGTH_LABELS[score]}</p>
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

              <div>
                <label className="label">
                  <FaCalendarAlt className="mr-1 text-emerald-900" /> {t('passwordReset.dob')}
                </label>
                <input
                  type="date"
                  className="input"
                  value={dob}
                  max={new Date().toISOString().split('T')[0]}
                  onChange={(e) => setDob(e.target.value)}
                />
                <p className="mt-1 text-xs text-slate-400">{t('passwordReset.dobHint')}</p>
              </div>

              <button type="submit" disabled={saving} className="btn-primary w-full">
                {saving ? t('passwordReset.saving') : t('passwordReset.setPassword')}
              </button>
              <button
                type="button"
                onClick={() => { setNeedsPassword(false); setNewPassword(''); setConfirmPassword(''); setDob(''); }}
                className="w-full text-xs font-semibold text-slate-500 hover:text-emerald-900"
              >
                <FaArrowLeft className="mr-1 inline" /> {t('passwordReset.backToLogin')}
              </button>
            </form>
          ) : showForgot ? (
            directResetToken ? (
              <form onSubmit={submitDirectReset} className="space-y-4">
                <div className="rounded-xl bg-emerald-50 p-3 text-xs leading-relaxed text-emerald-900">
                  {forgotMessage || t('passwordReset.directVerified')}
                </div>
                <PasswordInput
                  label={t('passwordReset.newPassword')}
                  icon={<FaLock className="text-xs" />}
                  value={directNewPassword}
                  onChange={(e) => setDirectNewPassword(e.target.value)}
                  autoComplete="new-password"
                />
                {directNewPassword && (
                  <div>
                    <div className="mb-1 flex gap-1">
                      {[1, 2, 3, 4].map((i) => (
                        <div key={i} className={`h-1.5 flex-1 rounded-full transition ${i <= directScore ? STRENGTH_TONES[directScore] : 'bg-slate-200'}`} />
                      ))}
                    </div>
                    <p className="text-[11px] text-slate-400">{t('passwordReset.strength')}: {STRENGTH_LABELS[directScore]}</p>
                  </div>
                )}
                <PasswordInput
                  label={t('passwordReset.confirmPassword')}
                  icon={<FaLock className="text-xs" />}
                  value={directConfirmPassword}
                  onChange={(e) => setDirectConfirmPassword(e.target.value)}
                  autoComplete="new-password"
                />
                {directConfirmPassword && directNewPassword !== directConfirmPassword && (
                  <p className="text-xs font-semibold text-red-600">{t('passwordReset.mismatch')}</p>
                )}
                <button type="submit" disabled={forgotSubmitting} className="btn-primary w-full">
                  {forgotSubmitting ? t('passwordReset.saving') : t('passwordReset.resetPassword')}
                </button>
                <button type="button" onClick={() => { setDirectResetToken(''); setDirectNewPassword(''); setDirectConfirmPassword(''); }} className="w-full text-xs font-semibold text-slate-500 hover:text-emerald-900">
                  <FaArrowLeft className="mr-1 inline" /> {t('passwordReset.backToLogin')}
                </button>
              </form>
            ) : (
              <form onSubmit={submitForgotPassword} className="space-y-4">
                <div className="rounded-xl bg-emerald-50 p-3 text-xs leading-relaxed text-emerald-900">
                  {t('passwordReset.subtitle')}
                </div>
                {forgotDone ? (
                  <div className="rounded-xl border border-emerald-200 bg-white p-4 text-sm text-slate-700">
                    <p className="font-semibold text-emerald-900">{t('passwordReset.successTitle')}</p>
                    <p className="mt-2 text-xs leading-relaxed text-slate-600">{forgotMessage || t('passwordReset.successBody')}</p>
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
                          value={forgotPhone}
                          onChange={(e) => setForgotPhone(e.target.value.replace(/\D/g, '').slice(0, 10))}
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
                        value={forgotMembershipId}
                        onChange={(e) => setForgotMembershipId(e.target.value)}
                      />
                    </div>
                    <button type="submit" disabled={forgotSubmitting} className="btn-primary w-full">
                      <FaKey />
                      {forgotSubmitting ? t('passwordReset.submitting') : t('passwordReset.submit')}
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={() => { setShowForgot(false); setForgotDone(false); setDirectResetToken(''); setForgotMessage(''); }}
                  className="w-full text-xs font-semibold text-slate-500 hover:text-emerald-900"
                >
                  <FaArrowLeft className="mr-1 inline" /> {t('passwordReset.backToLogin')}
                </button>
              </form>
            )
          ) : (
            <form onSubmit={login} className="space-y-4">
              <div className="grid grid-cols-2 gap-2 rounded-xl bg-slate-100 p-1">
                <button
                  type="button"
                  onClick={() => setIsMemberId(false)}
                  className={`rounded-lg py-2 text-xs font-bold transition ${
                    !isMemberId ? 'bg-emerald-900 text-white shadow' : 'text-slate-500'
                  }`}
                >
                  <FaMobileAlt className="mr-1 inline" /> {t('passwordReset.phoneTab')}
                </button>
                <button
                  type="button"
                  onClick={() => setIsMemberId(true)}
                  className={`rounded-lg py-2 text-xs font-bold transition ${
                    isMemberId ? 'bg-emerald-900 text-white shadow' : 'text-slate-500'
                  }`}
                >
                  <FaIdCardAlt className="mr-1 inline" /> {t('passwordReset.membershipIdTab')}
                </button>
              </div>

              <div className="flex gap-2">
                {!isMemberId && (
                  <span className="input !w-16 text-center text-emerald-900">+91</span>
                )}
                <input
                  className="input"
                  placeholder={isMemberId ? 'e.g. ALC-001' : '98765 43210'}
                  inputMode={isMemberId ? 'text' : 'numeric'}
                  autoCapitalize="none"
                  autoComplete="username"
                  value={identifier}
                  onChange={(e) =>
                    setIdentifier(
                      isMemberId ? e.target.value : e.target.value.replace(/\D/g, '').slice(0, 10)
                    )
                  }
                />
              </div>

              <PasswordInput
                label={t('passwordReset.password')}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="current-password"
                hint={t('passwordReset.passwordHint')}
              />

              <button type="submit" disabled={submitting} className="btn-primary w-full">
                <FaUserLock />
                {submitting ? t('passwordReset.signingIn') : t('passwordReset.login')}
              </button>

              <button
                type="button"
                onClick={() => {
                  setShowForgot(true);
                  setForgotDone(false);
                  setForgotMessage('');
                  setDirectResetToken('');
                  setForgotPhone(!isMemberId ? identifier : '');
                }}
                className="w-full text-xs font-semibold text-emerald-800 hover:text-emerald-950 hover:underline"
              >
                {t('passwordReset.forgot')}
              </button>
            </form>
          )}
        </motion.div>
      </div>
    </div>
  );
}
