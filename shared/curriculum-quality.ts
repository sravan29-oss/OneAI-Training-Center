import { lessonContent } from './content.js';

const telugu = /[\u0c00-\u0c7f]/u;
export const difficulties = ['FOUNDATION', 'APPLICATION', 'SYNTHESIS'] as const;
export const normalize = (text: string) => text.trim().toLowerCase().replace(/\s+/g, ' ');
export const hasTelugu = (text: string | undefined | null) => !!text && telugu.test(text);

export type QualityInput = {
  content: unknown;
  assignments: { instructions: string; instructionsTe?: string | null }[];
  quizzes: { questions: { text: string; explanation: string; difficulty: string; options: { text: string; correct: boolean }[] }[] }[];
};
export function assessCurriculumDay({ content, assignments, quizzes }: QualityInput, duplicates: string[] = []) {
  const parsed = lessonContent.safeParse(content);
  const c = parsed.success ? parsed.data : undefined;
  const theory = !!c && c.theoryEn.length >= 3 && c.theoryEn.join(' ').split(/\s+/).length >= 80 &&
    c.theoryTe.length >= 3 && c.theoryTe.every(hasTelugu);
  const practical = !!c?.practical && c.steps.length >= 4 && c.stepsTe?.length === c.steps.length &&
    c.stepsTe.every(hasTelugu) && Object.values(c.practical).every(item => hasTelugu(item.te)) &&
    !!c.promptsTe?.every(hasTelugu) && !!c.tools.length && !!c.exercisesTe?.every(hasTelugu);
  const assignment = !!c?.assignment && hasTelugu(c.assignmentTe) && assignments.length > 0 &&
    assignments.every(item => item.instructions.trim().length >= 35 && hasTelugu(item.instructionsTe));
  const quiz = quizzes.length > 0 && quizzes.every(item => item.questions.length >= 3 && item.questions.every(question =>
    question.text.trim().length > 10 && question.explanation.trim().length > 10 &&
    difficulties.some(level => level === question.difficulty) &&
    question.options.length === 4 && new Set(question.options.map(option => normalize(option.text))).size === 4 &&
    question.options.filter(option => option.correct).length === 1));
  const language = !!c && theory && practical && assignment && hasTelugu(c.introductionTe) &&
    hasTelugu(c.summaryTe) && c.objectivesTe?.length === c.objectives.length && c.objectivesTe.every(hasTelugu) &&
    c.examplesTe?.length === c.examples.length && c.examplesTe.every(hasTelugu) &&
    c.exercisesTe?.length === c.exercises.length && c.terms.every(item => hasTelugu(item.meaningTe));
  const material = !!c?.visual && c.visual.rows.length >= 3 && c.visual.rows.every(item => hasTelugu(item.label.te) || hasTelugu(item.detail.te)) &&
    !!c.resources.length && c.facultyNotes.trim().length >= 35;
  const checks = { theory, practical: !!practical, assignment, quiz, language: !!language, material };
  return { ...checks, duplicates, complete: Object.values(checks).every(Boolean) && duplicates.length === 0 };
}

export function curriculumQuality<T extends QualityInput & { id: string }>(lessons: T[]) {
  const repeats = new Map<string, string[]>();
  const add = (key: string, value: string, lessonId: string) => {
    const index = key + ':' + normalize(value);
    if (!value.trim()) return;
    repeats.set(index, [...(repeats.get(index) ?? []), lessonId]);
  };
  for (const lesson of lessons) {
    const result = lessonContent.safeParse(lesson.content);
    if (result.success) add('Practical input', result.data.practical?.input.en ?? '', lesson.id);
    for (const assignment of lesson.assignments) add('Assignment', assignment.instructions, lesson.id);
    for (const quiz of lesson.quizzes) for (const question of quiz.questions) add('Quiz question', question.text, lesson.id);
  }
  const duplicateDays = new Map<string, Set<string>>();
  for (const [key, ids] of repeats) if (ids.length > 1) for (const id of ids) {
    const flags = duplicateDays.get(id) ?? new Set<string>();
    flags.add(key.split(':', 1)[0]);
    duplicateDays.set(id, flags);
  }
  return lessons.map(lesson => assessCurriculumDay(lesson, [...(duplicateDays.get(lesson.id) ?? [])]));
}

