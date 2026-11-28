import { z } from 'zod';
import { lessonContent, type LessonContent } from './content.js';

export const sectionKinds = [
  'Introduction',
  'Learning objectives',
  'English theory',
  'Telugu theory',
  'Theory',
  'Important concepts',
  'Concepts',
  'Examples',
  'Practical demonstration',
  'Practical',
  'Video lecture',
  'Video',
  'PDF notes',
  'Exercises',
  'Prompt library',
  'Prompts',
  'Assignment',
  'Quiz',
  'Resources',
  'Summary',
] as const;

export type SectionKind = (typeof sectionKinds)[number];

export const canonicalSectionKinds: SectionKind[] = [
  'Introduction',
  'Learning objectives',
  'English theory',
  'Telugu theory',
  'Important concepts',
  'Examples',
  'Practical demonstration',
  'Video lecture',
  'PDF notes',
  'Exercises',
  'Prompt library',
  'Assignment',
  'Quiz',
  'Resources',
  'Summary',
];

export function sectionCategory(kind: string) {
  if (kind === 'Video' || kind === 'Video lecture') return 'video';
  if (kind === 'PDF notes') return 'pdf';
  if (kind === 'Quiz') return 'quiz';
  if (kind === 'Assignment') return 'assignment';
  if (kind === 'Resources') return 'resources';
  if (kind === 'Theory' || kind === 'English theory' || kind === 'Telugu theory') return 'theory';
  if (kind === 'Practical' || kind === 'Practical demonstration') return 'practical';
  if (kind === 'Concepts' || kind === 'Important concepts') return 'concepts';
  if (kind === 'Prompts' || kind === 'Prompt library') return 'prompts';
  return kind.toLowerCase().replace(/\s+/g, '-');
}

export function isReadingFile(mime: string) {
  return !mime.startsWith('video/') && !mime.startsWith('audio/');
}

export function isReadingSection(kind: string, hasReadingFiles: boolean) {
  const category = sectionCategory(kind);
  return category === 'pdf' || category === 'resources'
    || (hasReadingFiles && !['video', 'quiz', 'assignment'].includes(category));
}

const teluguTitles: Record<string, string> = {
  Introduction: 'పరిచయం',
  'Learning objectives': 'అభ్యాస లక్ష్యాలు',
  'English theory': 'ఆంగ్ల సిద్ధాంతం',
  'Telugu theory': 'తెలుగు సిద్ధాంతం',
  Theory: 'సిద్ధాంతం',
  'Important concepts': 'ముఖ్యమైన భావనలు & పదాలు',
  Concepts: 'ముఖ్య పదాలు & భావనలు',
  Examples: 'ఉదాహరణలు',
  'Practical demonstration': 'ప్రాయోగిక ప్రదర్శన',
  Practical: 'ప్రాయోగిక ప్రదర్శన',
  'Video lecture': 'వీడియో పాఠం',
  Video: 'వీడియో పాఠం',
  'PDF notes': 'PDF నోట్స్',
  Exercises: 'అభ్యాసాలు',
  'Prompt library': 'ప్రాంప్ట్ లైబ్రరీ',
  Prompts: 'ప్రాంప్ట్ లైబ్రరీ',
  Assignment: 'తరగతి అసైన్‌మెంట్',
  Quiz: 'క్విజ్ & మూల్యాంకనం',
  Resources: 'అదనపు వనరులు',
  Summary: 'సారాంశం',
};

export function sectionDisplayTitle(section: { kind: string; title: string }, language: 'en' | 'te') {
  if (language === 'te') {
    const defaultEn = section.kind.toLowerCase();
    if (section.title.toLowerCase() === defaultEn && teluguTitles[section.kind]) return teluguTitles[section.kind];
  }
  return section.title;
}

