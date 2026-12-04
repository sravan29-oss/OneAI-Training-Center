import { z } from 'zod';

export const assessmentQuestionTypes = [
  'MCQ',
  'TRUE_FALSE',
  'FILL_BLANK',
  'SHORT_ANSWER',
  'SCENARIO',
  'CONCEPTUAL',
  'PRACTICAL',
  'CODING',
] as const;

export type AssessmentQuestionType = (typeof assessmentQuestionTypes)[number];

export const assessmentDifficulties = ['FOUNDATION', 'INTERMEDIATE', 'ADVANCED'] as const;
export type AssessmentDifficulty = (typeof assessmentDifficulties)[number];

export const jobStatuses = [
  'PENDING',
  'PROCESSING',
  'EXTRACTING',
  'GENERATING',
  'VALIDATING',
  'READY',
  'FAILED',
  'AWAITING_TRANSCRIPT',
  'CANCELLED',
] as const;
export type ContentProcessingJobStatus = (typeof jobStatuses)[number];

export const assessmentPublishModes = ['AUTO_PUBLISH', 'ADMIN_REVIEW'] as const;
export type AssessmentPublishMode = (typeof assessmentPublishModes)[number];

export const autoAssessmentPolicySchema = z.object({
  timeLimitMinutes: z.number().int().min(1).max(240).default(10),
  passPercent: z.number().int().min(1).max(100).default(70),
  maxAttempts: z.number().int().min(1).max(20).default(3),
  requiredForCertification: z.boolean().default(true),
  languageMode: z.enum(['auto', 'English', 'Telugu', 'Tenglish']).default('auto'),
  mcqCount: z.number().int().min(0).max(30).default(10),
  trueFalseCount: z.number().int().min(0).max(20).default(0),
  fillBlankCount: z.number().int().min(0).max(20).default(0),
  shortAnswerCount: z.number().int().min(0).max(15).default(0),
  scenarioCount: z.number().int().min(0).max(15).default(0),
  includeCodingWhenRelevant: z.boolean().default(false),
});

export type AutoAssessmentPolicy = z.infer<typeof autoAssessmentPolicySchema>;

export const defaultAutoAssessmentPolicy: AutoAssessmentPolicy = autoAssessmentPolicySchema.parse({});

export type PlannedDistribution = {
  total: number;
  byType: Record<AssessmentQuestionType, number>;
  difficultyTargets: Record<AssessmentDifficulty, number>;
};

export function planQuestionDistribution(
  wordCount: number,
  policy: AutoAssessmentPolicy,
  hasCodeSignals: boolean,
): PlannedDistribution {
  const safeWords = Math.max(0, wordCount);
  const pureMcqMode = policy.mcqCount > 0
    && policy.trueFalseCount === 0
    && policy.fillBlankCount === 0
    && policy.shortAnswerCount === 0
    && policy.scenarioCount === 0
    && !policy.includeCodingWhenRelevant;

  if (pureMcqMode) {
    const mcq = safeWords < 60
      ? Math.min(policy.mcqCount, 3)
      : safeWords < 140
        ? Math.min(policy.mcqCount, 5)
        : policy.mcqCount;
    const total = mcq;
    const foundation = Math.max(1, Math.round(total * 0.4));
    const intermediate = total >= 2 ? Math.max(1, Math.round(total * 0.4)) : 0;
    const advanced = Math.max(0, total - foundation - intermediate);

    return {
      total,
      byType: {
        MCQ: mcq,
        TRUE_FALSE: 0,
        FILL_BLANK: 0,
        SHORT_ANSWER: 0,
        SCENARIO: 0,
        CONCEPTUAL: 0,
        PRACTICAL: 0,
        CODING: 0,
      },
      difficultyTargets: {
        FOUNDATION: foundation,
        INTERMEDIATE: intermediate,
        ADVANCED: advanced,
      },
    };
  }

  const scale = safeWords < 120 ? 0.2 : safeWords < 280 ? 0.36 : safeWords < 550 ? 0.56 : safeWords < 1000 ? 0.8 : 1;
  const scaled = (target: number, minWhenPositive = 1) =>
    target <= 0 ? 0 : Math.max(minWhenPositive, Math.round(target * scale));

  let mcq = scaled(policy.mcqCount, safeWords < 120 ? 2 : 3);
  let trueFalse = scaled(policy.trueFalseCount, safeWords < 120 ? 1 : 2);
  let fillBlank = safeWords < 90 && scale < 0.25 ? Math.min(1, policy.fillBlankCount) : scaled(policy.fillBlankCount, 1);
  let shortAnswer = safeWords < 100 ? Math.min(1, policy.shortAnswerCount) : scaled(policy.shortAnswerCount, 1);
  let scenario = safeWords < 140 ? (policy.scenarioCount > 0 ? 1 : 0) : scaled(policy.scenarioCount, 1);

  // Carve conceptual & practical mix from MCQ budget when mixed mode is active
  let conceptual = 0;
  let practical = 0;
  if (safeWords >= 160 && mcq >= 4) {
    conceptual = 1;
    practical = 1;
    mcq = Math.max(2, mcq - 2);
  } else if (safeWords >= 80 && mcq >= 3) {
    conceptual = 1;
    mcq = Math.max(2, mcq - 1);
  }

  let coding = 0;
  if (hasCodeSignals && policy.includeCodingWhenRelevant) {
    coding = safeWords >= 300 ? 2 : 1;
  }

  if (safeWords < 60) {
    mcq = Math.min(mcq, 2);
    trueFalse = Math.min(trueFalse, 1);
    fillBlank = Math.min(fillBlank, 1);
    shortAnswer = 0;
    scenario = 0;
  }

  const total = mcq + trueFalse + fillBlank + shortAnswer + scenario + conceptual + practical + coding;
  const foundation = Math.max(1, Math.round(total * 0.4));
  const intermediate = total >= 2 ? Math.max(1, Math.round(total * 0.4)) : 0;
  const advanced = Math.max(0, total - foundation - intermediate);

  return {
    total,
    byType: {
      MCQ: mcq,
      TRUE_FALSE: trueFalse,
      FILL_BLANK: fillBlank,
      SHORT_ANSWER: shortAnswer,
      SCENARIO: scenario,
      CONCEPTUAL: conceptual,
      PRACTICAL: practical,
      CODING: coding,
    },
    difficultyTargets: {
      FOUNDATION: foundation,
      INTERMEDIATE: intermediate,
      ADVANCED: advanced,
    },
  };
}

