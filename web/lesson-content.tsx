import type { LessonContent } from '../shared/content';

export type LessonLanguage = 'en' | 'te';
const headings = {
  objectives: ['Learning objectives', 'అభ్యాస లక్ష్యాలు'], introduction: ['Introduction', 'పరిచయం'],
  theory: ['Theory', 'సిద్ధాంతం'], terms: ['Key terms', 'ముఖ్య పదాలు'],
  summary: ['Summary', 'సారాంశం'], practice: ['Practical demonstration', 'ప్రాయోగిక ప్రదర్శన'],
  goal: ['Lab objective', 'ప్రయోగ లక్ష్యం'], prerequisites: ['Prerequisites', 'ముందస్తు సిద్ధత'],
  input: ['Sample input', 'నమూనా ఇన్‌పుట్'], output: ['Expected output', 'ఆశించిన ఫలితం'],
  interpretation: ['What the result shows', 'ఫలితం ఏమి చెబుతుంది'], mistakes: ['Common mistakes', 'సాధారణ తప్పులు'],
  steps: ['Step-by-step practice', 'దశల వారీ అభ్యాసం'], examples: ['Real-world applications', 'నిజ జీవిత వినియోగాలు'],
  tools: ['Required tools', 'అవసరమైన సాధనాలు'], exercises: ['Exercises', 'అభ్యాసాలు'],
  prompts: ['Prompt library', 'కాపీ చేసుకోగల అభ్యర్థనలు'], assignment: ['Classroom assignment', 'తరగతి అసైన్‌మెంట్'],
  resources: ['Additional resources', 'అదనపు వనరులు'],
};
export const lessonHeading = (key: keyof typeof headings, language: LessonLanguage) => headings[key][language === 'te' ? 1 : 0];
export const translated = <T,>(language: LessonLanguage, en: T, te?: T) => language === 'te' ? te ?? en : en;
const list = (items: string[]) => items.map((item, i) => <li key={i}>{item}</li>);

export function LessonTheory({ c, language, staff }: { c: LessonContent; language: LessonLanguage; staff: boolean }) {
  const heading = (key: keyof typeof headings) => lessonHeading(key, language);
  return <div lang={language}>
    <h2>{heading('introduction')}</h2><p>{translated(language, c.introduction, c.introductionTe)}</p>
    <h2>{heading('objectives')}</h2><ul>{list(translated(language, c.objectives, c.objectivesTe))}</ul>
    <h2>{heading('theory')}</h2>{translated(language, c.theoryEn, c.theoryTe).map((text, i) => <p key={i}>{text}</p>)}
    <h2>{heading('terms')}</h2><dl>{c.terms.map(item => <div key={item.term}><dt lang="en">{item.term}</dt><dd>{translated(language, item.meaning, item.meaningTe)}</dd></div>)}</dl>
    <h2>{heading('summary')}</h2><p>{translated(language, c.summary, c.summaryTe)}</p>
    {staff && <section lang="en"><h2>Faculty teaching notes</h2><p>{c.facultyNotes}</p></section>}
  </div>;
}

const labKeys = ['goal', 'prerequisites', 'input', 'output', 'interpretation', 'mistakes'] as const;
function LabMaterial({ c, field, language }: { c: LessonContent; field: typeof labKeys[number]; language: LessonLanguage }) {
  const item = c.practical?.[field];
  if (!item) return null;
  return <section><h3>{lessonHeading(field, language)}</h3>{field === 'input' || field === 'output'
    ? <pre className="lesson-example">{item[language]}</pre> : <p>{item[language]}</p>}</section>;
}

function LearningVisual({ c, language }: { c: LessonContent; language: LessonLanguage }) {
  if (!c.visual) return <ol className="learning-flow">{list(c.diagram)}</ol>;
  const { kind, title, rows } = c.visual;
  return <figure className={'lesson-visual visual-' + kind}>
    <figcaption>{title[language]}</figcaption>
    {kind === 'table' ? <table><tbody>{rows.map((row, i) => <tr key={i}><th scope="row">{row.label[language]}</th><td>{row.detail[language]}</td></tr>)}</tbody></table> :
      <ol className="learning-flow">{rows.map((row, i) => <li key={i}><strong>{row.label[language]}</strong>
        {kind === 'network' && i === rows.length - 1 ? <div className="network-layers">{row.detail[language].split('→').map((layer, index) => <span key={index}>{layer.trim()}</span>)}</div> : <span>{row.detail[language]}</span>}
      </li>)}</ol>}
  </figure>;
}

export function LessonPractice({ c, language }: { c: LessonContent; language: LessonLanguage }) {
  const heading = (key: keyof typeof headings) => lessonHeading(key, language);
  return <div lang={language}>
    <h2>{heading('practice')}</h2>
    {c.practical ? <LabMaterial c={c} field="goal" language={language} /> : <p>{translated(language, c.demonstration, c.demonstrationTe)}</p>}
    <LearningVisual c={c} language={language} />
    <h3>{heading('tools')}</h3><ul lang="en">{list(c.tools)}</ul>
    <LabMaterial c={c} field="prerequisites" language={language} />
    <LabMaterial c={c} field="input" language={language} />
    <h3>{heading('steps')}</h3><ol>{list(translated(language, c.steps, c.stepsTe))}</ol>
    <LabMaterial c={c} field="output" language={language} />
    <LabMaterial c={c} field="interpretation" language={language} />
    <LabMaterial c={c} field="mistakes" language={language} />
    <h3>{heading('examples')}</h3><ul>{list(translated(language, c.examples, c.examplesTe))}</ul>
    <h3>{heading('exercises')}</h3><ul>{list(translated(language, c.exercises, c.exercisesTe))}</ul>
  </div>;
}

export function lessonNotes(title: string, c: LessonContent, language: LessonLanguage) {
  const section = (key: keyof typeof headings, ...parts: string[]) => ['## ' + lessonHeading(key, language), ...parts];
  return [
    '# ' + title, translated(language, c.introduction, c.introductionTe),
    ...section('objectives', ...translated(language, c.objectives, c.objectivesTe)),
    ...section('theory', ...translated(language, c.theoryEn, c.theoryTe)),
    ...section('terms', ...c.terms.map(term => term.term + ' — ' + translated(language, term.meaning, term.meaningTe))),
    ...section('tools', ...c.tools),
    ...labKeys.slice(0, 3).flatMap(key => c.practical ? section(key, c.practical[key][language]) : []),
    ...section('steps', ...translated(language, c.steps, c.stepsTe).map((step, index) => (index + 1) + '. ' + step)),
    ...labKeys.slice(3).flatMap(key => c.practical ? section(key, c.practical[key][language]) : []),
    ...section('examples', ...translated(language, c.examples, c.examplesTe)),
    ...section('exercises', ...translated(language, c.exercises, c.exercisesTe)),
    ...section('prompts', ...translated(language, c.prompts, c.promptsTe)),
    ...section('assignment', translated(language, c.assignment, c.assignmentTe)),
    ...section('summary', translated(language, c.summary, c.summaryTe)),
    ...section('resources', ...c.resources.map(resource => '[' + resource.label + '](' + resource.url + ')')),
  ].join('\n\n');
}