export function videoSource(value: string) {
  try {
    const url = new URL(value.trim());
    if (url.protocol !== 'https:' || url.username || url.password) return null;
    const youtube = ['www.youtube.com', 'youtube.com', 'm.youtube.com', 'youtu.be', 'www.youtube-nocookie.com'].includes(url.hostname);
    if (!youtube) {
      return /\.(mp4|webm|ogg|mov)$/i.test(url.pathname)
        ? { type: 'direct' as const, url: url.href, embedUrl: url.href }
        : null;
    }
    const video = url.hostname === 'youtu.be'
      ? url.pathname.slice(1).split('/')[0]
      : url.searchParams.get('v') ?? url.pathname.match(/^\/(?:embed|shorts|live)\/([\w-]+)/)?.[1];
    const playlist = url.searchParams.get('list');
    if (video && /^[\w-]{11}$/.test(video)) {
      const embedUrl = playlist && /^[\w-]{10,100}$/.test(playlist)
        ? 'https://www.youtube-nocookie.com/embed/' + video + '?list=' + playlist
        : 'https://www.youtube-nocookie.com/embed/' + video;
      return { type: 'youtube' as const, url: embedUrl, embedUrl, videoId: video, playlistId: playlist ?? undefined };
    }
    if (playlist && /^[\w-]{10,100}$/.test(playlist)) {
      const embedUrl = 'https://www.youtube-nocookie.com/embed/videoseries?list=' + playlist;
      return { type: 'youtube_playlist' as const, url: embedUrl, embedUrl, playlistId: playlist };
    }
  } catch {}
  return null;
}

export const resourceSchema = z.object({
  fileId: z.string().min(1).max(80),
  title: z.string().trim().min(1).max(180),
  description: z.string().max(1500).default(''),
  language: z.enum(['English', 'Telugu', 'Both']).default('Both'),
  download: z.boolean().default(true),
  visible: z.boolean().default(true),
});

export const sectionSchema = z.object({
  id: z.string().uuid(),
  kind: z.enum(sectionKinds),
  title: z.string().trim().min(1).max(180),
  en: z.string().max(24000),
  te: z.string().max(24000),
  required: z.boolean(),
  url: z.string().max(1500).default(''),
  duration: z.number().int().min(0).max(86400).default(0),
  files: z.array(resourceSchema).max(20),
  approval: z.boolean().default(false),
  minMarks: z.number().min(0).max(1000).default(0),
  aiGenerated: z.boolean().default(false),
});

export const sectionsSchema = z.array(sectionSchema).max(60).refine(
  rows => new Set(rows.map(row => row.id)).size === rows.length,
  'Section IDs must be unique',
);

export type Section = z.infer<typeof sectionSchema>;
export type Resource = z.infer<typeof resourceSchema>;

export type ReadinessCheck = { key: string; label: string; passed: boolean; detail: string };
export type ReadinessSummary = { ready: boolean; issues: string[]; checks: ReadinessCheck[] };

const placeholderPattern = /\b(lorem ipsum|todo|tbd|coming soon|placeholder text|sample content here)\b/i;

