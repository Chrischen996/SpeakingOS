import { AuthForm } from '../../components/auth-form';

export default function LoginPage() {
  return (
    <main className="page-shell auth-shell">
      <div className="auth-card">
        <p className="eyebrow">SpeakingOS</p>
        <h1 className="page-title">Log in</h1>
        <p className="page-subtitle">Continue your daily speaking practice.</p>
        <AuthForm mode="login" />
      </div>
    </main>
  );
}
