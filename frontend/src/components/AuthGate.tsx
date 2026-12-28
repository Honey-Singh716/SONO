import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { AudioLines, ArrowRight, ChevronLeft, Eye, EyeOff, Lock, User } from 'lucide-react';
import {
  checkPhoneExists,
  currentAuthUser,
  getRecentPhones,
  isValidPhone,
  loginProfile,
  normalizePhone,
  registerProfile,
  restoreSession,
} from '../auth/profiles';
import type { AuthUser } from '../types';

type Mode = 'login' | 'signup';
type Step = 'phone' | 'pin-new' | 'pin-login';

export default function AuthGate({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(() => currentAuthUser());
  const [checkingSession, setCheckingSession] = useState(() => !currentAuthUser());
  const [mode, setMode] = useState<Mode>('login');
  const [step, setStep] = useState<Step>('phone');
  const [phone, setPhone] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [pin, setPin] = useState('');
  const [pin2, setPin2] = useState('');
  const [showPin, setShowPin] = useState(false);
  const [showPin2, setShowPin2] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [recentPhones, setRecentPhones] = useState<string[]>(() => getRecentPhones());

  useEffect(() => {
    let active = true;
    void restoreSession().then((restored) => {
      if (!active) return;
      setUser(restored);
      setRecentPhones(getRecentPhones());
      setCheckingSession(false);
    });
    const onAuth = () => {
      setUser(currentAuthUser());
      setRecentPhones(getRecentPhones());
    };
    const onSessionExpired = () => {
      // Re-verify against the server: only drop to the login screen when the
      // session is genuinely gone (covers spurious 401s too).
      void restoreSession().then((restored) => {
        setUser(restored);
        setRecentPhones(getRecentPhones());
      });
    };
    window.addEventListener('sw:authchange', onAuth);
    window.addEventListener('sw:sessionexpired', onSessionExpired);
    return () => {
      active = false;
      window.removeEventListener('sw:authchange', onAuth);
      window.removeEventListener('sw:sessionexpired', onSessionExpired);
    };
  }, []);

  if (checkingSession) {
    return (
      <div className="auth-screen">
        <div className="auth-card auth-loading">
          <div className="auth-brand">
            <span className="auth-mark" aria-hidden="true">
              <AudioLines size={24} strokeWidth={2.2} />
            </span>
            <span className="auth-logo">Songwrap</span>
            <span className="auth-tag">Restoring your listening session…</span>
          </div>
        </div>
      </div>
    );
  }

  if (user) return <>{children}</>;

  const normalized = normalizePhone(phone);

  const switchMode = (nextMode: Mode) => {
    setMode(nextMode);
    setStep('phone');
    setError('');
    setPin('');
    setPin2('');
    setShowPin(false);
    setShowPin2(false);
  };

  const submitPhone = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setError('');
    if (!isValidPhone(normalized)) {
      setError('Enter a valid phone number (8–15 digits, optional +).');
      return;
    }
    setBusy(true);
    try {
      const exists = await checkPhoneExists(normalized);
      setPhone(normalized);
      if (mode === 'signup' && exists) {
        setMode('login');
        setStep('pin-login');
        setError('This number already has an account — enter your PIN to log in.');
      } else {
        setMode(exists ? 'login' : 'signup');
        setStep(exists ? 'pin-login' : 'pin-new');
      }
      setPin('');
      setPin2('');
      setShowPin(false);
      setShowPin2(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reach Songwrap server.');
    } finally {
      setBusy(false);
    }
  };

  const submitPin = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setError('');
    if (!/^\d{4,8}$/.test(pin)) {
      setError('PIN must be 4–8 digits.');
      return;
    }
    if (step === 'pin-new' && pin !== pin2) {
      setError('PINs do not match.');
      return;
    }

    setBusy(true);
    try {
      const signedIn = step === 'pin-login'
        ? await loginProfile(normalized, pin)
        : await registerProfile(normalized, pin, displayName);
      setRecentPhones(getRecentPhones());
      setUser(signedIn);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setBusy(false);
    }
  };

  const pickProfile = (pickedPhone: string) => {
    setMode('login');
    setPhone(pickedPhone);
    setStep('pin-login');
    setPin('');
    setShowPin(false);
    setError('');
  };

  const resetToPhone = () => {
    setStep('phone');
    setPin('');
    setPin2('');
    setShowPin(false);
    setShowPin2(false);
    setError('');
  };

  return (
    <div className="auth-screen">
      <div className="auth-card">
        <header className="auth-brand">
          <span className="auth-mark" aria-hidden="true">
            <AudioLines size={24} strokeWidth={2.2} />
          </span>
          <span className="auth-logo">Songwrap</span>
          <h1 className="auth-title">
            {step === 'pin-new'
              ? 'Create your account'
              : step === 'pin-login'
                ? 'Welcome back'
                : mode === 'signup'
                  ? 'Sign up to start listening'
                  : 'Log in to Songwrap'}
          </h1>
          <p className="auth-tag">
            {step === 'phone'
              ? 'Immersive visuals, synced lyrics, and your private music library.'
              : step === 'pin-login'
                ? 'Enter your security PIN to unlock your library and playlists.'
                : 'Set up your private account database in seconds.'}
          </p>
        </header>

        {step === 'phone' && (
          <>
            <div className="auth-tabs" role="tablist" aria-label="Authentication mode">
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'login'}
                className={`auth-tab${mode === 'login' ? ' active' : ''}`}
                onClick={() => switchMode('login')}
              >
                Log in
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'signup'}
                className={`auth-tab${mode === 'signup' ? ' active' : ''}`}
                onClick={() => switchMode('signup')}
              >
                Sign up
              </button>
            </div>

            {mode === 'login' && recentPhones.length > 0 && (
              <div className="auth-recent">
                <span className="auth-section-label">Continue with saved account</span>
                <div className="auth-profiles">
                  {recentPhones.map((p) => (
                    <button
                      key={p}
                      type="button"
                      className="auth-profile-row"
                      onClick={() => pickProfile(p)}
                    >
                      <span className="auth-profile-avatar" aria-hidden="true">
                        <User size={15} />
                      </span>
                      <span className="auth-profile-info">
                        <strong>{p}</strong>
                        <small>Private library &amp; playlists</small>
                      </span>
                      <ArrowRight size={16} className="auth-profile-arrow" aria-hidden="true" />
                    </button>
                  ))}
                </div>
                <div className="auth-divider"><span>or</span></div>
              </div>
            )}

            <form className="auth-form" onSubmit={(e) => void submitPhone(e)}>
              <label className="auth-field">
                <span>Phone number</span>
                <input
                  type="tel"
                  inputMode="tel"
                  autoComplete="tel"
                  placeholder="+91 98765 43210"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  autoFocus
                />
              </label>
              {error && <p className="auth-error" role="alert">{error}</p>}
              <button type="submit" className="auth-btn" disabled={busy}>
                {busy ? 'Checking…' : mode === 'signup' ? 'Next' : 'Continue'}
              </button>
            </form>

            <div className="auth-divider" />
            <p className="auth-switch">
              {mode === 'login' ? (
                <>
                  Don&apos;t have an account?{' '}
                  <button type="button" onClick={() => switchMode('signup')}>Sign up for Songwrap</button>
                </>
              ) : (
                <>
                  Already have an account?{' '}
                  <button type="button" onClick={() => switchMode('login')}>Log in here</button>
                </>
              )}
            </p>
          </>
        )}

        {step !== 'phone' && (
          <form className="auth-form" onSubmit={(e) => void submitPin(e)}>
            <div className="auth-identity-pill">
              <span className="auth-profile-avatar" aria-hidden="true">
                <User size={14} />
              </span>
              <span className="auth-identity-phone">{phone}</span>
              <button type="button" className="auth-identity-change" onClick={resetToPhone} disabled={busy}>
                Change
              </button>
            </div>

            {step === 'pin-new' && (
              <label className="auth-field">
                <span>Display name (optional)</span>
                <input
                  type="text"
                  autoComplete="name"
                  maxLength={60}
                  placeholder="How should we greet you?"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                />
              </label>
            )}

            <label className="auth-field">
              <span>{step === 'pin-new' ? 'Create a 4–8 digit PIN' : 'PIN'}</span>
              <div className="auth-input-wrap">
                <input
                  type={showPin ? 'text' : 'password'}
                  inputMode="numeric"
                  autoComplete="off"
                  maxLength={8}
                  placeholder="Enter 4–8 digit PIN"
                  value={pin}
                  onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
                  autoFocus
                />
                <button
                  type="button"
                  className="auth-eye"
                  aria-label={showPin ? 'Hide PIN' : 'Show PIN'}
                  onClick={() => setShowPin((v) => !v)}
                >
                  {showPin ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </label>

            {step === 'pin-new' && (
              <label className="auth-field">
                <span>Confirm PIN</span>
                <div className="auth-input-wrap">
                  <input
                    type={showPin2 ? 'text' : 'password'}
                    inputMode="numeric"
                    autoComplete="off"
                    maxLength={8}
                    placeholder="Re-enter your PIN"
                    value={pin2}
                    onChange={(e) => setPin2(e.target.value.replace(/\D/g, ''))}
                  />
                  <button
                    type="button"
                    className="auth-eye"
                    aria-label={showPin2 ? 'Hide confirm PIN' : 'Show confirm PIN'}
                    onClick={() => setShowPin2((v) => !v)}
                  >
                    {showPin2 ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                </div>
              </label>
            )}

            {error && <p className="auth-error" role="alert">{error}</p>}

            <button type="submit" className="auth-btn" disabled={busy}>
              {busy
                ? 'Verifying…'
                : step === 'pin-login'
                  ? 'Log in'
                  : 'Create account'}
            </button>

            <button type="button" className="auth-link" onClick={resetToPhone} disabled={busy}>
              <ChevronLeft size={14} /> Use a different phone number
            </button>
          </form>
        )}

        <footer className="auth-footer">
          <Lock size={12} aria-hidden="true" />
          <span>Protected by scrypt PIN hashing &amp; isolated private storage</span>
        </footer>
      </div>
    </div>
  );
}