export function assessSectionReadiness(
  sections: Section[],
  quizzes: number,
  assignments: number,
  lessonFiles: { id: string; mime: string }[] = [],
  quizQuestionCount?: number,
): ReadinessSummary {
  const issues: string[] = [];
  const hasSections = sections.length > 0;
  const hasRequired = sections.some(s => s.required);
  if (!hasSections) issues.push('Add at least one learning section.');
  if (!hasRequired) issues.push('Choose at least one mandatory section.');

  let validVideos = true;
  let validPdfs = true;
  let validTexts = true;
  let validActivities = true;
  let noDuplicates = true;
  let noPlaceholders = true;

  for (const s of sections) {
    const cat = sectionCategory(s.kind);
    const hasVisibleFile = s.files.some(f => f.visible);
    const hasPdfFile = s.files.some(f => f.visible && (!lessonFiles.length || lessonFiles.some(lf => lf.id === f.fileId && lf.mime === 'application/pdf')));
    const hasVideoFile = s.files.some(f => f.visible && (!lessonFiles.length || lessonFiles.some(lf => lf.id === f.fileId && lf.mime.startsWith('video/'))));

    if (s.url && !videoSource(s.url)) {
      validVideos = false;
      issues.push(s.title + ' needs a supported HTTPS video URL.');
    }
    if (placeholderPattern.test(s.en) || placeholderPattern.test(s.te)) {
      noPlaceholders = false;
      issues.push(s.title + ' contains placeholder text.');
    }

    if (cat === 'quiz') {
      if (!quizzes || (quizQuestionCount !== undefined && quizQuestionCount < 2)) {
        validActivities = false;
        issues.push('Add a valid quiz with at least 2 questions for ' + s.title + '.');
      }
    } else if (cat === 'assignment') {
      if (!assignments) {
        validActivities = false;
        issues.push('Add an assignment for ' + s.title + '.');
      }
    } else if (cat === 'video') {
      if (!s.url && !hasVideoFile) {
        validVideos = false;
        issues.push(s.title + ' requires a YouTube/video link or uploaded video.');
      }
    } else if (cat === 'pdf') {
      if (!hasPdfFile) {
        validPdfs = false;
        issues.push(s.title + ' requires at least one visible PDF file.');
      }
    } else if (s.kind === 'English theory') {
      if (!s.en.trim() && !hasVisibleFile) {
        validTexts = false;
        issues.push('Add English theory content to ' + s.title + '.');
      }
    } else if (s.kind === 'Telugu theory') {
      if (!s.te.trim() && !hasVisibleFile) {
        validTexts = false;
        issues.push('Add Telugu theory content to ' + s.title + '.');
      }
    } else {
      if (!s.en.trim() && !s.te.trim() && !hasVisibleFile) {
        validTexts = false;
        issues.push('Add material to ' + s.title + '.');
      }
    }
  }

  for (const kind of ['Quiz', 'Assignment']) {
    if (sections.filter(s => sectionCategory(s.kind) === sectionCategory(kind)).length > 1) {
      noDuplicates = false;
      issues.push('Group this lesson’s activities in one ' + kind + ' section.');
    }
  }

  const hasEnglish = sections.some(s => s.en.trim().length > 0);
  const hasTelugu = sections.some(s => /[\u0c00-\u0c7f]/u.test(s.te));

  const checks: ReadinessCheck[] = [
    { key: 'sections', label: 'Structured sections', passed: hasSections, detail: hasSections ? sections.length + ' section(s) configured' : 'Add at least one section' },
    { key: 'mandatory', label: 'Sequential mandatory gate', passed: hasRequired, detail: hasRequired ? sections.filter(s => s.required).length + ' mandatory section(s)' : 'Mark at least one section mandatory' },
    { key: 'content', label: 'Substantive non-generic content', passed: validTexts && noPlaceholders, detail: validTexts && noPlaceholders ? 'All text sections populated cleanly' : 'Complete empty or placeholder sections' },
    { key: 'bilingual', label: 'Bilingual EN + TE coverage', passed: hasEnglish && hasTelugu, detail: (hasEnglish ? 'EN ready' : 'EN missing') + ' · ' + (hasTelugu ? 'TE ready' : 'TE missing') },
    { key: 'video', label: 'Video lectures valid', passed: validVideos, detail: validVideos ? 'All video sources valid' : 'Fix missing/invalid video links' },
    { key: 'pdf', label: 'PDF notes attached', passed: validPdfs, detail: validPdfs ? 'PDF sections ready' : 'Attach a visible PDF' },
    { key: 'activities', label: 'Assignments & quizzes linked', passed: validActivities && noDuplicates, detail: validActivities && noDuplicates ? 'Assessments ready' : 'Verify linked quiz/assignment records' },
  ];

  return { ready: issues.length === 0, issues, checks };
}

