export type Pair = readonly [string, string];
export type Difficulty = 'FOUNDATION' | 'APPLICATION' | 'SYNTHESIS';
export type QuestionDraft = { text: string; options: string[]; correct: number; explanation: string; difficulty: Difficulty };

export function q(text: string, answer: string, distractors: readonly [string, string, string], explanation: string, difficulty: Difficulty, correct: number): QuestionDraft {
  const options = [...distractors];
  options.splice(correct, 0, answer);
  return { text, options, correct, explanation, difficulty };
}

export type Day = {
  title: string;
  introduction: Pair;
  objectives: Pair;
  theory: Pair;
  terms: [name: string, english: string, telugu: string][];
  examples: Pair;
  tools: string[];
  goal: Pair;
  setup: Pair;
  input: Pair;
  steps: Pair;
  prompt?: Pair;
  output: Pair;
  interpretation: Pair;
  mistakes: Pair;
  exercises: Pair;
  assignment: Pair;
  visual: { kind: 'flow' | 'table' | 'nested' | 'network'; title: Pair; rows: Pair };
  summary: Pair;
  faculty: string;
  resources: { label: string; url: string }[];
  quiz: QuestionDraft[];
};

export function day(
  title: string,
  introduction: Pair,
  objectives: Pair,
  theory: Pair,
  terms: Day['terms'],
  examples: Pair,
  lab: [tools: string[], goal: Pair, setup: Pair, input: Pair, steps: Pair, prompt: Pair | undefined, output: Pair, interpretation: Pair, mistakes: Pair],
  practice: [exercises: Pair, assignment: Pair, summary: Pair, faculty: string],
  visual: Day['visual'],
  resources: Day['resources'],
  quiz: QuestionDraft[],
): Day {
  const [tools, goal, setup, input, steps, prompt, output, interpretation, mistakes] = lab;
  const [exercises, assignment, summary, faculty] = practice;
  return { title, introduction, objectives, theory, terms, examples, tools, goal, setup, input, steps, prompt, output, interpretation, mistakes, exercises, assignment, summary, faculty, visual, resources, quiz };
}

export const links = {
  ai: { label: 'Google Machine Learning Crash Course', url: 'https://developers.google.com/machine-learning/crash-course' },
  classification: { label: 'Google ML Crash Course — Classification', url: 'https://developers.google.com/machine-learning/crash-course/classification' },
  neural: { label: 'Google ML Crash Course — Neural Networks', url: 'https://developers.google.com/machine-learning/crash-course/neural-networks' },
  llm: { label: 'Google ML Crash Course — Introduction to LLMs', url: 'https://developers.google.com/machine-learning/crash-course/llm' },
  chatgpt: { label: 'OpenAI — Using ChatGPT', url: 'https://help.openai.com/en/collections/3742473-chatgpt' },
  prompting: { label: 'OpenAI — Prompt engineering for ChatGPT', url: 'https://help.openai.com/en/articles/10032626-prompt-engineering-best-practices-for-chatgpt' },
  turing: { label: 'A. M. Turing — Computing Machinery and Intelligence', url: 'https://doi.org/10.1093/mind/LIX.236.433' },
  dartmouth: { label: 'The Dartmouth summer research proposal', url: 'https://www-formal.stanford.edu/jmc/history/dartmouth/dartmouth.html' },
  transformer: { label: 'Vaswani et al. — Attention Is All You Need', url: 'https://arxiv.org/abs/1706.03762' },
  media: { label: 'Adobe Firefly documentation', url: 'https://helpx.adobe.com/firefly/home.html' },
  audio: { label: 'Audacity Manual', url: 'https://manual.audacityteam.org/' },
  alt: { label: 'W3C WAI — Images Tutorial', url: 'https://www.w3.org/WAI/tutorials/images/' },
  mdn: { label: 'MDN — Learn Web Development', url: 'https://developer.mozilla.org/en-US/docs/Learn_web_development' },
  fetch: { label: 'MDN — Using the Fetch API', url: 'https://developer.mozilla.org/en-US/docs/Web/API/Fetch_API/Using_Fetch' },
  status: { label: 'MDN — HTTP response status codes', url: 'https://developer.mozilla.org/en-US/docs/Web/HTTP/Status' },
  nodeTests: { label: 'Node.js — Test runner', url: 'https://nodejs.org/api/test.html' },
  git: { label: 'Git — git diff', url: 'https://git-scm.com/docs/git-diff' },
  lighthouse: { label: 'Chrome for Developers — Lighthouse accessibility audits', url: 'https://developer.chrome.com/docs/lighthouse/accessibility' },
  typescript: { label: 'TypeScript Handbook', url: 'https://www.typescriptlang.org/docs/handbook/intro.html' },
  agents: { label: 'OpenAI — A practical guide to building agents', url: 'https://openai.com/business/guides-and-resources/a-practical-guide-to-building-ai-agents/' },
  n8n: { label: 'n8n — Error handling', url: 'https://docs.n8n.io/flow-logic/error-handling/' },
  evaluation: { label: 'OpenAI — Evaluation best practices', url: 'https://platform.openai.com/docs/guides/evaluation-best-practices' },
  provenance: { label: 'C2PA — Content credentials', url: 'https://c2pa.org/' },
};