export const codingSpecSchema = z.object({
  language: z.string().trim().min(1).max(60).default('python'),
  problemStatement: z.string().trim().min(8).max(4000),
  expectedInput: z.string().trim().min(1).max(1500),
  expectedOutput: z.string().trim().min(1).max(1500),
  constraints: z.string().trim().max(1500).default(''),
  starterCode: z.string().max(4000).default(''),
  testCases: z.array(z.object({
    input: z.string().max(800),
    expectedOutput: z.string().min(1).max(800),
    explanation: z.string().max(600).optional(),
  })).min(1).max(10),
});

export type CodingSpec = z.infer<typeof codingSpecSchema>;

export const generatedQuestionSchema = z.object({
  questionText: z.string().trim().min(8).max(3000),
  questionType: z.enum(assessmentQuestionTypes),
  options: z.array(z.string().trim().min(1).max(600)).max(6).default([]),
  correctIndex: z.number().int().min(0).max(5).nullable().optional(),
  correctAnswer: z.string().trim().min(1).max(4000),
  acceptedAnswers: z.array(z.string().trim().min(1).max(300)).max(8).optional(),
  explanation: z.string().trim().min(8).max(3000),
  difficulty: z.enum(assessmentDifficulties),
  marks: z.number().int().min(1).max(100),
  topic: z.string().trim().min(2).max(200),
  sourceReference: z.string().trim().min(2).max(300),
  rubric: z.string().trim().max(2000).optional().default(''),
  codingSpec: codingSpecSchema.nullable().optional(),
});

export const generatedAssessmentEnvelopeSchema = z.object({
  title: z.string().trim().min(3).max(180),
  language: z.string().trim().min(2).max(40).default('English'),
  learningObjectives: z.array(z.string().trim().min(3).max(300)).min(1).max(12),
  keyConcepts: z.array(z.string().trim().min(2).max(200)).min(1).max(20),
  questions: z.array(generatedQuestionSchema).min(2).max(40),
});

export type GeneratedQuestion = z.infer<typeof generatedQuestionSchema>;
export type GeneratedAssessmentEnvelope = z.infer<typeof generatedAssessmentEnvelopeSchema>;

