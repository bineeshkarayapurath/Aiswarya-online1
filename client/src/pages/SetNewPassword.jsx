import { useState } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import { FaKey, FaLock } from 'react-icons/fa';
import api from '../api/client';
import { useAuth } from '../context/AuthContext';
import { useLocale } from '../context/LocaleContext';
import PasswordInput from '../components/PasswordInput';
import { validatePassword, scorePassword, STRENGTH_LABELS, STRENGTH_TONES } from '../lib/password';
import { isAuthorityUser, dashboardPath } from '../lib/permissions';

export default function SetNewPassword() {
  const { user, token, setAuth } = useAuth();
  const { t } = useLocale();
  const navigate = useNavigate();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [saving, setSaving] = useState(false);

  if (!token || !user) return <Navigate to="/member-login" replace />;

  const score = scorePassword(newPassword);

  const onSubmit = async (e) => {
    e.preventDefault();
    const problem = validatePassword(newPassword);
    if (problem) return toast.error(problem);
    if (newPassword !== confirmPassword) return toast.error(t('passwordReset.mismatch'));
    if (currentPassword === newPassword) return toast.error(t('passwordReset.mustDiffer'));

    setSaving(true);
    try {
      const { data } = await api.post('/auth/change-password', {
        currentPassword,
        newPassword,
        confirmPassword,
      });
      if (data.token && data.user) {
        setAuth(data.token, data.user);
      }
      toast.success(data.message || t('passwordReset.updated'));
      const nextUser = data.user || user;
      navigate(isAuthorityUser(nextUser) ? dashboardPath(nextUser) : '/member/dashboard', { replace: true });
    } catch (err) {
      toast.error(err.response?.data?.message || t('passwordReset.updateFailed'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="mx-auto max-w-md px-4 py-16">
      <div className="card p-8">
        <div className="mb-6 text-center">
          <div className="mx-auto mb-3 flex h-14 w-14 items-center justify-center rounded-2xl bg-emerald-900 text-2xl text-gold-300 shadow-lg">
            <FaKey />
          </div>
          <h1 className="text-2xl font-extrabold text-emerald-900">{t('passwordReset.setNewTitle')}</h1>
          <p className="mt-1 text-sm text-slate-500">
            {user.mustChangePassword
              ? t('passwordReset.setNewSubtitle')
              : t('passwordReset.updatePasswordSubtitle')}
          </p>
        </div>

        <form onSubmit={onSubmit} className="space-y-4">
          <PasswordInput
            label={t('passwordReset.currentPassword')}
            icon={<FaLock className="text-xs" />}
            value={currentPassword}
            onChange={(e) => setCurrentPassword(e.target.value)}
            autoComplete="current-password"
          />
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
          <button type="submit" disabled={saving} className="btn-primary w-full">
            {saving ? t('passwordReset.saving') : t('passwordReset.save')}
          </button>
        </form>
      </div>
    </div>
  );
}
