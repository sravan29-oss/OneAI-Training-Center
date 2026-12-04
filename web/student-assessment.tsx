import { useEffect, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, ClipboardCheck, Clock, Code2, Lock, Save, Send, X } from 'lucide-react';
import { isChoiceQuestionType, type AssessmentQuestionType } from '../shared/assessment';
import { send, useData, type Attempt, type Question, type Quiz } from './api';
import { Data, Empty, Status } from './ui';
import type { AccessState } from './api';

type RichAnswerMap = Record<string, string | { optionId?: string; textAnswer?: string }>;

const difficultyLabel: Record<string, string> = {
  FOUNDATION: 'Foundation',
  INTERMEDIATE: 'Intermediate',
  APPLICATION: 'Application',
  ADVANCED: 'Advanced',
  SYNTHESIS: 'Synthesis',
};

const typeBadgeLabel: Record<string, string> = {
  MCQ: 'MCQ',
  TRUE_FALSE: 'True / False',
  FILL_BLANK: 'Fill in the blank',
  SHORT_ANSWER: 'Short answer',
  SCENARIO: 'Scenario',
  CONCEPTUAL: 'Conceptual',
  PRACTICAL: 'Practical',
  CODING: 'Coding',
};

function getOptionValue(map: RichAnswerMap, questionId: string): string {
  const entry = map[questionId];
  return typeof entry === 'string' ? entry : (entry?.optionId ?? '');
}

function getTextValue(map: RichAnswerMap, questionId: string): string {
  const entry = map[questionId];
  return typeof entry === 'string' ? entry : (entry?.textAnswer ?? '');
}

function isQuestionAnswered(q: Question, map: RichAnswerMap): boolean {
  const type = (q.questionType || 'MCQ') as AssessmentQuestionType;
  if (isChoiceQuestionType(type) && q.options.length > 0) {
    return Boolean(getOptionValue(map, q.id));
  }
  return Boolean(getTextValue(map, q.id).trim());
}

type StartedAssessmentState = { attempt: Attempt; quiz: { questions: Question[] } };

