'use client';

import { useRouter } from 'next/navigation';
import { clearAccessToken } from '../lib/api';

export function SignOutButton() {
  const router = useRouter();
  return (
    <button
      type="button"
      className="profile-summary__avatar sign-out-button"
      title="Sign out"
      aria-label="Sign out"
      onClick={() => {
        clearAccessToken();
        router.push('/login');
        router.refresh();
      }}
    >
      →
    </button>
  );
}
