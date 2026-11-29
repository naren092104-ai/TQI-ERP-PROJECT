import React, { useEffect, useRef, useState } from 'react';
import { UserRole } from '../types';
import { apiUrl } from '../utils/api';
import { TqiLogo } from './TqiLogo';
import {
  Icon,
  type IconName,
  Mail,
  Lock,
  Eye,
  EyeOff,
  KeyRound,
  ArrowRight,
  Clock,
  RefreshCw,
  ShieldCheck,
  AlertCircle,
  CheckCircle2,
  X,
  Hash,
} from './ui/icons';

export interface AuthSession {
  token?: string;
  id: string;
  name: string;
  email: string;
  phone?: string;
  role: UserRole;
  clusterId: string;
  clusterName: string;
  designation: string;
  avatarText: string;
  mustChangePassword?: boolean;
}

interface LoginPageProps {
  onLoginSuccess: (session: AuthSession) => void;
}

const MobileBrandStrip: React.FC = () => (
  <div className="tqi-login-mobile-strip" aria-hidden>
    <TqiLogo size={36} />
    <div>
      <div className="tqi-login-mobile-strip-name">Talent Quest for India</div>
      <div className="tqi-login-mobile-strip-meta">Academic ERP</div>
    </div>
  </div>
);

const CardBrandMark: React.FC = () => (
  <div className="tqi-login-card-brand">
    <TqiLogo size={32} />
    <div>
      <div className="tqi-login-card-brand-name">Talent Quest for India</div>
      <div className="tqi-login-card-brand-meta">Academic ERP</div>
    </div>
  </div>
);

const TqiLoadingMark: React.FC = () => (
  <span className="tqi-branded-loader" role="status" aria-label="Loading">
    <TqiLogo size={13} />
  </span>
);

const normalizeUserRole = (role?: string): UserRole => {
  const normalized = String(role || '').trim().toLowerCase();
  if (normalized === 'super_admin' || normalized === 'super admin') return 'Super Admin';
  if (normalized === 'cluster_admin' || normalized === 'cluster admin') return 'Cluster Admin';
  return 'Super Admin';
};