export function StudentAssessmentCard({
  quiz,
  ReleaseBadge,
}: {
  quiz: Quiz;
  ReleaseBadge: ({ access }: { access?: AccessState }) => ReactNode;
}) {
  const cache = useQueryClient();
  const [active, setActive] = useState<StartedAssessmentState | null>(null);
  const [answers, setAnswers] = useState<RichAnswerMap>({});
  const [currentIdx, setCurrentIdx] = useState(0);
  const [confirmSubmit, setConfirmSubmit] = useState(false);
  const [review, setReview] = useState('');
  const [savingDraft, setSavingDraft] = useState(false);
  const [draftMsg, setDraftMsg] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(Date.now());

  const detail = useData<{
    score: number;
    earnedMarks?: number;
    totalMarks?: number;
    passed: boolean;
    gradingStatus?: string;
    explanationsPermitted?: boolean;
    answers: {
      questionId: string;
      optionId: string | null;
      textAnswer?: string;
      isCorrect?: boolean | null;
      marksAwarded?: number | null;
      feedback?: string;
    }[];
    quiz: { questions: Question[]; passPercent?: number; totalMarks?: number };
  }>('/learning/quiz-attempts/' + review, !!review);

  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [active]);

  const seconds = active ? Math.max(0, Math.ceil((new Date(active.attempt.deadline).getTime() - now) / 1000)) : 0;

  async function saveDraftProgress() {
    if (!active) return;
    setSavingDraft(true);
    setError('');
    setDraftMsg('');
    try {
      await send('/learning/quiz-attempts/' + active.attempt.id + '/answers', 'PUT', { answers });
      setDraftMsg('Answers saved cleanly. You can resume safely if needed.');
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setSavingDraft(false);
    }
  }

  async function finish() {
    if (!active) return;
    setBusy(true);
    setError('');
    setDraftMsg('');
    try {
      await send('/learning/quiz-attempts/' + active.attempt.id + '/submit', 'POST', { answers });
      setReview(active.attempt.id);
      setActive(null);
      setConfirmSubmit(false);
      void cache.invalidateQueries();
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (quiz.access?.locked) {
    return (
      <article className="card">
        <div className="actions">
          <Lock size={16} />
          <h3>{quiz.title}</h3>
        </div>
        <ReleaseBadge access={quiz.access} />
      </article>
    );
  }

  const submittedCount = quiz.attempts.filter(a => a.submittedAt).length;
  const remainingAttempts = quiz.attemptsRemaining ?? Math.max(0, quiz.maxAttempts - submittedCount);
  const activeOngoing = quiz.attempts[0] && !quiz.attempts[0].submittedAt;
  const questionsList = active?.quiz.questions ?? [];
  const activeQuestion = questionsList[currentIdx] ?? questionsList[0];
  const answeredCount = questionsList.filter(q => isQuestionAnswered(q, answers)).length;

  return (
    <article className="card quiz-card stack">
      <div className="list-row">
        <div>
          <div className="actions">
            <h3>{quiz.title}</h3>
            {quiz.generationSource && quiz.generationSource !== 'MANUAL' && <span className="tag">AI-generated</span>}
            {quiz.archivedVersion && <span className="tag">Previous version history</span>}
            {quiz.required && <span className="tag">Required for certificate</span>}
          </div>
          <p className="muted">
            {quiz.courseTitle ? `${quiz.courseTitle} · ` : ''}
            {quiz.lesson ? `Day ${quiz.lesson.day} · ${quiz.lesson.title} · ` : ''}
            {quiz.questionCount ? `${quiz.questionCount} questions · ` : ''}
            {quiz.totalMarks ? `${quiz.totalMarks} marks · ` : ''}
            {quiz.durationSeconds}s ({Math.ceil(quiz.durationSeconds / 60)} min) · Pass {quiz.passPercent}% · {remainingAttempts} of {quiz.maxAttempts} attempts left
          </p>
          {quiz.difficultyCounts && (
            <div className="actions">
              {quiz.difficultyCounts.FOUNDATION > 0 && <small className="tag">Foundation · {quiz.difficultyCounts.FOUNDATION}</small>}
              {quiz.difficultyCounts.INTERMEDIATE > 0 && <small className="tag">Intermediate · {quiz.difficultyCounts.INTERMEDIATE}</small>}
              {quiz.difficultyCounts.ADVANCED > 0 && <small className="tag">Advanced · {quiz.difficultyCounts.ADVANCED}</small>}
              {quiz.questionTypes?.map(t => <small className="tag" key={t}>{typeBadgeLabel[t] ?? t}</small>)}
            </div>
          )}
        </div>

        {!active && (!quiz.archivedVersion || quiz.generationSource === 'AI_DAY' && activeOngoing) && (
          <button
            className="button primary"
            disabled={busy || (!activeOngoing && remainingAttempts <= 0)}
            onClick={async () => {
              setBusy(true);
              setError('');
              setDraftMsg('');
              try {
                const value = await send<StartedAssessmentState>('/learning/quizzes/' + quiz.id + '/start', 'POST');
                const restored = (value.attempt.draftAnswers && typeof value.attempt.draftAnswers === 'object')
                  ? value.attempt.draftAnswers
                  : {};
                setAnswers(restored);
                setCurrentIdx(0);
                setConfirmSubmit(false);
                setReview('');
                setNow(Date.now());
                setActive(value);
                void cache.invalidateQueries();
              } catch (failure) {
                setError((failure as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            {activeOngoing ? 'Resume Assessment' : submittedCount ? 'Retake Assessment' : 'Start Assessment'}
          </button>
        )}
      </div>

      <Status error={error} message={draftMsg} />

      {active && activeQuestion && (
        <div className="card stack">
          <div className="list-row">
            <strong>
              <Clock size={15} /> {seconds ? `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')} remaining` : 'Time expired. Submit to record your result.'}
            </strong>
            <small>{answeredCount} of {questionsList.length} answered</small>
          </div>

          <div className="actions" aria-label="Question navigator">
            {questionsList.map((q, idx) => {
              const answered = isQuestionAnswered(q, answers);
              return (
                <button
                  key={q.id}
                  type="button"
                  className={idx === currentIdx ? 'button primary' : 'button secondary'}
                  style={answered && idx !== currentIdx ? { borderColor: '#16a34a' } : undefined}
                  onClick={() => setCurrentIdx(idx)}
                >
                  {idx + 1}{answered ? ' ✓' : ''}
                </button>
              );
            })}
          </div>

          <form
            className="form quiz-form"
            onSubmit={event => {
              event.preventDefault();
              if (!confirmSubmit) {
                setConfirmSubmit(true);
                return;
              }
              void finish();
            }}
          >
            {questionsList.map((question, i) => {
              const qType = (question.questionType || 'MCQ') as AssessmentQuestionType;
              const isChoice = isChoiceQuestionType(qType) && question.options.length > 0;
              return (
                <fieldset
                  key={question.id}
                  disabled={!seconds}
                  hidden={questionsList.length > 1 && i !== currentIdx}
                >
                  <legend>{i + 1}. {question.text}</legend>
                  <div className="actions">
                    <small className="tag">{typeBadgeLabel[qType] ?? qType}</small>
                    {question.difficulty && <small className="tag">{difficultyLabel[question.difficulty] ?? question.difficulty}</small>}
                    <small className="tag">{question.marks ?? 1} mark(s)</small>
                  </div>

                  {question.codingSpec && (
                    <div className="card stack spaced">
                      <strong><Code2 size={15} /> Problem Specification ({question.codingSpec.language})</strong>
                      <p>{question.codingSpec.problemStatement}</p>
                      <small><strong>Sample Input:</strong> {question.codingSpec.expectedInput}</small>
                      <small><strong>Expected Output:</strong> {question.codingSpec.expectedOutput}</small>
                      {question.codingSpec.constraints && <small><strong>Constraints:</strong> {question.codingSpec.constraints}</small>}
                      {Boolean(question.codingSpec.testCases?.length) && (
                        <div>
                          <small><strong>Visible Test Cases:</strong></small>
                          <ul>
                            {question.codingSpec.testCases.map((tc, tcIdx) => (
                              <li key={tcIdx}><code>{tc.input}</code> → <code>{tc.expectedOutput}</code></li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </div>
                  )}

                  {isChoice ? (
                    <div className="stack">
                      {question.options.map(option => (
                        <label key={option.id} className="radio">
                          <input
                            name={question.id}
                            type="radio"
                            checked={getOptionValue(answers, question.id) === option.id}
                            onChange={() => setAnswers(value => ({ ...value, [question.id]: option.id }))}
                          />
                          {option.text}
                        </label>
                      ))}
                    </div>
                  ) : qType === 'FILL_BLANK' ? (
                    <label>
                      Your answer
                      <input
                        type="text"
                        placeholder="Type the exact missing term…"
                        value={getTextValue(answers, question.id)}
                        onChange={e => setAnswers(value => ({ ...value, [question.id]: { textAnswer: e.target.value } }))}
                      />
                    </label>
                  ) : (
                    <label>
                      {qType === 'CODING' ? 'Your code / solution' : 'Your response'}
                      <textarea
                        rows={qType === 'CODING' ? 7 : 4}
                        style={qType === 'CODING' ? { fontFamily: 'monospace' } : undefined}
                        placeholder={qType === 'CODING'
                          ? (question.codingSpec?.starterCode || 'Write your solution here…')
                          : 'Explain your answer clearly based on the lesson…'}
                        value={getTextValue(answers, question.id)}
                        onChange={e => setAnswers(value => ({ ...value, [question.id]: { textAnswer: e.target.value } }))}
                      />
                    </label>
                  )}
                </fieldset>
              );
            })}

            <div className="actions spaced">
              {currentIdx > 0 && (
                <button type="button" className="button secondary" onClick={() => setCurrentIdx(c => Math.max(0, c - 1))}>
                  Previous
                </button>
              )}
              {currentIdx < questionsList.length - 1 && (
                <button type="button" className="button secondary" onClick={() => setCurrentIdx(c => Math.min(questionsList.length - 1, c + 1))}>
                  Next question
                </button>
              )}
              <button type="button" className="button secondary" disabled={savingDraft || !seconds} onClick={() => void saveDraftProgress()}>
                <Save size={14} /> {savingDraft ? 'Saving…' : 'Save answers'}
              </button>
              <button className="button primary" disabled={busy}>
                <Send size={14} /> {confirmSubmit ? 'Confirm & submit quiz' : 'Submit quiz'}
              </button>
            </div>
            {confirmSubmit && (
              <p className="status status-ok">
                You have answered {answeredCount} of {questionsList.length} questions. Click &ldquo;Confirm &amp; submit quiz&rdquo; to finish.
              </p>
            )}
          </form>
        </div>
      )}

      {!!submittedCount && (
        <div className="quiz-attempts">
          {quiz.attempts.filter(item => item.submittedAt).map(item => (
            <button className="button secondary" key={item.id} onClick={() => setReview(item.id)}>
              Attempt {item.number} · {item.score}%
              {item.totalMarks ? ` (${item.earnedMarks ?? 0}/${item.totalMarks})` : ''}
              {' · '}{item.passed ? 'Passed' : 'Not passed'}
              {item.gradingStatus === 'PENDING_REVIEW' ? ' · Provisional' : ''}
            </button>
          ))}
        </div>
      )}

      {review && (
        <Data query={detail}>
          {result => (
            <div className="result stack">
              <header>
                <div>
                  <h3>Answer review · {result.score}% {result.totalMarks ? `(${result.earnedMarks ?? 0}/${result.totalMarks} marks)` : ''}</h3>
                  <small>
                    {result.passed ? 'Passed' : 'Did not meet pass threshold'}
                    {result.gradingStatus === 'PENDING_REVIEW' ? ' · Short-answer / coding responses awaiting final instructor review' : ''}
                    {result.explanationsPermitted === false ? ' · Correct keys remain hidden while retakes are available' : ''}
                  </small>
                </div>
                <button className="icon-button" aria-label="Close answer review" onClick={() => setReview('')}>
                  <X size={18} />
                </button>
              </header>
              {result.quiz.questions.map((question, qIdx) => {
                const ans = result.answers.find(a => a.questionId === question.id);
                const selectedOpt = question.options.find(opt => opt.id === ans?.optionId);
                const correctOpt = question.options.find(opt => opt.correct);
                return (
                  <div className="card stack" key={question.id}>
                    <div className="list-row">
                      <strong>{qIdx + 1}. {question.text}</strong>
                      <span className="tag">
                        <CheckCircle2 size={12} /> {ans?.marksAwarded ?? 0}/{question.marks ?? 1} marks
                      </span>
                    </div>
                    <p>
                      <strong>Your answer:</strong> {selectedOpt?.text ?? (ans?.textAnswer || 'Unanswered')}
                    </p>
                    {correctOpt ? (
                      <p><strong>Correct answer:</strong> {correctOpt.text}</p>
                    ) : question.correctAnswerText ? (
                      <p><strong>Expected answer:</strong> {question.correctAnswerText}</p>
                    ) : null}
                    {ans?.feedback && <small>{ans.feedback}</small>}
                    {question.explanation && <small><strong>Explanation:</strong> {question.explanation}</small>}
                    {question.sourceReference && <small className="muted">Source: {question.sourceReference}</small>}
                  </div>
                );
              })}
            </div>
          )}
        </Data>
      )}
    </article>
  );
}

export function StudentAssessmentsEmpty() {
  return <Empty>No published assessments are available yet.</Empty>;
}
