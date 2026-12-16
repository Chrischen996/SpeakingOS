import Link from 'next/link';
import { AppHeader } from '../../components/app-header';
import { serverApiJson, type DashboardSummary } from '../../lib/server-api';

type ProgressPoint = {
  date: string;
  bandScore: number;
};

const CHART_WIDTH = 640;
const CHART_HEIGHT = 220;
const PAD_X = 32;
const PAD_TOP = 24;
const PAD_BOTTOM = 28;

function chartX(index: number, count: number): number {
  if (count === 1) return CHART_WIDTH / 2;
  return PAD_X + (index * (CHART_WIDTH - PAD_X * 2)) / (count - 1);
}

function chartY(score: number): number {
  return CHART_HEIGHT - PAD_BOTTOM - (score / 9) * (CHART_HEIGHT - PAD_TOP - PAD_BOTTOM);
}

export default async function DashboardPage() {
  const [summary, progressData] = await Promise.all([
    serverApiJson<DashboardSummary>('/dashboard/summary'),
    serverApiJson<{ points: ProgressPoint[] }>('/dashboard/progress'),
  ]);
  const points = progressData?.points ?? [];
  const polyline = points.map((point, index) => `${chartX(index, points.length)},${chartY(point.bandScore)}`).join(' ');

  return (
    <>
      <AppHeader active="dashboard" />
      <main className="page-shell">
        <header className="page-heading">
          <div>
            <p className="eyebrow">Progress</p>
            <h1 className="page-title">Your progress</h1>
            <p className="page-subtitle">Consistency first: one assessed answer a day moves the band.</p>
          </div>
        </header>

        <section className="metric-strip dashboard-cards" aria-label="Learning summary">
          <div className="metric">
            <span className="metric__label">Current streak</span>
            <span className="metric__value">
              {summary?.streakDays ?? 0} <small>day(s)</small>
            </span>
          </div>
          <div className="metric">
            <span className="metric__label">Latest estimate</span>
            <span className="metric__value">
              {summary?.recentBand ?? '—'} <small>band</small>
            </span>
          </div>
          <div className="metric">
            <span className="metric__label">Due reviews</span>
            <span className="metric__value">{summary?.dueReviews ?? 0}</span>
            {(summary?.dueReviews ?? 0) > 0 ? (
              <Link className="chip" href="/review">
                Review now
              </Link>
            ) : null}
          </div>
          <div className="metric">
            <span className="metric__label">Answers this week</span>
            <span className="metric__value">
              {summary?.weeklyAnswers ?? 0} <small>of 7</small>
            </span>
          </div>
        </section>

        <section className="progress-chart" aria-label="Band score history">
          <p className="panel-kicker">Band score over time</p>
          {points.length === 0 ? (
            <p className="empty-state">
              No assessed answers yet. Complete today&apos;s practice and your first point appears here.
            </p>
          ) : (
            <svg viewBox={`0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`} role="img" aria-label="Band score trend chart">
              <line
                x1={PAD_X}
                x2={CHART_WIDTH - PAD_X}
                y1={chartY(7)}
                y2={chartY(7)}
                stroke="#176b55"
                strokeWidth="1"
                strokeDasharray="5 4"
              />
              <text x={CHART_WIDTH - PAD_X} y={chartY(7) - 6} textAnchor="end" fontSize="12" fill="#61706a">
                Band 7 target
              </text>
              {points.length > 1 ? (
                <polyline points={polyline} fill="none" stroke="#176b55" strokeWidth="2.5" strokeLinejoin="round" />
              ) : null}
              {points.map((point, index) => (
                <g key={`${point.date}-${index}`}>
                  <circle cx={chartX(index, points.length)} cy={chartY(point.bandScore)} r="4.5" fill="#176b55" />
                  <text
                    x={chartX(index, points.length)}
                    y={chartY(point.bandScore) - 10}
                    textAnchor="middle"
                    fontSize="12"
                    fill="#17201d"
                  >
                    {point.bandScore.toFixed(1)}
                  </text>
                </g>
              ))}
              <text x={PAD_X} y={CHART_HEIGHT - 6} fontSize="12" fill="#61706a">
                {points[0].date}
              </text>
              {points.length > 1 ? (
                <text x={CHART_WIDTH - PAD_X} y={CHART_HEIGHT - 6} textAnchor="end" fontSize="12" fill="#61706a">
                  {points[points.length - 1].date}
                </text>
              ) : null}
            </svg>
          )}
        </section>

        <section className="progress-chart" aria-label="Weakest topics">
          <p className="panel-kicker">Weakest topics</p>
          {summary && summary.weakTopics.length > 0 ? (
            <div className="weak-topics">
              {summary.weakTopics.map((topic) => (
                <span className="chip" key={topic.topic}>
                  {topic.topic} — {topic.avgBand ?? '—'} ({topic.attempts} answer{topic.attempts === 1 ? '' : 's'})
                </span>
              ))}
            </div>
          ) : (
            <p className="empty-state">No topic data yet — it builds up as you answer.</p>
          )}
        </section>
      </main>
    </>
  );
}
