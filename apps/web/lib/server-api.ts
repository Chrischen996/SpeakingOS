import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';

const apiBaseUrl = process.env.NEXT_PUBLIC_API_BASE_URL ?? 'http://localhost:3001/api/v1';

export type DashboardSummary = {
  streakDays: number;
  recentBand: number | null;
  latestScores: { fluencyScore: number; vocabularyScore: number; coherenceScore: number } | null;
  weeklyAnswers: number;
  dueReviews: number;
  weakTopics: { topic: string; avgBand: number | null; attempts: number }[];
};

/**
 * Server-side API fetch with the sos_token cookie. Redirects to /login
 * when unauthenticated; returns null on network/5xx errors so pages can
 * render an empty/fallback state.
 */
export async function serverApiJson<T>(path: string): Promise<T | null> {
  const token = (await cookies()).get('sos_token')?.value;
  if (!token) redirect('/login');

  let res: Response | undefined;
  try {
    res = await fetch(`${apiBaseUrl}${path}`, {
      cache: 'no-store',
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch {
    return null;
  }
  if (res?.status === 401) redirect('/login');
  if (!res?.ok) return null;
  return res.json() as Promise<T>;
}
