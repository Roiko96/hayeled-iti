import { useState, type FormEvent } from 'react';
import { call } from './api';
import { Field, Seal } from './ui';

type Mode = 'new' | 'login' | 'join';

export function Auth({ onToken }: { onToken(token: string): void }) {
  const inviteParam = new URLSearchParams(location.search).get('invite')?.toUpperCase() ?? '';
  const [mode, setMode] = useState<Mode>(inviteParam ? 'join' : 'new');
  const [f, setF] = useState({ name: '', familyName: '', email: '', password: '', invite: inviteParam });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const body = mode === 'login'
        ? { email: f.email, password: f.password }
        : { name: f.name, email: f.email, password: f.password, familyName: mode === 'new' ? f.familyName : undefined, invite: mode === 'join' ? f.invite : undefined };
      const r = await call<{ token: string }>(mode === 'login' ? '/api/auth/login' : '/api/auth/register', body);
      onToken(r.token);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'משהו השתבש');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth">
      <header className="auth-hero">
        <Seal status="ok" />
        <h1>הילד איתי</h1>
        <p>אף ילד לא נשאר לבד. ברכב, בגן או בגן השעשועים: עד שמישהו מאשר שהילד בטוח, מישהו יקבל התראה.</p>
      </header>
      <form className="auth-card" onSubmit={submit}>
        <div className="seg" role="tablist">
          {([['new', 'משפחה חדשה'], ['join', 'יש לי הזמנה'], ['login', 'כניסה']] as const).map(([m, label]) => (
            <button key={m} type="button" role="tab" aria-selected={mode === m} className={mode === m ? 'on' : ''} onClick={() => { setMode(m); setError(''); }}>{label}</button>
          ))}
        </div>
        {mode === 'join' && <Field label="קוד הזמנה"><input value={f.invite} onChange={(e) => setF({ ...f, invite: e.target.value.toUpperCase() })} dir="ltr" autoCapitalize="characters" maxLength={12} required /></Field>}
        {mode !== 'login' && <Field label="השם שלך" hint="כך תופיעו אצל שאר המשפחה, למשל אבא או סבתא רותי"><input value={f.name} onChange={set('name')} maxLength={30} autoComplete="given-name" required /></Field>}
        {mode === 'new' && <Field label="שם המשפחה"><input value={f.familyName} onChange={set('familyName')} maxLength={40} placeholder="משפחת כהן" /></Field>}
        <Field label="אימייל"><input type="email" dir="ltr" value={f.email} onChange={set('email')} autoComplete="email" required /></Field>
        <Field label="סיסמה" hint={mode === 'login' ? undefined : '8 תווים לפחות'}><input type="password" dir="ltr" value={f.password} onChange={set('password')} minLength={mode === 'login' ? 1 : 8} autoComplete={mode === 'login' ? 'current-password' : 'new-password'} required /></Field>
        {error && <p className="form-error" role="alert">{error}</p>}
        <button className="btn solid block big" disabled={busy}>{mode === 'new' ? 'פתיחת משפחה' : mode === 'join' ? 'הצטרפות למשפחה' : 'כניסה'}</button>
      </form>
      <p className="auth-foot">מחברים מכשיר של ילד? <a href="/child">לחיבור עם קוד</a></p>
    </div>
  );
}
