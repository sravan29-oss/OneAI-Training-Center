import { z } from 'zod';
const text = z.string().trim().min(1).max(16000);
const list = z.array(text).min(1).max(30);
const localized = z.object({ en: text, te: text });
const practical = z.object({
  goal: localized, prerequisites: localized, input: localized, output: localized,
  interpretation: localized, mistakes: localized,
});
const visual = z.object({
  kind: z.enum(['flow', 'table', 'nested', 'network']),
  title: localized,
  rows: z.array(z.object({ label: localized, detail: localized })).min(2).max(12),
});
export const lessonContent = z.object({
  objectives: list, introduction: text, theoryEn: list, theoryTe: list,
  terms: z.array(z.object({ term: text, meaning: text, meaningTe: text.optional() })).min(1).max(30),
  examples: list, steps: list, demonstration: text, diagram: list, tools: list, prompts: list,
  exercises: list, assignment: text, check: z.object({ question: text, answer: text }),
  summary: text, facultyNotes: text,
  resources: z.array(z.object({ label: text, url: z.string().url().refine(value => value.startsWith('https://')) })).min(1).max(30),
  edition: text.optional(),
  introductionTe: text.optional(), objectivesTe: list.optional(), examplesTe: list.optional(),
  stepsTe: list.optional(), demonstrationTe: text.optional(), promptsTe: list.optional(),
  exercisesTe: list.optional(), assignmentTe: text.optional(), summaryTe: text.optional(),
  practical: practical.optional(), visual: visual.optional(),
});
export type LessonContent = z.infer<typeof lessonContent>;

