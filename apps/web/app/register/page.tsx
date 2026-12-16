import { AuthForm } from '../../components/auth-form';

export default function RegisterPage() {
  return (
    <main className="page-shell auth-shell">
      <div className="auth-card">
        <p className="eyebrow">SpeakingOS</p>
        <h1 className="page-title">Create your account</h1>
        <p className="page-subtitle">One focused answer a day, reviewed and remembered.</p>
        <AuthForm mode="register" />
      </div>
    </main>
  );
}