export function readiness(sections: Section[], quizzes: number, assignments: number, lessonFiles: { id: string; mime: string }[] = []) {
  return assessSectionReadiness(sections, quizzes, assignments, lessonFiles).issues;
}

function deterministicUuid(seed: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  let h3 = 0x85ebca6b;
  let h4 = 0xc2b2ae35;
  for (let i = 0; i < seed.length; i++) {
    const ch = seed.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (ch + i), 0x85ebca6b) >>> 0;
    h3 = Math.imul(h3 ^ (ch * 31), 0xc2b2ae35) >>> 0;
    h4 = Math.imul(h4 ^ (ch + 7), 0x27d4eb2f) >>> 0;
  }
  const hex = [h1, h2, h3, h4].map(n => n.toString(16).padStart(8, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export function legacyContentToSections(
  lessonId: string,
  rawContent: unknown,
  options: { hasQuizzes?: boolean; hasAssignments?: boolean; assignmentTitle?: string; assignmentEn?: string; assignmentTe?: string } = {},
): Section[] {
  const parsed = lessonContent.safeParse(rawContent);
  if (!parsed.success) {
    const obj = (rawContent && typeof rawContent === 'object' && !Array.isArray(rawContent) ? rawContent : {}) as Record<string, unknown>;
    const intro = typeof obj.introduction === 'string' ? obj.introduction : '';
    const introTe = typeof obj.introductionTe === 'string' ? obj.introductionTe : '';
    if (!intro && !introTe) return [];
    return [{
      id: deterministicUuid(lessonId + ':Introduction'),
      kind: 'Introduction',
      title: 'Introduction',
      en: intro,
      te: introTe,
      required: true,
      url: '',
      duration: 0,
      files: [],
      approval: false,
      minMarks: 0,
      aiGenerated: false,
    }];
  }
  const c: LessonContent = parsed.data;
  const make = (kind: SectionKind, title: string, en: string, te: string, required = true): Section => ({
    id: deterministicUuid(lessonId + ':' + kind),
    kind,
    title,
    en: en.trim(),
    te: te.trim(),
    required,
    url: '',
    duration: 0,
    files: [],
    approval: false,
    minMarks: 0,
    aiGenerated: false,
  });

  const sections: Section[] = [];
  sections.push(make('Introduction', 'Introduction', c.introduction, c.introductionTe ?? '', true));
  sections.push(make(
    'Learning objectives',
    'Learning objectives',
    c.objectives.map(item => '- ' + item).join('\n'),
    (c.objectivesTe ?? c.objectives).map(item => '- ' + item).join('\n'),
    false,
  ));
  sections.push(make('English theory', 'English theory', c.theoryEn.join('\n\n'), '', true));
  sections.push(make('Telugu theory', 'Telugu theory', '', c.theoryTe.join('\n\n'), false));

  const conceptsEn = [
    '### Key Terms',
    ...c.terms.map(t => `- **${t.term}**: ${t.meaning}`),
    ...(c.visual ? ['', `### ${c.visual.title.en}`, '| Concept | Explanation |', '| --- | --- |', ...c.visual.rows.map(r => `| ${r.label.en} | ${r.detail.en} |`)] : []),
  ].join('\n');
  const conceptsTe = [
    '### ముఖ్య పదాలు',
    ...c.terms.map(t => `- **${t.term}**: ${t.meaningTe ?? t.meaning}`),
    ...(c.visual ? ['', `### ${c.visual.title.te}`, '| అంశం | వివరణ |', '| --- | --- |', ...c.visual.rows.map(r => `| ${r.label.te || r.label.en} | ${r.detail.te || r.detail.en} |`)] : []),
  ].join('\n');
  sections.push(make('Important concepts', 'Important concepts', conceptsEn, conceptsTe, false));

  sections.push(make(
    'Examples',
    'Examples',
    c.examples.map(e => '- ' + e).join('\n'),
    (c.examplesTe ?? c.examples).map(e => '- ' + e).join('\n'),
    false,
  ));

  const practicalEn = [
    c.practical ? `**Lab Objective:** ${c.practical.goal.en}` : c.demonstration,
    `**Required Tools:**\n${c.tools.map(t => '- ' + t).join('\n')}`,
    ...(c.practical ? [
      `**Prerequisites:** ${c.practical.prerequisites.en}`,
      `**Sample Input:**\n\`\`\`\n${c.practical.input.en}\n\`\`\``,
    ] : []),
    `**Step-by-step Practice:**\n${c.steps.map((s, i) => `${i + 1}. ${s}`).join('\n')}`,
    ...(c.practical ? [
      `**Expected Output:**\n\`\`\`\n${c.practical.output.en}\n\`\`\``,
      `> [!NOTE]\n> **What the result shows:** ${c.practical.interpretation.en}`,
      `> [!WARNING]\n> **Common mistakes:** ${c.practical.mistakes.en}`,
    ] : []),
  ].join('\n\n');

  const practicalTe = [
    c.practical ? `**ప్రయోగ లక్ష్యం:** ${c.practical.goal.te}` : (c.demonstrationTe ?? c.demonstration),
    `**అవసరమైన సాధనాలు:**\n${c.tools.map(t => '- ' + t).join('\n')}`,
    ...(c.practical ? [
      `**ముందస్తు సిద్ధత:** ${c.practical.prerequisites.te}`,
      `**నమూనా ఇన్‌పుట్:**\n\`\`\`\n${c.practical.input.te}\n\`\`\``,
    ] : []),
    `**దశల వారీ అభ్యాసం:**\n${(c.stepsTe ?? c.steps).map((s, i) => `${i + 1}. ${s}`).join('\n')}`,
    ...(c.practical ? [
      `**ఆశించిన ఫలితం:**\n\`\`\`\n${c.practical.output.te}\n\`\`\``,
      `> [!NOTE]\n> **ఫలితం ఏమి చెబుతుంది:** ${c.practical.interpretation.te}`,
      `> [!WARNING]\n> **సాధారణ తప్పులు:** ${c.practical.mistakes.te}`,
    ] : []),
  ].join('\n\n');
  sections.push(make('Practical demonstration', 'Practical demonstration', practicalEn, practicalTe, true));

  sections.push(make(
    'Exercises',
    'Exercises',
    c.exercises.map((e, i) => `${i + 1}. ${e}`).join('\n'),
    (c.exercisesTe ?? c.exercises).map((e, i) => `${i + 1}. ${e}`).join('\n'),
    false,
  ));

  if (c.prompts.length) {
    sections.push(make(
      'Prompt library',
      'Prompt library',
      c.prompts.map((p, i) => `#### Prompt ${i + 1}\n\`\`\`text\n${p}\n\`\`\``).join('\n\n'),
      (c.promptsTe ?? c.prompts).map((p, i) => `#### అభ్యర్థన ${i + 1}\n\`\`\`text\n${p}\n\`\`\``).join('\n\n'),
      false,
    ));
  }

  sections.push(make(
    'Resources',
    'Resources',
    c.resources.map(r => `- [${r.label}](${r.url})`).join('\n'),
    c.resources.map(r => `- [${r.label}](${r.url})`).join('\n'),
    false,
  ));

  if (options.hasAssignments ?? Boolean(c.assignment)) {
    sections.push(make(
      'Assignment',
      options.assignmentTitle || 'Classroom assignment',
      options.assignmentEn ?? c.assignment,
      options.assignmentTe ?? c.assignmentTe ?? c.assignment,
      false,
    ));
  }

  if (options.hasQuizzes ?? true) {
    sections.push(make(
      'Quiz',
      'Lesson quiz',
      c.check.question,
      c.practical?.goal.te ?? c.check.question,
      false,
    ));
  }

  sections.push(make('Summary', 'Summary', c.summary, c.summaryTe ?? '', true));
  return sections;
}