export function normalizeTextForMatch(value: string) {
  return value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[`'".,!?;:()\[\]{}]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeDifficultyLabel(value: string): string {
  const upper = value.trim().toUpperCase();
  if (upper === 'APPLICATION') return 'INTERMEDIATE';
  if (upper === 'SYNTHESIS') return 'ADVANCED';
  if (upper === 'FOUNDATION' || upper === 'INTERMEDIATE' || upper === 'ADVANCED') return upper;
  return 'FOUNDATION';
}

const placeholderRegex = /\b(lorem ipsum|todo|tbd|coming soon|placeholder|insert option|dummy question|sample answer here)\b/i;

export function isPlaceholderQuestion(question: Pick<GeneratedQuestion, 'questionText' | 'explanation' | 'correctAnswer' | 'options'>) {
  return [question.questionText, question.explanation, question.correctAnswer, ...question.options].some(text => placeholderRegex.test(text));
}

function stemTokens(text: string): Set<string> {
  return new Set(
    normalizeTextForMatch(text)
      .split(/\s+/)
      .filter(tok => tok.length >= 3),
  );
}

function jaccardSimilarity(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let intersection = 0;
  for (const item of a) {
    if (b.has(item)) intersection++;
  }
  const union = a.size + b.size - intersection;
  return union ? intersection / union : 0;
}

export function questionsAreDuplicates(a: string, b: string) {
  return normalizeTextForMatch(a) === normalizeTextForMatch(b) || jaccardSimilarity(stemTokens(a), stemTokens(b)) >= 0.88;
}

export function isChoiceQuestionType(type: AssessmentQuestionType) {
  return type === 'MCQ' || type === 'TRUE_FALSE' || type === 'SCENARIO' || type === 'CONCEPTUAL' || type === 'PRACTICAL';
}

export function extractAndRepairJson(raw: string): string {
  let cleaned = raw.trim();
  const fencedMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fencedMatch?.[1]) cleaned = fencedMatch[1].trim();
  const firstBrace = cleaned.indexOf('{');
  const lastBrace = cleaned.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    cleaned = cleaned.slice(firstBrace, lastBrace + 1);
  }
  // Remove trailing commas before closing brackets/braces
  cleaned = cleaned.replace(/,\s*([}\]])/g, '$1');
  return cleaned;
}

export type ValidationResult =
  | { valid: true; data: GeneratedAssessmentEnvelope; warnings: string[] }
  | { valid: false; errors: string[] };

export function validateGeneratedAssessment(
  candidate: unknown,
  context: {
    sourceText: string;
    hasCodeSignals: boolean;
    availableReferences?: string[];
  },
): ValidationResult {
  const parsed = generatedAssessmentEnvelopeSchema.safeParse(candidate);
  if (!parsed.success) {
    return {
      valid: false,
      errors: parsed.error.issues.map(issue => `${issue.path.join('.') || 'root'}: ${issue.message}`),
    };
  }

  const envelope = parsed.data;
  const errors: string[] = [];
  const warnings: string[] = [];
  const seenQuestions: { norm: string; tokens: Set<string> }[] = [];

  const sourceTokens = new Set(
    (context.sourceText.toLowerCase().match(/[\p{L}\p{M}\p{N}_]+/gu) ?? []).filter(w => w.length >= 3),
  );
  const nonAsciiSource = /[^\u0000-\u007f]/.test(context.sourceText);

  const normalizedQuestions: GeneratedQuestion[] = [];

  for (let i = 0; i < envelope.questions.length; i++) {
    const q = { ...envelope.questions[i] };
    const prefix = `Question ${i + 1}`;

    if (isPlaceholderQuestion(q)) {
      errors.push(`${prefix} contains placeholder text.`);
      continue;
    }

    const normStem = normalizeTextForMatch(q.questionText);
    const tokens = stemTokens(q.questionText);
    const duplicate = seenQuestions.some(prev => prev.norm === normStem || jaccardSimilarity(prev.tokens, tokens) >= 0.88);
    if (duplicate) {
      errors.push(`${prefix} duplicates an earlier question.`);
      continue;
    }
    seenQuestions.push({ norm: normStem, tokens });

    if (q.questionType === 'CODING' && !context.hasCodeSignals) {
      errors.push(`${prefix} is marked CODING, but the lesson material contains no programming or code topics.`);
      continue;
    }

    if (isChoiceQuestionType(q.questionType)) {
      if (q.questionType === 'TRUE_FALSE') {
        if (q.options.length !== 2) {
          q.options = ['True', 'False'];
        }
      } else {
        if (q.options.length !== 4) {
          errors.push(`${prefix} (${q.questionType}) must have exactly 4 distinct options (found ${q.options.length}).`);
          continue;
        }
      }

      const normOptions = q.options.map(normalizeTextForMatch);
      if (new Set(normOptions).size !== q.options.length || normOptions.some(o => !o)) {
        errors.push(`${prefix} has duplicate or empty answer options.`);
        continue;
      }

      let idx = q.correctIndex ?? -1;
      if (idx < 0 || idx >= q.options.length) {
        const answerNorm = normalizeTextForMatch(q.correctAnswer);
        idx = normOptions.findIndex(opt => opt === answerNorm);
      }
      if (idx < 0 || idx >= q.options.length) {
        errors.push(`${prefix} does not specify a valid correctIndex matching its options.`);
        continue;
      }
      q.correctIndex = idx;
      q.correctAnswer = q.options[idx];
    } else if (q.questionType === 'FILL_BLANK') {
      if (!/_{3,}|\[blank\]|\{\.\.\.\}/i.test(q.questionText)) {
        warnings.push(`${prefix} (FILL_BLANK) had no blank marker; appended prompt cue.`);
      }
      q.options = [];
      q.correctIndex = null;
      if (!q.correctAnswer.trim()) {
        errors.push(`${prefix} (FILL_BLANK) requires a non-empty correctAnswer.`);
        continue;
      }
    } else if (q.questionType === 'SHORT_ANSWER') {
      q.options = [];
      q.correctIndex = null;
      if (!q.rubric || q.rubric.trim().length < 10) {
        errors.push(`${prefix} (SHORT_ANSWER) requires evaluation criteria / marking rubric (min 10 chars).`);
        continue;
      }
    } else if (q.questionType === 'CODING') {
      q.options = [];
      q.correctIndex = null;
      if (!q.codingSpec) {
        errors.push(`${prefix} (CODING) requires codingSpec with problemStatement, expectedInput, expectedOutput, and testCases.`);
        continue;
      }
      if (!q.rubric || q.rubric.trim().length < 10) {
        errors.push(`${prefix} (CODING) requires marking rubric / evaluation criteria.`);
        continue;
      }
    }

    // Content grounding check: ensure question relates to source material tokens
    if (sourceTokens.size >= 10) {
      const combinedQ = `${q.questionText} ${q.topic} ${q.correctAnswer} ${q.explanation}`;
      const qTokens = (combinedQ.toLowerCase().match(/[\p{L}\p{M}\p{N}_]+/gu) ?? []).filter(w => w.length >= 3);
      const qHasNonAscii = /[^\u0000-\u007f]/.test(combinedQ);
      const sameScriptMatch = qTokens.some(tok => sourceTokens.has(tok));
      // Allow cross-script translation (e.g., English PDF -> Telugu assessment) without false rejection,
      // while rejecting completely off-topic same-script hallucinations.
      if (!sameScriptMatch && !(qHasNonAscii && !nonAsciiSource) && !(!qHasNonAscii && nonAsciiSource)) {
        errors.push(`${prefix} is not grounded in the uploaded lesson content.`);
        continue;
      }
    }

    normalizedQuestions.push(q);
  }

  if (normalizedQuestions.length < 2 && errors.length) {
    return { valid: false, errors };
  }
  if (errors.length > 0 && normalizedQuestions.length < Math.max(2, Math.floor(envelope.questions.length * 0.6))) {
    return { valid: false, errors };
  }
  if (!normalizedQuestions.length) {
    return { valid: false, errors: errors.length ? errors : ['No valid questions remained after validation.'] };
  }

  return {
    valid: true,
    data: { ...envelope, questions: normalizedQuestions },
    warnings: [...warnings, ...errors.map(e => `Dropped invalid item: ${e}`)],
  };
}

export function matchesFillBlank(studentText: string, expectedAnswer: string, aliasesRaw?: string): boolean {
  const norm = normalizeTextForMatch(studentText);
  if (!norm) return false;
  const candidates = [
    ...expectedAnswer.split('|'),
    ...(aliasesRaw ? aliasesRaw.split('|') : []),
  ]
    .map(normalizeTextForMatch)
    .filter(Boolean);
  return candidates.includes(norm);
}

export function evaluateRubricDraft(
  studentAnswer: string,
  expectedAnswer: string,
  rubric: string,
  maxMarks: number,
): { suggestedMarks: number; matchedKeywords: number; totalKeywords: number; note: string } {
  const clean = studentAnswer.trim();
  if (!clean) {
    return { suggestedMarks: 0, matchedKeywords: 0, totalKeywords: 0, note: 'No response submitted.' };
  }
  const keySource = `${expectedAnswer} ${rubric}`.toLowerCase();
  const stop = new Set(['that', 'this', 'with', 'from', 'into', 'your', 'about', 'using', 'must', 'should', 'explain', 'answer', 'marks', 'points', 'criteria', 'include', 'correct']);
  const keywords = [...new Set((keySource.match(/[\p{L}\p{M}\p{N}_]{4,}/gu) ?? []).filter(w => !stop.has(w)))].slice(0, 14);
  if (!keywords.length) {
    return { suggestedMarks: Math.max(1, Math.round(maxMarks * 0.5)), matchedKeywords: 0, totalKeywords: 0, note: 'Submitted for instructor rubric review.' };
  }
  const answerNorm = clean.toLowerCase();
  const matched = keywords.filter(k => answerNorm.includes(k)).length;
  const ratio = matched / keywords.length;
  const suggestedMarks = clean.length >= 20 ? Math.min(maxMarks, Math.max(ratio > 0 ? 1 : 0, Math.round(maxMarks * Math.min(1, ratio * 1.25)))) : 0;
  return {
    suggestedMarks,
    matchedKeywords: matched,
    totalKeywords: keywords.length,
    note: `Matched ${matched} of ${keywords.length} key concept markers (pending/convertible by instructor review).`,
  };
}
