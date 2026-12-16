'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { ReviewTask } from '@speakingos/shared';
import { apiJson } from '../lib/api';

const TYPE_LABELS: Record<ReviewTask['targetType'], string> = {
  expression: 'Expression',
  mistake: 'Mistake',
  question: 'Retry question',
};

type ReviewListProps = {
  initialReviews: ReviewTask[];
};

export function ReviewList({ initialReviews }: ReviewListProps) {
  const router = useRouter();
  const [reviews, setReviews] = useState(initialReviews);
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState('');

  async function complete(id: string, result: 'remembered' | 'fuzzy' | 'forgot') {
    setBusyId(id);
    setError('');
    try {
      await apiJson(`/reviews/${id}/complete`, {
        method: 'POST',
        body: JSON.stringify({ result }),
      });
      setReviews((current) => current.filter((review) => review.id !== id));
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save that review. Please try again.');
    } finally {
      setBusyId('');
    }
  }

  if (reviews.length === 0) {
    return (
      <p className="empty-state">
        You are caught up — no reviews due right now. New items appear after each assessed answer.
      </p>
    );
  }

  return (
    <>
      {error ? (
        <p className="auth-error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="review-list">
        {reviews.map((review) => (
          <article className="review-card" key={review.id}>
            <div className="review-card__meta">
              <span className="chip">{TYPE_LABELS[review.targetType]}</span>
              <span>Due {new Date(review.dueAt).toLocaleDateString()}</span>
              <span>
                Interval {review.intervalDays}d · repetition {review.repetition}
              </span>
            </div>
            <p className="review-card__prompt">{review.prompt}</p>
            <div className="review-card__actions">
              <button
                type="button"
                data-result="remembered"
                disabled={busyId === review.id}
                onClick={() => complete(review.id, 'remembered')}
              >
                Remembered
              </button>
              <button
                type="button"
                data-result="fuzzy"
                disabled={busyId === review.id}
                onClick={() => complete(review.id, 'fuzzy')}
              >
                Fuzzy
              </button>
              <button
                type="button"
                data-result="forgot"
                disabled={busyId === review.id}
                onClick={() => complete(review.id, 'forgot')}
              >
                Forgot
              </button>
            </div>
          </article>
        ))}
      </div>
    </>
  );
}
