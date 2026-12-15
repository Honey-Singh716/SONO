import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import {
  createProfile,
  currentUser,
  findProfile,
  getProfiles,
  isValidPhone,
  normalizePhone,
  signIn,
  verifyPin,
} from '../auth/profiles';

type Step = 'phone' | 'pin-new' | 'pin-login';

export default function AuthGate({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<string | null>(() => currentUser());
  const [step, setStep] = useState<Step>('phone');
  const [phone, setPhone] = useState('');
  const [pin, setPin] = useState('');
  const [pin2, setPin2] = useState('');
  const [error, setError] = useState('');
  const [profiles, setProfiles] = useState(() => getProfiles());

  useEffect(() => {
    const onAuth = () => setUser(currentUser());
    window.addEventListener('sw:authchange', onAuth);
    return () => window.removeEventListener('sw:authchange', onAuth);
  }, []);

  if (user) return <>{children}</>;

  const normalized = normalizePhone(phone);
  const existing = findProfile(normalized);

  const submitPhone = (e: FormEvent) => {
    e.preventDefault();
    setError('');
    if (!isValidPhone(normalized)) {
      setError('Enter a valid phone number (8–15 digits, optional +).');
      return;
    }
    setPhone(normalized);
    setStep(existing ? 'pin-login' : 'pin-new');
    setPin('');
    setPin2('');
  };

  const submitPin = (e: FormEvent) => {
    e.preventDefault();
    setError('');
    if (step === 'pin-login') {
      if (!verifyPin(normalized, pin)) {
        setError('Incorrect PIN. Try again.');
        return;
      }
      signIn(normalized);
      setUser(normalized);
      return;
    }
    // create profile
    if (!/^\d{4,8}$/.test(pin)) {
      setError('PIN must be 4–8 digits.');
      return;
    }
    if (pin !== pin2) {
      setError('PINs do not match.');
      return;
    }
    createProfile(normalized, pin);
    setProfiles(getProfiles());
    signIn(normalized);
    setUser(normalized);
  };

  const pickProfile = (p: { phone: string }) => {
    setPhone(p.phone);
    setStep('pin-login');
    setPin('');
    setError('');
  };

  const reset = () => {
    setStep('phone');
    setPhone('');
    setPin('');
    setPin2('');
    setError('');
  };

  return (
    <div className="auth-screen">
      <div className="auth-card">
        <div className="auth-brand">
          <span className="auth-logo">Songwrap</span>
          <span className="auth-tag">Immersive music, your way</span>
        </div>

        {step === 'phone' && (
          <form className="auth-form" onSubmit={submitPhone}>
            <h2>Sign in</h2>
            <p className="auth-hint">Use your phone number to create or open your profile.</p>
            {profiles.length > 0 && (
              <div className="auth-profiles">
                {profiles.map((p) => (
                  <button key={p.phone} type="button" className="auth-profile-chip" onClick={() => pickProfile(p)}>
                    {p.phone}
                  </button>
                ))}
              </div>
            )}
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
            {error && <p className="auth-error">{error}</p>}
            <button type="submit" className="auth-btn">Continue</button>
            <p className="auth-note">
              Local profile only — your library, queue, settings and presets stay on this device,
              separated per phone number.
            </p>
          </form>
        )}

        {step !== 'phone' && (
          <form className="auth-form" onSubmit={submitPin}>
            <h2>{step === 'pin-login' ? 'Enter PIN' : 'Create profile'}</h2>
            <p className="auth-hint">
              {step === 'pin-login'
                ? `Signing in as ${phone}`
                : `New profile for ${phone} — choose a 4–8 digit PIN.`}
            </p>
            <label className="auth-field">
              <span>PIN</span>
              <input
                type="password"
                inputMode="numeric"
                autoComplete="off"
                maxLength={8}
                placeholder="••••"
                value={pin}
                onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
                autoFocus
              />
            </label>
            {step === 'pin-new' && (
              <label className="auth-field">
                <span>Confirm PIN</span>
                <input
                  type="password"
                  inputMode="numeric"
                  autoComplete="off"
                  maxLength={8}
                  placeholder="••••"
                  value={pin2}
                  onChange={(e) => setPin2(e.target.value.replace(/\D/g, ''))}
                />
              </label>
            )}
            {error && <p className="auth-error">{error}</p>}
            <button type="submit" className="auth-btn">
              {step === 'pin-login' ? 'Sign in' : 'Create & enter'}
            </button>
            <button type="button" className="auth-link" onClick={reset}>
              ← Use a different number
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
