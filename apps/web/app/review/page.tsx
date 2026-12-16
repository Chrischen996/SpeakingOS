import type { ReviewTask } from '@speakingos/shared';
import { AppHeader } from '../../components/app-header';
import { ReviewList } from '../../components/review-list';
import { serverApiJson } from '../../lib/server-api';

type ReviewsResponse = {
  reviews: ReviewTask[];
};

export default async function ReviewPage() {
  const data = await serverApiJson<ReviewsResponse>('/reviews/today');
  const reviews = data?.reviews ?? [];

  return (
    <>
      <AppHeader active="review" />
      <main className="page-shell">
        <header className="page-heading">
          <div>
            <p className="eyebrow">Review queue</p>
            <h1 className="page-title">Today&apos;s reviews</h1>
            <p className="page-subtitle">
              Reuse saved expressions and fix high-severity mistakes until they stick. Mark each item
              honestly: &quot;Remembered&quot; widens the gap before it returns, &quot;Forgot&quot; brings it back
              tomorrow.
            </p>
          </div>
        </header>
        <ReviewList initialReviews={reviews} />
      </main>
    </>
  );
}
