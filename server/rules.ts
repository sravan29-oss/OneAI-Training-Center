import { evaluateRubricDraft, isChoiceQuestionType, matchesFillBlank, type AssessmentQuestionType } from '../shared/assessment.js';

type ScoredOption = { id: string; correct: boolean };
type ScoredQuestion = { id: string; options: ScoredOption[] };

export function calculateScore(questions: ScoredQuestion[], answers: Record<string, string>) {
  if (!questions.length) return 0;
  const correct = questions.filter(question => question.options.some(option => option.correct && option.id === answers[question.id])).length;
  return Math.round(100 * correct / questions.length);
}

export type NormalizedSubmittedAnswer = {
  optionId?: string;
  textAnswer?: string;
};

export type RichScoredQuestion = {
  id: string;
  questionType: string;
  marks: number;
  correctAnswerText: string;
  rubric: string;
  options: ScoredOption[];
};

export function scoreAssessmentSubmission(
  questions: RichScoredQuestion[],
  answers: Record<string, NormalizedSubmittedAnswer>,
) {
  let totalMarks = 0;
  let earnedMarks = 0;
  let hasSubjectivePending = false;
  const perQuestion: {
    questionId: string;
    optionId: string | null;
    textAnswer: string;
    isCorrect: boolean | null;
    marksAwarded: number;
    feedback: string;
  }[] = [];

  for (const q of questions) {
    const qMarks = Math.max(1, q.marks || 1);
    totalMarks += qMarks;
    const response = answers[q.id] ?? {};
    const qType = (q.questionType || 'MCQ') as AssessmentQuestionType;

    if (isChoiceQuestionType(qType) && q.options.length > 0) {
      const selectedOptionId = response.optionId && q.options.some(o => o.id === response.optionId)
        ? response.optionId
        : null;
      const isCorrect = selectedOptionId
        ? q.options.some(o => o.id === selectedOptionId && o.correct)
        : false;
      const marksAwarded = isCorrect ? qMarks : 0;
      earnedMarks += marksAwarded;
      if (selectedOptionId || response.textAnswer) {
        perQuestion.push({
          questionId: q.id,
          optionId: selectedOptionId,
          textAnswer: response.textAnswer?.trim() ?? '',
          isCorrect,
          marksAwarded,
          feedback: isCorrect ? 'Correct answer.' : 'Review explanation.',
        });
      }
      continue;
    }

    const textAnswer = (response.textAnswer ?? '').trim();
    if (qType === 'FILL_BLANK') {
      const isCorrect = matchesFillBlank(textAnswer, q.correctAnswerText);
      const marksAwarded = isCorrect ? qMarks : 0;
      earnedMarks += marksAwarded;
      if (textAnswer) {
        perQuestion.push({
          questionId: q.id,
          optionId: null,
          textAnswer,
          isCorrect,
          marksAwarded,
          feedback: isCorrect ? 'Exact concept match.' : `Expected: ${q.correctAnswerText.split('|')[0]?.trim() ?? ''}`,
        });
      }
      continue;
    }

    // SHORT_ANSWER or CODING: compute non-final provisional rubric match + flag for instructor evaluation
    hasSubjectivePending = true;
    const check = evaluateRubricDraft(textAnswer, q.correctAnswerText, q.rubric, qMarks);
    earnedMarks += check.suggestedMarks;
    if (textAnswer) {
      perQuestion.push({
        questionId: q.id,
        optionId: null,
        textAnswer,
        isCorrect: check.suggestedMarks >= Math.ceil(qMarks * 0.6),
        marksAwarded: check.suggestedMarks,
        feedback: check.note,
      });
    }
  }

  const percentage = totalMarks > 0 ? Math.round((100 * earnedMarks) / totalMarks) : 0;
  return {
    totalMarks,
    earnedMarks,
    score: percentage,
    gradingStatus: hasSubjectivePending ? ('PENDING_REVIEW' as const) : ('AUTO_GRADED' as const),
    perQuestion,
  };
}

export function fileKind(name: string, buffer: Buffer) {
  const extension = name.toLowerCase().split('.').pop();
  if (extension === 'pdf' && buffer.subarray(0, 5).toString() === '%PDF-') return 'application/pdf';
  if (extension === 'png' && buffer.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') return 'image/png';
  if ((extension === 'jpg' || extension === 'jpeg') && buffer.subarray(0, 3).toString('hex') === 'ffd8ff') return 'image/jpeg';
  if (extension === 'txt' || extension === 'md') {
    const content = buffer.toString('utf8');
    if (content.length && !/[\u0000-\u0008\u000e-\u001f\ufffd]/.test(content)) return 'text/plain';
  }
}
