import React, { useEffect, useState } from 'react';
import {
  X,
  User,
  Phone,
  Lock,
  LogIn,
  UserPlus,
  AlertCircle,
  CheckCircle,
  Eye,
  EyeOff,
  KeyRound,
  ArrowLeft,
} from 'lucide-react';

export interface AuthUser {
  id: string;
  name: string;
  phone: string;
}

interface AuthModalProps {
  isOpen: boolean;
  onClose: () => void;
  serverUrl: string;
  onAuthSuccess: (user: AuthUser, token: string) => void;
}

const COUNTRY_CODES = [
  { code: '+91', label: 'IN +91' },
  { code: '+1', label: 'US +1' },
  { code: '+44', label: 'UK +44' },
  { code: '+61', label: 'AU +61' },
  { code: '+971', label: 'AE +971' },
  { code: '+65', label: 'SG +65' },
  { code: '+49', label: 'DE +49' },
];

type AuthMode = 'login' | 'signup' | 'forgot';

export const AuthModal: React.FC<AuthModalProps> = ({
  isOpen,
  onClose,
  serverUrl,
  onAuthSuccess,
}) => {
  const [mode, setMode] = useState<AuthMode>('login');
  const [name, setName] = useState('');
  const [countryCode, setCountryCode] = useState('+91');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  // OTP & Forgot Password state
  const [otpSent, setOtpSent] = useState(false);
  const [otpCode, setOtpCode] = useState('');
  const [devOtpHint, setDevOtpHint] = useState<string | null>(null);
  const [newPassword, setNewPassword] = useState('');
  const [showNewPassword, setShowNewPassword] = useState(false);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  // Always clear form fields whenever modal opens or closes (BUG-05)
  useEffect(() => {
    setName('');
    setPhone('');
    setPassword('');
    setShowPassword(false);
    setOtpSent(false);
    setOtpCode('');
    setDevOtpHint(null);
    setNewPassword('');
    setShowNewPassword(false);
    setError(null);
    setSuccess(null);
    if (!isOpen) {
      setMode('login');
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const cleanDigits = (val: string) => val.replace(/\D/g, '').slice(0, 15);
  const fullPhone = `${countryCode}${cleanDigits(phone)}`;

  const validatePhone = () => {
    const digits = cleanDigits(phone);
    if (digits.length < 7 || digits.length > 15) {
      return 'Please enter a valid phone number (7 to 15 digits).';
    }
    return null;
  };

  const validatePassword = (pwd: string) => {
    if (pwd.length < 6 || pwd.length > 100) {
      return 'Password must be 6 to 100 characters long.';
    }
    return null;
  };

  const handleSendOtp = async () => {
    setError(null);
    setSuccess(null);
    const phoneErr = validatePhone();
    if (phoneErr) {
      setError(phoneErr);
      return;
    }
    if (mode === 'signup') {
      if (!name.trim()) {
        setError('Please enter your full name.');
        return;
      }
      const pwdErr = validatePassword(password);
      if (pwdErr) {
        setError(pwdErr);
        return;
      }
    }

    setLoading(true);
    try {
      const otpEndpoint =
        mode === 'forgot' ? '/api/calling/forgot-password' : '/api/calling/send-otp';
      const res = await fetch(`${serverUrl}${otpEndpoint}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: fullPhone, purpose: mode }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Failed to send OTP');
      setOtpSent(true);
      if (data.devOtp || data.otp) {
        setDevOtpHint(String(data.devOtp || data.otp));
      }
      setSuccess(`OTP sent to ${fullPhone}.`);
    } catch (err: any) {
      setError(err.message || 'Could not send OTP.');
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccess(null);

    const phoneErr = validatePhone();
    if (phoneErr) {
      setError(phoneErr);
      return;
    }

    if (mode === 'signup') {
      if (!name.trim()) {
        setError('Full name is required.');
        return;
      }
      const pwdErr = validatePassword(password);
      if (pwdErr) {
        setError(pwdErr);
        return;
      }
      if (!otpSent) {
        await handleSendOtp();
        return;
      }
      if (otpCode.trim().length < 4) {
        setError('Please enter the 6-digit OTP sent to your phone.');
        return;
      }
    } else if (mode === 'login') {
      if (password.length < 6) {
        setError('Please enter your password.');
        return;
      }
    } else if (mode === 'forgot') {
      if (!otpSent) {
        await handleSendOtp();
        return;
      }
      if (otpCode.trim().length < 4) {
        setError('Please enter the 6-digit OTP sent to your phone.');
        return;
      }
      const pwdErr = validatePassword(newPassword);
      if (pwdErr) {
        setError(pwdErr);
        return;
      }
    }

    setLoading(true);
    try {
      if (mode === 'forgot') {
        const res = await fetch(`${serverUrl}/api/calling/reset-password`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            phone: fullPhone,
            otp: otpCode.trim(),
            newPassword,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Password reset failed');
        setSuccess('Password updated! You can now sign in.');
        setTimeout(() => {
          setMode('login');
          setOtpSent(false);
          setOtpCode('');
          setDevOtpHint(null);
          setPassword('');
          setNewPassword('');
          setSuccess(null);
        }, 900);
        return;
      }

      if (mode === 'signup') {
        const verifyRes = await fetch(`${serverUrl}/api/calling/verify-otp`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ phone: fullPhone, otp: otpCode.trim() }),
        });
        if (!verifyRes.ok) {
          const vData = await verifyRes.json().catch(() => ({}));
          throw new Error(vData.error || 'Invalid OTP verification code');
        }
      }

      const endpoint = mode === 'signup' ? '/api/calling/signup' : '/api/calling/login';
      const body =
        mode === 'signup'
          ? { name: name.trim(), phone: fullPhone, password, otp: otpCode.trim() }
          : { phone: fullPhone, password };

      const res = await fetch(`${serverUrl}${endpoint}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || 'Authentication request failed');
      }

      setSuccess(mode === 'signup' ? 'Account created successfully!' : 'Signed in successfully!');
      localStorage.setItem('calling_authToken', data.token);
      localStorage.setItem('calling_currentUser', JSON.stringify(data.user));

      setTimeout(() => {
        onAuthSuccess(data.user, data.token);
        onClose();
      }, 350);
    } catch (err: any) {
      setError(err.message || 'Unable to connect to authentication server');
    } finally {
      setLoading(false);
    }
  };

  const switchMode = (next: AuthMode) => {
    setMode(next);
    setError(null);
    setSuccess(null);
    setOtpSent(false);
    setOtpCode('');
    setDevOtpHint(null);
    setPassword('');
    setNewPassword('');
  };

  return (
    <div className="auth-modal-backdrop" onClick={onClose}>
      <div className="auth-modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="auth-modal-header">
          <div className="auth-modal-title-wrap">
            <h2 className="auth-modal-title">
              {mode === 'login'
                ? 'Sign In'
                : mode === 'signup'
                ? 'Create Account'
                : 'Reset Password'}
            </h2>
            <p className="auth-modal-subtitle">
              {mode === 'login'
                ? 'Sign in to access saved meeting identity and host controls'
                : mode === 'signup'
                ? 'Register your account for GroupCall 50 Web video meetings'
                : 'Verify your phone number with OTP to set a new password'}
            </p>
          </div>
          <button type="button" className="auth-modal-close" onClick={onClose} aria-label="Close">
            <X size={18} />
          </button>
        </div>

        {/* Mode Switcher Tabs */}
        {mode !== 'forgot' ? (
          <div className="auth-modal-tabs">
            <button
              type="button"
              className={`auth-modal-tab ${mode === 'login' ? 'tab-active' : ''}`}
              onClick={() => switchMode('login')}
            >
              <LogIn size={15} />
              <span>Sign In</span>
            </button>
            <button
              type="button"
              className={`auth-modal-tab ${mode === 'signup' ? 'tab-active' : ''}`}
              onClick={() => switchMode('signup')}
            >
              <UserPlus size={15} />
              <span>Sign Up</span>
            </button>
          </div>
        ) : (
          <button
            type="button"
            className="auth-back-link"
            onClick={() => switchMode('login')}
          >
            <ArrowLeft size={14} />
            <span>Back to Sign In</span>
          </button>
        )}

        <form onSubmit={handleSubmit} className="auth-modal-form" autoComplete="off">
          {mode === 'signup' && (
            <div className="auth-field-group">
              <label htmlFor="authName">Full Name</label>
              <div className="auth-field-input-wrap">
                <User size={16} className="auth-field-icon" />
                <input
                  id="authName"
                  type="text"
                  placeholder="Enter your full name"
                  value={name}
                  maxLength={40}
                  onChange={(e) => setName(e.target.value)}
                  required
                  autoComplete="off"
                />
              </div>
            </div>
          )}

          <div className="auth-field-group">
            <label htmlFor="authPhone">Phone Number</label>
            <div className="auth-phone-row">
              <select
                aria-label="Country code"
                className="auth-country-select"
                value={countryCode}
                onChange={(e) => setCountryCode(e.target.value)}
                disabled={otpSent}
              >
                {COUNTRY_CODES.map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.label}
                  </option>
                ))}
              </select>
              <div className="auth-field-input-wrap" style={{ flex: 1 }}>
                <Phone size={16} className="auth-field-icon" />
                <input
                  id="authPhone"
                  type="tel"
                  inputMode="numeric"
                  placeholder="9876543210"
                  value={phone}
                  maxLength={15}
                  onChange={(e) => setPhone(cleanDigits(e.target.value))}
                  disabled={otpSent}
                  required
                  autoComplete="off"
                />
              </div>
            </div>
          </div>

          {mode !== 'forgot' && (
            <div className="auth-field-group">
              <div className="auth-label-row">
                <label htmlFor="authPassword">Password</label>
                {mode === 'login' && (
                  <button
                    type="button"
                    className="auth-forgot-link"
                    onClick={() => switchMode('forgot')}
                  >
                    Forgot password?
                  </button>
                )}
              </div>
              <div className="auth-field-input-wrap">
                <Lock size={16} className="auth-field-icon" />
                <input
                  id="authPassword"
                  type={showPassword ? 'text' : 'password'}
                  placeholder="••••••••"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                  autoComplete="new-password"
                />
                <button
                  type="button"
                  className="auth-eye-btn"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                >
                  {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
              {mode === 'signup' && (
                <span className="auth-password-hint">
                  At least 8 characters with letters and numbers
                </span>
              )}
            </div>
          )}

          {(mode === 'signup' || mode === 'forgot') && otpSent && (
            <>
              <div className="auth-field-group">
                <label htmlFor="authOtp">OTP Verification Code</label>
                <div className="auth-field-input-wrap">
                  <KeyRound size={16} className="auth-field-icon" />
                  <input
                    id="authOtp"
                    type="text"
                    inputMode="numeric"
                    placeholder="Enter 6-digit OTP"
                    value={otpCode}
                    maxLength={6}
                    onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, ''))}
                    required
                  />
                </div>
                {devOtpHint && (
                  <span className="auth-password-hint">
                    Verification code: <strong>{devOtpHint}</strong>
                  </span>
                )}
              </div>

              {mode === 'forgot' && (
                <div className="auth-field-group">
                  <label htmlFor="authNewPassword">New Password</label>
                  <div className="auth-field-input-wrap">
                    <Lock size={16} className="auth-field-icon" />
                    <input
                      id="authNewPassword"
                      type={showNewPassword ? 'text' : 'password'}
                      placeholder="At least 8 chars (letters + numbers)"
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      required
                      autoComplete="new-password"
                    />
                    <button
                      type="button"
                      className="auth-eye-btn"
                      onClick={() => setShowNewPassword((v) => !v)}
                      aria-label={showNewPassword ? 'Hide password' : 'Show password'}
                    >
                      {showNewPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                    </button>
                  </div>
                </div>
              )}
            </>
          )}

          {error && (
            <div className="auth-feedback-alert feedback-error">
              <AlertCircle size={15} />
              <span>{error}</span>
            </div>
          )}

          {success && (
            <div className="auth-feedback-alert feedback-success">
              <CheckCircle size={15} />
              <span>{success}</span>
            </div>
          )}

          <button type="submit" className="auth-modal-submit" disabled={loading}>
            <span>
              {loading
                ? 'Connecting...'
                : mode === 'signup'
                ? otpSent
                  ? 'Verify OTP & Create Account'
                  : 'Send Verification OTP'
                : mode === 'forgot'
                ? otpSent
                  ? 'Verify OTP & Reset Password'
                  : 'Send Reset OTP'
                : 'Sign In to Account'}
            </span>
          </button>
        </form>
      </div>
    </div>
  );
};