export const LoginPage: React.FC<LoginPageProps> = ({ onLoginSuccess }) => {
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [otp, setOtp] = useState('');
  const [otpStep, setOtpStep] = useState<'email' | 'sent' | 'verify'>('email');
  const [otpResendCooldown, setOtpResendCooldown] = useState(0);
  const [otpExpiresIn, setOtpExpiresIn] = useState(0);
  const otpInputRefs = useRef<Array<HTMLInputElement | null>>([]);
  const [activeMethod, setActiveMethod] = useState<'password' | 'otp'>('password');
  const [showPassword, setShowPassword] = useState(false);
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [rememberMe, setRememberMe] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [errorRequestId, setErrorRequestId] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [pendingSession, setPendingSession] = useState<AuthSession | null>(null);
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showForgotModal, setShowForgotModal] = useState(false);
  const [forgotEmail, setForgotEmail] = useState('');
  const [forgotStatus, setForgotStatus] = useState<'idle' | 'sending' | 'sent' | 'error'>('idle');
  const [forgotStep, setForgotStep] = useState<'email' | 'otp' | 'complete'>('email');
  const [forgotOtp, setForgotOtp] = useState('');
  const [forgotNewPassword, setForgotNewPassword] = useState('');
  const [forgotConfirmPassword, setForgotConfirmPassword] = useState('');
  const [forgotNotice, setForgotNotice] = useState('');
  const [forgotError, setForgotError] = useState<string | null>(null);
  const [resetToken] = useState(() => new URLSearchParams(window.location.search).get('token') || '');

  useEffect(() => {
    if (activeMethod !== 'otp' || otpStep === 'email') return;
    const timer = window.setInterval(() => {
      setOtpResendCooldown((seconds) => Math.max(0, seconds - 1));
      setOtpExpiresIn((seconds) => Math.max(0, seconds - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [activeMethod, otpStep]);

  useEffect(() => {
    if (activeMethod === 'otp' && otpStep === 'verify' && otpExpiresIn > 0) {
      otpInputRefs.current[0]?.focus();
    }
  }, [activeMethod, otpStep, otpExpiresIn > 0]);

  const openForgot = () => {
    setForgotEmail(identifier);
    setForgotStatus('idle');
    setForgotStep('email');
    setForgotOtp('');
    setForgotNewPassword('');
    setForgotConfirmPassword('');
    setForgotNotice('');
    setForgotError(null);
    setShowForgotModal(true);
  };

  const closeForgot = () => {
    if (forgotStatus === 'sending') return;
    setShowForgotModal(false);
    setForgotStatus('idle');
    setForgotStep('email');
    setForgotOtp('');
    setForgotNewPassword('');
    setForgotConfirmPassword('');
    setForgotNotice('');
    setForgotError(null);
  };

  const handleForgotSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const email = forgotEmail.trim().toLowerCase();
    if (!email) { setForgotError('Please enter your work email.'); return; }
    if (forgotStep === 'otp') {
      if (!/^\d{6}$/.test(forgotOtp)) { setForgotError('Enter the 6-digit code from your email.'); return; }
      if (!passwordStrong(forgotNewPassword)) { setForgotError('Use 8+ characters with uppercase, lowercase, a number, and a special character.'); return; }
      if (forgotNewPassword !== forgotConfirmPassword) { setForgotError('Passwords do not match.'); return; }
    }
    setForgotStatus('sending');
    setForgotError(null);
    setForgotNotice('');
    try {
      const requestingCode = forgotStep === 'email';
      const response = await fetch(apiUrl(requestingCode ? '/api/auth/forgot-password' : '/api/auth/reset-password'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(requestingCode
          ? { email }
          : { email, otp: forgotOtp, newPassword: forgotNewPassword }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data?.success) {
        setForgotError(data?.error || (requestingCode ? 'Unable to send a verification code. Please try again.' : 'Unable to reset your password. Please try again.'));
        setForgotStatus('error');
        return;
      }
      if (requestingCode) {
        setForgotStep('otp');
        setForgotNotice('If your account is registered, a 6-digit code was sent. It expires in 5 minutes.');
        setForgotStatus('idle');
      } else {
        setForgotStep('complete');
        setForgotNotice(data.confirmationEmailSent === false
          ? 'Your password was reset. The confirmation email could not be sent; contact your administrator if you did not make this change.'
          : 'Your password was reset. You can now sign in with your new password.');
        setForgotStatus('sent');
      }
    } catch {
      setForgotError('Unable to reach the server. Please check your connection and try again.');
      setForgotStatus('error');
    }
  };

  const handleForgotResend = async () => {
    const email = forgotEmail.trim().toLowerCase();
    setForgotStatus('sending');
    setForgotError(null);
    try {
      const response = await fetch(apiUrl('/api/auth/forgot-password'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data?.success) throw new Error(data?.error || 'Unable to request another code.');
      setForgotNotice('If your account is registered, a code will be sent when the resend cooldown allows it.');
      setForgotStatus('idle');
    } catch (error: any) {
      setForgotError(error?.message || 'Unable to request another code.');
      setForgotStatus('error');
    }
  };

  const updateOtpDigit = (index: number, rawValue: string) => {
    const digit = rawValue.replace(/\D/g, '').slice(-1);
    const digits = otp.padEnd(6, ' ').split('');
    digits[index] = digit || ' ';
    setOtp(digits.join(''));
    setErrorMessage(null);
    if (digit && index < 5) otpInputRefs.current[index + 1]?.focus();
  };

  const pasteOtp = (event: React.ClipboardEvent<HTMLInputElement>) => {
    const pasted = event.clipboardData.getData('text').replace(/\D/g, '').slice(0, 6);
    if (!pasted) return;
    event.preventDefault();
    setOtp(pasted.padEnd(6, ' '));
    setErrorMessage(null);
    otpInputRefs.current[Math.min(pasted.length, 5)]?.focus();
  };

  const navigateOtpInput = (event: React.KeyboardEvent<HTMLInputElement>, index: number) => {
    if (event.key === 'ArrowLeft' && index > 0) {
      event.preventDefault();
      otpInputRefs.current[index - 1]?.focus();
    } else if (event.key === 'ArrowRight' && index < 5) {
      event.preventDefault();
      otpInputRefs.current[index + 1]?.focus();
    } else if (event.key === 'Backspace' && (!otp[index] || otp[index] === ' ') && index > 0) {
      event.preventDefault();
      updateOtpDigit(index - 1, '');
      otpInputRefs.current[index - 1]?.focus();
    }
  };

  const handleLoginOtpResend = async () => {
    setIsLoading(true);
    setErrorMessage(null);
    setErrorRequestId('');
    try {
      const response = await fetch(apiUrl('/api/auth/request-otp'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: identifier.trim().toLowerCase() }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data?.success) {
        setErrorMessage(data?.error || 'Unable to request a verification code. Please wait and try again.');
        setErrorRequestId(String(data?.requestId || ''));
        if (data?.code === 'OTP_RESEND_COOLDOWN' && Number(data.retryAfterSeconds) > 0) {
          setOtpResendCooldown(Number(data.retryAfterSeconds));
        }
        return;
      }
      setOtp('');
      setOtpStep('sent');
      setOtpResendCooldown(60);
      setOtpExpiresIn(Number(data.expiresInSeconds) || 600);
    } catch {
      setErrorMessage('Unable to reach the authentication server. Please check your connection and try again.');
    } finally {
      setIsLoading(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    setErrorRequestId('');

    const cleanId = identifier.trim();
    const cleanPass = password.trim();

    if (!cleanId) { setErrorMessage('Please enter your work email.'); return; }
    if (activeMethod === 'password' && !cleanPass) { setErrorMessage('Please enter your account password.'); return; }
    if (activeMethod === 'otp' && otpStep === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanId)) {
      setErrorMessage('Please enter a valid work email address.');
      return;
    }
    if (activeMethod === 'otp' && otpStep === 'verify' && otpExpiresIn <= 0) {
      setErrorMessage('This verification code has expired. Request a new code to continue.');
      return;
    }
    if (activeMethod === 'otp' && otpStep === 'verify' && !/^\d{6}$/.test(otp)) { setErrorMessage('Please enter the 6-digit verification code.'); return; }
    if (activeMethod === 'otp' && otpStep === 'sent') return;

    setIsLoading(true);
    try {
      const passwordOnlyLogin = activeMethod === 'password';
      const endpoint = passwordOnlyLogin ? '/api/auth/login' : (otpStep === 'verify' ? '/api/auth/login' : '/api/auth/request-otp');
      const response = await fetch(apiUrl(endpoint), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: cleanId,
          ...(passwordOnlyLogin ? { password: cleanPass } : {}),
          ...(!passwordOnlyLogin && otpStep === 'verify' ? { otp: otp.trim() } : {})
        }),
      });

      let data: any = null;
      try {
        data = await response.json();
      } catch {
        data = null;
      }
      if (!response.ok || !data?.success) {
        setErrorMessage(data?.error || 'Invalid email or password. Please try again.');
        setErrorRequestId(String(data?.requestId || ''));
        setIsLoading(false);
        return;
      }

      if (!passwordOnlyLogin && otpStep === 'email') {
        setOtpStep('sent');
        setOtp('');
        setOtpResendCooldown(60);
        setOtpExpiresIn(Number(data.expiresInSeconds) || 600);
        setIsLoading(false);
        return;
      }

      const user = data.user;
      const session: AuthSession = {
        token: data.token,
        id: user.id,
        name: user.name,
        email: user.email,
        role: normalizeUserRole(user.role),
        clusterId: user.clusterId || 'all',
        clusterName: user.clusterName || 'All Clusters',
        designation: user.role === 'Super Admin' ? 'Statewide Super Admin' : 'Cluster Admin (College SPOC)',
        avatarText: (user.name || 'U').split(' ').map((part: string) => part[0]).slice(0, 2).join('').toUpperCase(),
        mustChangePassword: Boolean(data.mustChangePassword || user.mustChangePassword),
      };

      if (session.mustChangePassword) setPendingSession(session);
      else onLoginSuccess(session);
      setIsLoading(false);
    } catch (err) {
      setErrorMessage('Unable to reach the authentication server. Please check your connection and try again.');
      setIsLoading(false);
    }
  };

  const handlePasswordChange = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    if (!passwordStrong(newPassword)) { setErrorMessage('Use 8+ characters with uppercase, lowercase, a number, and a special character.'); return; }
    if (newPassword !== confirmPassword) { setErrorMessage('Passwords do not match.'); return; }
    setIsLoading(true);
    try {
      const response = await fetch(apiUrl('/api/auth/change-password'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${pendingSession?.token}` },
        body: JSON.stringify({ newPassword }),
      });
      const data = await response.json();
      if (!response.ok || !data?.success) { setErrorMessage(data?.error || 'Unable to change password.'); setIsLoading(false); return; }
      setPassword('');
      setNewPassword('');
      setConfirmPassword('');
      onLoginSuccess({ ...pendingSession!, mustChangePassword: false });
    } catch {
      // SECURITY: Never advance to the dashboard without backend confirmation.
      // A network failure here previously signed the user in without ever
      // recording the new password. Surface the error and keep them on the
      // onboarding screen so they can retry.
      setErrorMessage('Unable to reach the server. Please check your connection and try again.');
      setIsLoading(false);
    }
  };
  const handleTokenReset = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    if (!passwordStrong(newPassword) || newPassword !== confirmPassword) { setErrorMessage(!passwordStrong(newPassword) ? 'Use 8+ characters with uppercase, lowercase, a number, and a special character.' : 'Passwords do not match.'); return; }
    setIsLoading(true);
    try {
      const response = await fetch(apiUrl('/api/auth/reset-password'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: resetToken, newPassword }) });
      const data = await response.json();
      if (!response.ok || !data?.success) { setErrorMessage(data?.error || 'Unable to reset password.'); setIsLoading(false); return; }
      window.history.replaceState({}, '', window.location.pathname);
      setErrorMessage(data.confirmationEmailSent === false
        ? 'Password reset successfully, but the confirmation email could not be sent. You can now sign in.'
        : 'Password reset successfully. You can now sign in.');
      setNewPassword(''); setConfirmPassword(''); setIsLoading(false);
    } catch { setErrorMessage('Unable to reach the server. Please try again.'); setIsLoading(false); }
  };

  if (resetToken) {
    return <div className="tqi-login-shell"><section className="tqi-login-form-side"><div className="tqi-login-card"><CardBrandMark /><h1 className="tqi-login-h1">Create New Password</h1><p className="tqi-login-sub2">Use a new password for your TQI Cluster Admin account.</p>{errorMessage && <div className="tqi-alert tqi-alert-error" style={{ marginTop: '1rem' }}>{errorMessage}</div>}<form onSubmit={handleTokenReset} style={{ marginTop: '1.25rem' }}><label className="tqi-login-label" htmlFor="reset-new-pass">New password</label><input id="reset-new-pass" type="password" required minLength={8} value={newPassword} onChange={(e) => setNewPassword(e.target.value)} className="tqi-login-input" placeholder="At least 8 characters" /><label className="tqi-login-label" htmlFor="reset-confirm-pass" style={{ marginTop: '0.85rem' }}>Confirm password</label><input id="reset-confirm-pass" type="password" required minLength={8} value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} className="tqi-login-input" placeholder="Re-enter your password" /><button type="submit" disabled={isLoading} className="tqi-login-primary" style={{ marginTop: '1.25rem' }}>{isLoading ? 'Resetting...' : 'Reset Password'}</button></form></div></section></div>;
  }

  // ============= Onboarding / change-password view =============
  if (pendingSession) {
    return (
      <div className="tqi-login-shell">
        <section className="tqi-login-form-side">
          <MobileBrandStrip />
          <div className="tqi-login-card">
            <CardBrandMark />
            <span className="tqi-login-kicker" style={{ background: 'var(--brand-light)', color: 'var(--brand)', borderColor: 'transparent' }}>
              <KeyRound size={12} weight="light" /> First-time onboarding
            </span>
            <h1 className="tqi-login-h1" style={{ marginTop: '0.85rem' }}>
              Set your new password
            </h1>
            <p className="tqi-login-sub2 tqi-hide-mobile">
              Welcome, <strong style={{ color: 'var(--text)' }}>{pendingSession.name}</strong>. Choose a
              personal password you don't reuse anywhere else.
            </p>

            {errorMessage && (
              <div className="tqi-alert tqi-alert-error" style={{ marginTop: '1rem', marginBottom: 0 }}>
                <AlertCircle size={14} weight="light" className="shrink-0" />
                <span>{errorMessage}</span>
              </div>
            )}

            <form onSubmit={handlePasswordChange} style={{ marginTop: '1.25rem' }}>
              <div style={{ marginBottom: '0.85rem' }}>
                <label className="tqi-login-label" htmlFor="new-pass">New password</label>
                <div className="tqi-login-input-wrap">
                  <Lock size={16} weight="light" className="tqi-login-input-icon" />
                  <input
                    id="new-pass"
                    type={showNewPassword ? 'text' : 'password'}
                    required
                    autoComplete="new-password"
                    value={newPassword}
                    minLength={8}
                    onChange={(e) => { setNewPassword(e.target.value); setErrorMessage(null); }}
                    placeholder="At least 8 characters"
                    className="tqi-login-input"
                  />
                  <button
                    type="button"
                    onClick={() => setShowNewPassword((value) => !value)}
                    className="tqi-login-input-action"
                    aria-label={showNewPassword ? 'Hide password' : 'Show password'}
                  >
                    {showNewPassword ? <EyeOff size={16} weight="light" /> : <Eye size={16} weight="light" />}
                  </button>
                </div>
                <span style={{ fontSize: '0.6875rem', color: 'var(--text-muted)', marginTop: '0.3rem', display: 'block' }}>
                  Minimum 8 characters, uppercase, lowercase, number, and special character.
                </span>
              </div>

              <div style={{ marginBottom: '1.25rem' }}>
                <label className="tqi-login-label" htmlFor="confirm-pass">Confirm new password</label>
                <div className="tqi-login-input-wrap">
                  <Lock size={16} weight="light" className="tqi-login-input-icon" />
                  <input
                    id="confirm-pass"
                    type={showConfirmPassword ? 'text' : 'password'}
                    required
                    autoComplete="new-password"
                    value={confirmPassword}
                    minLength={8}
                    onChange={(e) => { setConfirmPassword(e.target.value); setErrorMessage(null); }}
                    placeholder="Re-enter the same password"
                    className="tqi-login-input"
                  />
                  <button
                    type="button"
                    onClick={() => setShowConfirmPassword((value) => !value)}
                    className="tqi-login-input-action"
                    aria-label={showConfirmPassword ? 'Hide password' : 'Show password'}
                  >
                    {showConfirmPassword ? <EyeOff size={16} weight="light" /> : <Eye size={16} weight="light" />}
                  </button>
                </div>
              </div>

              <button
                type="submit"
                disabled={isLoading || !passwordStrong(newPassword) || newPassword !== confirmPassword}
                className="tqi-login-primary"
              >
                {isLoading ? <TqiLoadingMark /> : null}
                <span>{isLoading ? 'Saving…' : 'Save and enter ERP'}</span>
                <ArrowRight size={16} weight="light" />
              </button>
            </form>
          </div>
        </section>
      </div>
    );
  }

  // ============= Default sign-in view =============
  return (
    <div className="tqi-login-shell">
      <section className="tqi-login-form-side">
        <MobileBrandStrip />
        <div className="tqi-login-card tqi-rise">
          <CardBrandMark />
          {activeMethod === 'password' ? (
            <>
              <h1 className="tqi-login-h1">Welcome back</h1>
              <p className="tqi-login-sub2">Sign in to your Talent Quest workspace.</p>
            </>
          ) : null}

          {activeMethod === 'password' && errorMessage && (
            <div className="tqi-alert tqi-alert-error" style={{ marginTop: '1rem', marginBottom: 0 }}>
              <AlertCircle size={14} weight="light" className="shrink-0" />
              <span>{errorMessage}</span>
            </div>
          )}

          {/* Method toggle: Password / OTP */}
          <div className="tqi-login-method" style={{ marginTop: '1.1rem' }} role="tablist" aria-label="Sign-in method">
            <button
              type="button"
              className="tqi-login-method-btn"
              data-active={activeMethod === 'password'}
              onClick={() => { setActiveMethod('password'); setOtpStep('email'); setOtp(''); setOtpResendCooldown(0); setOtpExpiresIn(0); setErrorMessage(null); }}
              role="tab"
              aria-selected={activeMethod === 'password'}
            >
              <Lock size={13} weight="light" /> Password Login
            </button>
            <button
              type="button"
              className="tqi-login-method-btn"
              data-active={activeMethod === 'otp'}
              onClick={() => { setActiveMethod('otp'); setOtpStep('email'); setOtp(''); setOtpExpiresIn(0); setOtpResendCooldown(0); setErrorMessage(null); }}
              role="tab"
              aria-selected={activeMethod === 'otp'}
            >
              <Hash size={13} weight="light" /> OTP Login
            </button>
          </div>

          {activeMethod === 'otp' ? (
            <>
              {errorMessage && (
                <div className="tqi-alert tqi-alert-error" style={{ marginTop: '1rem', marginBottom: 0 }} role="alert">
                  <AlertCircle size={14} weight="light" className="shrink-0" />
                  <span>
                    {errorMessage}
                    {errorRequestId && <small className="tqi-login-error-reference">Reference: {errorRequestId}</small>}
                  </span>
                </div>
              )}

              {otpStep === 'email' && (
                <form onSubmit={handleSubmit} autoComplete="off" className="tqi-otp-step tqi-otp-step-email">
                  <div className="tqi-otp-step-indicator"><span data-active="true">1</span><i /><span>2</span><i /><span>3</span></div>
                  <h2 className="tqi-otp-title">Welcome to TQI ERP</h2>
                  <p className="tqi-otp-description">Sign in securely with a one-time email code.</p>
                  <label className="tqi-login-label" htmlFor="login-email">Work Email Address</label>
                  <div className="tqi-login-input-wrap">
                    <Mail size={16} weight="light" className="tqi-login-input-icon" />
                    <input
                      id="login-email"
                      type="email"
                      required
                      autoComplete="email"
                      value={identifier}
                      onChange={(event) => { setIdentifier(event.target.value); setErrorMessage(null); }}
                      placeholder="name@college.org"
                      className="tqi-login-input"
                    />
                  </div>
                  <button type="submit" disabled={isLoading} className="tqi-login-primary tqi-otp-submit">
                    {isLoading ? <><TqiLoadingMark /><span>Sending OTP…</span></> : <><span>Send OTP</span><ArrowRight size={16} weight="light" /></>}
                  </button>
                  <p className="tqi-otp-security-note"><ShieldCheck size={15} weight="light" /> Secure, one-time verification · 10-minute validity</p>
                </form>
              )}

              {otpStep === 'sent' && (
                <div className="tqi-otp-step tqi-otp-step-sent" role="status" aria-live="polite">
                  <div className="tqi-otp-success-icon"><CheckCircle2 size={38} weight="fill" /></div>
                  <div className="tqi-otp-step-indicator"><span data-complete="true"><CheckCircle2 size={14} weight="fill" /></span><i /><span data-active="true">2</span><i /><span>3</span></div>
                  <h2 className="tqi-otp-title">OTP Sent Successfully!</h2>
                  <p className="tqi-otp-description">We’ve sent a verification code to your registered email.</p>
                  <div className="tqi-otp-address"><Mail size={16} weight="light" /><span>{identifier.trim()}</span></div>
                  <p className="tqi-otp-expiry-note"><Clock size={16} weight="light" /> Valid for <strong>{Math.floor(otpExpiresIn / 60)}:{String(otpExpiresIn % 60).padStart(2, '0')}</strong></p>
                  <button type="button" className="tqi-login-primary tqi-otp-submit" onClick={() => { setErrorMessage(null); setOtpStep('verify'); }}>
                    <span>Continue to Verify OTP</span><ArrowRight size={16} weight="light" />
                  </button>
                  <button type="button" className="tqi-login-link tqi-otp-resend" disabled={isLoading || otpResendCooldown > 0} onClick={() => void handleLoginOtpResend()}>
                    <RefreshCw size={14} weight="light" />
                    {isLoading ? 'Sending…' : otpResendCooldown > 0 ? `Resend OTP in ${otpResendCooldown}s` : 'Resend OTP'}
                  </button>
                  <button type="button" className="tqi-login-link tqi-otp-back" onClick={() => { setOtpStep('email'); setOtp(''); setOtpExpiresIn(0); setOtpResendCooldown(0); setErrorMessage(null); }}>
                    Change email address
                  </button>
                </div>
              )}

              {otpStep === 'verify' && (
                <form onSubmit={handleSubmit} autoComplete="one-time-code" className="tqi-otp-step tqi-otp-step-verify">
                  <div className="tqi-otp-step-indicator"><span data-complete="true"><CheckCircle2 size={14} weight="fill" /></span><i /><span data-complete="true"><CheckCircle2 size={14} weight="fill" /></span><i /><span data-active="true">3</span></div>
                  <h2 className="tqi-otp-title">Verify OTP</h2>
                  <p className="tqi-otp-description">Enter the six-digit code sent to</p>
                  <div className="tqi-otp-address"><Mail size={16} weight="light" /><span>{identifier.trim()}</span></div>
                  <div className="tqi-otp-verify-heading">
                    <label className="tqi-login-label" htmlFor="login-otp-0">Enter OTP</label>
                    <span className={`tqi-otp-countdown${otpExpiresIn < 60 ? ' is-expiring' : ''}`} role="timer" aria-label="OTP expiry countdown">
                      <Clock size={15} weight="light" /> {Math.floor(otpExpiresIn / 60)}:{String(otpExpiresIn % 60).padStart(2, '0')} remaining
                    </span>
                  </div>
                  <div className="tqi-otp-digit-row" role="group" aria-label="Six-digit verification code">
                    {Array.from({ length: 6 }, (_, index) => (
                      <input
                        key={index}
                        ref={(element) => { otpInputRefs.current[index] = element; }}
                        id={`login-otp-${index}`}
                        type="text"
                        inputMode="numeric"
                        autoComplete={index === 0 ? 'one-time-code' : 'off'}
                        aria-label={`OTP digit ${index + 1}`}
                        maxLength={1}
                        value={otp[index] === ' ' ? '' : otp[index] || ''}
                        disabled={isLoading || otpExpiresIn <= 0}
                        onChange={(event) => updateOtpDigit(index, event.target.value)}
                        onPaste={pasteOtp}
                        onKeyDown={(event) => navigateOtpInput(event, index)}
                        className="tqi-otp-digit"
                      />
                    ))}
                  </div>
                  {otpExpiresIn <= 0 && <p className="tqi-otp-expired" role="alert">This code expired. Resend a new OTP to continue.</p>}
                  <button type="submit" disabled={isLoading || otpExpiresIn <= 0 || otp.trim().length !== 6} className="tqi-login-primary tqi-otp-submit">
                    {isLoading ? <><TqiLoadingMark /><span>Verifying…</span></> : <><span>Verify &amp; Sign In</span><ArrowRight size={16} weight="light" /></>}
                  </button>
                  <button type="button" className="tqi-login-link tqi-otp-resend" disabled={isLoading || otpResendCooldown > 0} onClick={() => void handleLoginOtpResend()}>
                    <RefreshCw size={14} weight="light" />
                    {isLoading ? 'Sending…' : otpResendCooldown > 0 ? `Resend OTP in ${otpResendCooldown}s` : 'Resend OTP'}
                  </button>
                  <button type="button" className="tqi-login-link tqi-otp-back" onClick={() => { setOtpStep('sent'); setOtp(''); setErrorMessage(null); }}>Back</button>
                </form>
              )}
            </>
          ) : (
          <form onSubmit={handleSubmit} autoComplete="off" className="tqi-password-form">
            <div style={{ marginBottom: '0.85rem' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <label className="tqi-login-label" htmlFor="login-email">Work email</label>
              </div>
              <div className="tqi-login-input-wrap">
                <Mail size={16} weight="light" className="tqi-login-input-icon" />
                <input
                  id="login-email"
                  type="email"
                  required
                  autoComplete="off"
                  value={identifier}
                  onChange={(e) => { setIdentifier(e.target.value); setErrorMessage(null); }}
                  placeholder="name@college.org"
                  className="tqi-login-input"
                />
              </div>
            </div>

            <div style={{ marginBottom: '0.85rem' }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <label className="tqi-login-label" htmlFor="login-password" style={{ marginBottom: 0 }}>Password</label>
                  <button
                    type="button"
                    onClick={openForgot}
                    className="tqi-login-link"
                  >
                    Forgot?
                  </button>
                </div>
                <div className="tqi-login-input-wrap" style={{ marginTop: '0.4rem' }}>
                  <Lock size={16} weight="light" className="tqi-login-input-icon" />
                  <input
                    id="login-password"
                    type={showPassword ? 'text' : 'password'}
                    required
                    autoComplete="new-password"
                    value={password}
                    onChange={(e) => { setPassword(e.target.value); setErrorMessage(null); }}
                    placeholder="Enter your password"
                    className="tqi-login-input"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    className="tqi-login-input-action"
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                  >
                    {showPassword ? <EyeOff size={16} weight="light" /> : <Eye size={16} weight="light" />}
                  </button>
                </div>
            </div>
            <label className="tqi-login-checkbox" style={{ margin: '0.4rem 0 1rem' }}>
              <input
                type="checkbox"
                checked={rememberMe}
                onChange={(e) => setRememberMe(e.target.checked)}
              />
              <span className="tqi-hide-mobile">Keep me signed in for 30 days</span>
              <span className="tqi-show-mobile">Remember me</span>
            </label>

            <button
              type="submit"
              disabled={isLoading}
              className="tqi-login-primary"
            >
              {isLoading ? (
                <>
                  <TqiLoadingMark />
                  <span>Signing you in…</span>
                </>
              ) : (
                <>
                  <span>Sign in</span>
                  <ArrowRight size={16} weight="light" />
                </>
              )}
            </button>

            <p className="tqi-login-secondary-text">
              By signing in you agree to the <a href="#terms">Terms</a> and <a href="#privacy">Privacy Policy</a>.
            </p>
          </form>
          )}
        </div>
      </section>

      {/* ============= Forgot password modal ============= */}
      {showForgotModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="tqi-forgot-title"
          className="tqi-modal-mobile-full"
          style={{
            position: 'fixed', inset: 0, zIndex: 9999,
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            background: 'color-mix(in srgb, var(--login-ink) 40%, transparent)',
            backdropFilter: 'blur(8px)',
            padding: '1rem',
          }}
          onMouseDown={(e) => { if (e.target === e.currentTarget) closeForgot(); }}
          onKeyDown={(e) => { if (e.key === 'Escape') closeForgot(); }}
        >
          <div
            className="tqi-login-card tqi-modal-panel"
            style={{ maxWidth: 380, position: 'relative' }}
            onKeyDown={(e) => { if (e.key === 'Escape') closeForgot(); }}
          >
            <header style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', paddingBottom: '0.75rem', borderBottom: '1px solid var(--border)' }}>
              <h2 id="tqi-forgot-title" style={{ fontSize: '0.95rem', fontWeight: 700, color: 'var(--text)', margin: 0 }}>
                Reset password
              </h2>
              <button
                type="button"
                onClick={closeForgot}
                disabled={forgotStatus === 'sending'}
                className="tqi-login-link"
                aria-label="Close reset password dialog"
                style={{ width: 32, height: 32, padding: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}
              >
                <X size={16} weight="light" />
              </button>
            </header>

            {forgotStep === 'complete' ? (
              <div style={{ paddingTop: '1rem', textAlign: 'center' }}>
                <div style={{ width: 56, height: 56, borderRadius: 16, margin: '0 auto 0.75rem', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', background: 'var(--success-bg)', color: 'var(--success)' }}>
                  <CheckCircle2 size={28} weight="light" />
                </div>
                <p style={{ fontSize: '0.875rem', fontWeight: 700, color: 'var(--text)' }}>Password reset complete</p>
                <p style={{ fontSize: '0.75rem', color: 'var(--login-muted)', marginTop: '0.25rem', lineHeight: 1.5 }}>{forgotNotice}</p>
                <button
                  type="button"
                  onClick={closeForgot}
                  className="tqi-login-primary"
                  style={{ marginTop: '1rem' }}
                >
                  <span>Back to sign in</span>
                  <ArrowRight size={16} weight="light" />
                </button>
              </div>
            ) : (
              <form onSubmit={handleForgotSubmit} style={{ marginTop: '1rem' }}>
                <p style={{ fontSize: '0.75rem', color: 'var(--login-muted)', lineHeight: 1.5, marginBottom: '0.75rem' }}>
                  {forgotStep === 'email'
                    ? 'Enter your registered work email. If an account exists, we will send a one-time code valid for 5 minutes.'
                    : `Enter the code sent to ${forgotEmail}, then choose a new password.`}
                </p>
                {forgotStep === 'email' ? (
                  <div style={{ marginBottom: '0.75rem' }}>
                    <label className="tqi-login-label" htmlFor="forgot-email">Work email</label>
                    <div className="tqi-login-input-wrap">
                      <Mail size={16} weight="light" className="tqi-login-input-icon" />
                      <input
                        id="forgot-email"
                        type="email"
                        required
                        autoFocus
                        value={forgotEmail}
                        onChange={(e) => { setForgotEmail(e.target.value); if (forgotError) setForgotError(null); }}
                        className="tqi-login-input"
                        placeholder="name@college.org"
                      />
                    </div>
                  </div>
                ) : (
                  <>
                    <div style={{ marginBottom: '0.75rem' }}>
                      <label className="tqi-login-label" htmlFor="forgot-otp">6-digit verification code</label>
                      <input
                        id="forgot-otp"
                        type="text"
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        maxLength={6}
                        required
                        value={forgotOtp}
                        onChange={(e) => { setForgotOtp(e.target.value.replace(/\D/g, '')); if (forgotError) setForgotError(null); }}
                        className="tqi-login-input tqi-num"
                        placeholder="000000"
                        style={{ textAlign: 'center', letterSpacing: '0.45em', fontWeight: 700 }}
                      />
                    </div>
                    <div style={{ marginBottom: '0.75rem' }}>
                      <label className="tqi-login-label" htmlFor="forgot-new-password">New password</label>
                      <input
                        id="forgot-new-password"
                        type="password"
                        autoComplete="new-password"
                        minLength={8}
                        required
                        value={forgotNewPassword}
                        onChange={(e) => { setForgotNewPassword(e.target.value); if (forgotError) setForgotError(null); }}
                        className="tqi-login-input"
                        placeholder="8+ characters with mixed characters"
                      />
                    </div>
                    <div style={{ marginBottom: '0.75rem' }}>
                      <label className="tqi-login-label" htmlFor="forgot-confirm-password">Confirm new password</label>
                      <input
                        id="forgot-confirm-password"
                        type="password"
                        autoComplete="new-password"
                        minLength={8}
                        required
                        value={forgotConfirmPassword}
                        onChange={(e) => { setForgotConfirmPassword(e.target.value); if (forgotError) setForgotError(null); }}
                        className="tqi-login-input"
                        placeholder="Re-enter your new password"
                      />
                    </div>
                  </>
                )}

                {forgotNotice && !forgotError && (
                  <div className="tqi-alert" style={{ marginBottom: '0.75rem' }}>
                    <span>{forgotNotice}</span>
                  </div>
                )}

                {forgotError && (
                  <div className="tqi-alert tqi-alert-error" style={{ marginBottom: '0.75rem' }}>
                    <AlertCircle size={14} weight="light" className="shrink-0" />
                    <span>{forgotError}</span>
                  </div>
                )}

                <div style={{ display: 'flex', gap: '0.5rem', marginTop: '0.5rem', justifyContent: 'flex-end' }}>
                  <button
                    type="button"
                    onClick={closeForgot}
                    disabled={forgotStatus === 'sending'}
                    className="tqi-btn-ghost tqi-touch"
                    style={{ height: 38, padding: '0 0.875rem' }}
                  >
                    Cancel
                  </button>
                  {forgotStep === 'otp' && (
                    <button
                      type="button"
                      onClick={() => void handleForgotResend()}
                      disabled={forgotStatus === 'sending'}
                      className="tqi-btn-ghost tqi-touch"
                      style={{ height: 38, padding: '0 0.875rem' }}
                    >
                      Resend code
                    </button>
                  )}
                  <button
                    type="submit"
                    disabled={forgotStatus === 'sending'}
                    className="tqi-login-primary"
                    style={{ width: 'auto', height: 38, padding: '0 1.1rem', fontSize: '0.8125rem' }}
                  >
                    {forgotStatus === 'sending' ? (
                      <>
                        <TqiLoadingMark />
                        <span>Sending…</span>
                      </>
                    ) : (
                      <>
                        <span>{forgotStep === 'email' ? 'Send code' : 'Reset password'}</span>
                        <ArrowRight size={14} weight="light" />
                      </>
                    )}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

function passwordStrong(value: string) {
  return value.length >= 8 && /[A-Z]/.test(value) && /[a-z]/.test(value) && /\d/.test(value) && /[^A-Za-z0-9]/.test(value);
}

