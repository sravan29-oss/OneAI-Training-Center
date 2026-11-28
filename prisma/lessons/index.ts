import { lessonContent } from '../../shared/content.js';
import type { Pair } from './material.js';
import { week1 } from './week-1.js';
import { week2 } from './week-2.js';
import { week3 } from './week-3.js';
import { week4 } from './week-4.js';

export const edition = '2026-11-classroom';
export const weeks = ['AI Fundamentals', 'AI Chatbots and Prompt Engineering', 'AI Content Creation', 'AI Development, Automation and Projects'];
const localized = ([en, te]: Pair) => ({ en, te });
const list = (text: string) => text.split('|').map(item => item.trim());
function visualRows([en, te]: Pair) {
  const translations = list(te);
  return list(en).map((row, index) => {
    const [englishLabel, englishDetail] = row.split('~');
    const [teluguLabel, teluguDetail] = (translations[index] ?? '').split('~');
    return { label: { en: englishLabel, te: teluguLabel }, detail: { en: englishDetail, te: teluguDetail } };
  });
}
export const curriculum = [week1, week2, week3, week4].flatMap((materials, index) =>
  materials.map((material, offset) => {
    const week = index + 1;
    const day = index * 7 + offset + 1;
    const content = lessonContent.parse({
      edition,
      introduction: material.introduction[0], introductionTe: material.introduction[1],
      objectives: list(material.objectives[0]), objectivesTe: list(material.objectives[1]),
      theoryEn: list(material.theory[0]), theoryTe: list(material.theory[1]),
      terms: material.terms.map(([term, meaning, meaningTe]) => ({ term, meaning, meaningTe })),
      examples: list(material.examples[0]), examplesTe: list(material.examples[1]),
      steps: list(material.steps[0]), stepsTe: list(material.steps[1]),
      demonstration: material.goal[0], demonstrationTe: material.goal[1],
      practical: {
        goal: localized(material.goal), prerequisites: localized(material.setup), input: localized(material.input),
        output: localized(material.output), interpretation: localized(material.interpretation), mistakes: localized(material.mistakes),
      },
      diagram: visualRows(material.visual.rows).map(item => item.label.en),
      visual: { kind: material.visual.kind, title: localized(material.visual.title), rows: visualRows(material.visual.rows) },
      tools: material.tools,
      prompts: material.prompt ? [material.prompt[0]] : [],
      promptsTe: material.prompt ? [material.prompt[1]] : undefined,
      exercises: list(material.exercises[0]), exercisesTe: list(material.exercises[1]),
      assignment: material.assignment[0], assignmentTe: material.assignment[1],
      check: { question: material.goal[0], answer: material.interpretation[0] },
      summary: material.summary[0], summaryTe: material.summary[1], facultyNotes: material.faculty,
      resources: material.resources,
    });
    return { day, week, title: material.title, content, required: [7, 14, 21, 30].includes(day), quiz: material.quiz };
  }),
);

