'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { apiBaseUrl, setAccessToken } from '../lib/api';

type AuthFormProps = {
  mode: 'login' | 'register';
};

export function AuthForm({ mode }: AuthFormProps) {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const response = await fetch(`${apiBaseUrl}/auth/${mode}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });
      const data = (await response.json().catch(() => ({}))) as {
        accessToken?: string;
        message?: string | string[];
      };
      if (!response.ok || !data.accessToken) {
        throw new Error(
          Array.isArray(data.message)
            ? data.message.join(', ')
            : (data.message ?? `Request failed (${response.status})`),
        );
      }
      setAccessToken(data.accessToken);
      router.push('/');
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="auth-form" onSubmit={submit}>
      <label>
        Email
        <input
          type="email"
          required
          autoComplete="email"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          placeholder="you@example.com"
        />
      </label>
      <label>
        Password
        <input
          type="password"
          required
          minLength={mode === 'register' ? 8 : 1}
          autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          placeholder={mode === 'register' ? 'At least 8 characters' : 'Your password'}
        />
      </label>
      {error ? (
        <p className="auth-error" role="alert">
          {error}
        </p>
      ) : null}
      <button type="submit" className="auth-submit" disabled={busy}>
        {busy ? 'Please wait…' : mode === 'login' ? 'Log in' : 'Create account'}
      </button>
      {mode === 'login' ? (
        <p className="auth-switch">
          No account yet? <Link href="/register">Register</Link>
        </p>
      ) : (
        <p className="auth-switch">
          Already registered? <Link href="/login">Log in</Link>
        </p>
      )}
      {mode === 'login' ? (
        <p className="auth-hint">
          Local seed demo account: <code>demo@speakingos.local</code> / <code>demo-password</code>
        </p>
      ) : null}
    </form>
  );
}
