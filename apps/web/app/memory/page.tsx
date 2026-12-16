import { AppHeader } from '../../components/app-header';
import { serverApiJson } from '../../lib/server-api';

type ExpressionItem = {
  id: string;
  text: string;
  meaning: string;
  example: string;
  topic: string | null;
  mastery: string;
  createdAt: string;
};

type MistakeItem = {
  id: string;
  type: string;
  spanText: string;
  correction: string;
  explanation: string;
  severity: string;
  createdAt: string;
};

export default async function MemoryPage() {
  const [expressionsData, mistakesData] = await Promise.all([
    serverApiJson<{ expressions: ExpressionItem[] }>('/memory/expressions'),
    serverApiJson<{ mistakes: MistakeItem[] }>('/memory/mistakes'),
  ]);
  const expressions = expressionsData?.expressions ?? [];
  const mistakes = mistakesData?.mistakes ?? [];

  return (
    <>
      <AppHeader active="memory" />
      <main className="page-shell">
        <header className="page-heading">
          <div>
            <p className="eyebrow">Personal memory</p>
            <h1 className="page-title">Memory bank</h1>
            <p className="page-subtitle">
              Expressions worth reusing and mistakes worth fixing, saved automatically from every
              assessed answer.
            </p>
          </div>
        </header>

        <section className="memory-section" aria-labelledby="expressions-title">
          <h2 className="memory-section__title" id="expressions-title">
            Saved expressions ({expressions.length})
          </h2>
          {expressions.length === 0 ? (
            <p className="empty-state">
              No saved expressions yet. After an answer is assessed, useful phrases land here.
            </p>
          ) : (
            <div className="memory-list">
              {expressions.map((expression) => (
                <article className="memory-card" key={expression.id}>
                  <div className="memory-card__text">{expression.text}</div>
                  <div className="memory-card__meaning">{expression.meaning}</div>
                  <div className="memory-card__example">&ldquo;{expression.example}&rdquo;</div>
                  <div className="memory-card__meta">
                    <span className="chip">{expression.mastery}</span>
                    {expression.topic ? <span>{expression.topic}</span> : null}
                    <span>{new Date(expression.createdAt).toLocaleDateString()}</span>
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>

        <section className="memory-section" aria-labelledby="mistakes-title">
          <h2 className="memory-section__title" id="mistakes-title">
            Mistakes to fix ({mistakes.length})
          </h2>
          {mistakes.length === 0 ? (
            <p className="empty-state">No mistakes recorded yet. They are collected from assessed answers.</p>
          ) : (
            <div className="memory-list">
              {mistakes.map((mistake) => (
                <article className="memory-card" key={mistake.id}>
                  <div className="memory-card__meta">
                    <span className="chip">{mistake.type}</span>
                    <span className="chip">{mistake.severity} severity</span>
                    <span>{new Date(mistake.createdAt).toLocaleDateString()}</span>
                  </div>
                  <div>
                    <span className="memory-card__original">{mistake.spanText}</span> →{' '}
                    <span className="memory-card__correction">{mistake.correction}</span>
                  </div>
                  <div className="memory-card__meaning">{mistake.explanation}</div>
                </article>
              ))}
            </div>
          )}
        </section>
      </main>
    </>
  );
}
