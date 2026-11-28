import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import type { LessonContent } from '../shared/content';
import { useData } from './api';
import { Data, Empty } from './ui';

const practicalFields = [
  ['goal', 'Lab objective'], ['prerequisites', 'Prerequisites'], ['input', 'Sample input'], ['output', 'Expected output'],
  ['interpretation', 'What the result shows'], ['mistakes', 'Common mistakes'],
] as const;

type Bilingual = { en: string; te: string };
const string = (value: unknown) => typeof value === 'string' ? value : '';
const enTe = (en?: unknown, te?: unknown) => ({ en: string(en), te: string(te) });
const array = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const paragraphs = (items: unknown) => array(items).filter(item => typeof item === 'string').join('\n\n');
const lines = (items: unknown) => array(items).filter(item => typeof item === 'string').join('\n');

function BilingualField({ label, name, values, rows = 3 }: { label: string; name: string; values: Bilingual; rows?: number }) {
  return <div className="editor-columns">
    <label>{label} (English)<textarea name={name + 'En'} defaultValue={values.en} rows={rows} lang="en" /></label>
    <label>{label} (Telugu)<textarea name={name + 'Te'} defaultValue={values.te} rows={rows} lang="te" /></label>
  </div>;
}

function RowEditor({ title, columns, initial }: { title: string; columns: { name: string; label: string; type?: 'url' }[]; initial: string[][] }) {
  const [rows, setRows] = useState(() => (initial.length ? initial : [[]]).map((values, id) => ({ id, values })));
  const nextId = useRef(rows.length);
  return <fieldset className="editor-group">
    <legend>{title}</legend>
    {rows.map(({ id, values }, index) => <div className="editor-record" key={id}>
      <div className="editor-columns">{columns.map((column, i) => <label key={column.name}>{column.label}<input name={column.name} type={column.type ?? 'text'} defaultValue={values[i] ?? ''} /></label>)}</div>
      <button type="button" className="button secondary" onClick={() => setRows(items => items.filter(item => item.id !== id))} aria-label={'Remove ' + title.toLowerCase() + ' row ' + (index + 1)}>Remove row</button>
    </div>)}
    <button type="button" className="button secondary" onClick={() => setRows(items => [...items, { id: nextId.current++, values: [] }])}>Add row</button>
  </fieldset>;
}
const termColumns = [{ name: 'termName', label: 'Technical term' }, { name: 'termEn', label: 'Definition (English)' }, { name: 'termTe', label: 'Definition (Telugu)' }];
const resourceColumns = [{ name: 'resourceLabel', label: 'Resource title' }, { name: 'resourceUrl', label: 'HTTPS link', type: 'url' as const }];
const visualColumns = [{ name: 'captionEn', label: 'Label (English)' }, { name: 'descriptionEn', label: 'Explanation (English)' }, { name: 'captionTe', label: 'Label (Telugu)' }, { name: 'descriptionTe', label: 'Explanation (Telugu)' }];

export function LessonFields({ content }: { content?: unknown }) {
  const c = record(content);
  const practical = record(c.practical);
  const visual = record(c.visual);
  const visualTitle = record(visual.title);
  const check = record(c.check);
  return <>
    <details className="editor-group" open><summary>Introduction, objectives, and theory</summary>
      <BilingualField label="Introduction" name="introduction" values={enTe(c?.introduction, c?.introductionTe)} />
      <BilingualField label="Objectives, one per line" name="objectives" values={enTe(lines(c?.objectives), lines(c?.objectivesTe))} />
      <BilingualField label="Theory, separate paragraphs with blank lines" name="theory" values={enTe(paragraphs(c?.theoryEn), paragraphs(c?.theoryTe))} rows={9} />
      <BilingualField label="Summary" name="summary" values={enTe(c?.summary, c?.summaryTe)} />
      <RowEditor title="Terminology" columns={termColumns} initial={array(c.terms).map(record).map(term => [string(term.term), string(term.meaning), string(term.meaningTe)])} />
    </details>
    <details className="editor-group"><summary>Practical demonstration and examples</summary>
      {practicalFields.map(([name, label]) => {
        const value = record(practical[name]);
        return <BilingualField key={name} label={label} name={name} values={enTe(value.en ?? (name === 'goal' ? c.demonstration : undefined), value.te ?? (name === 'goal' ? c.demonstrationTe : undefined))} />;
      })}
      <BilingualField label="Steps, one per line" name="steps" values={enTe(lines(c?.steps), lines(c?.stepsTe))} rows={6} />
      <BilingualField label="Examples, one per line" name="examples" values={enTe(lines(c?.examples), lines(c?.examplesTe))} />
      <label>Tools, one per line<textarea name="tools" defaultValue={lines(c?.tools)} rows={3} /></label>
      <BilingualField label="Prompts, separate prompts with blank lines" name="prompts" values={enTe(paragraphs(c?.prompts), paragraphs(c?.promptsTe))} />
      <BilingualField label="Exercises, one per line" name="exercises" values={enTe(lines(c?.exercises), lines(c?.exercisesTe))} />
      <BilingualField label="Classroom assignment" name="assignment" values={enTe(c?.assignment, c?.assignmentTe)} />
    </details>
    <details className="editor-group"><summary>Visual, resources, and faculty notes</summary>
      <label>Visual layout<select name="visualKind" defaultValue={string(visual.kind) || 'flow'}><option value="flow">Flowchart</option><option value="table">Comparison table</option><option value="nested">Nested categories</option><option value="network">Network layers</option></select></label>
      <BilingualField label="Visual title" name="visualTitle" values={enTe(visualTitle.en, visualTitle.te)} rows={2} />
      <RowEditor title="Visual rows" columns={visualColumns} initial={array(visual.rows).map(record).map(row => {
        const label = record(row.label);
        const detail = record(row.detail);
        return [string(label.en), string(detail.en), string(label.te), string(detail.te)];
      })} />
      <RowEditor title="Resources" columns={resourceColumns} initial={array(c.resources).map(record).map(resource => [string(resource.label), string(resource.url)])} />
      <label>Faculty teaching notes<textarea name="facultyNotes" rows={4} defaultValue={string(c.facultyNotes)} /></label>
      <label>Reflection activity<textarea name="checkQuestion" rows={2} defaultValue={string(check.question)} /></label>
      <label>Reflection explanation<textarea name="checkAnswer" rows={2} defaultValue={string(check.answer)} /></label>
    </details>
  </>;
}

const field = (form: FormData, key: string) => String(form.get(key) ?? '').trim();
const optional = <T,>(items: T[]) => items.length ? items : undefined;
function collectRows(form: FormData, columns: { name: string }[]) {
  const values = columns.map(column => form.getAll(column.name).map(value => String(value).trim()));
  return values[0].map((_, index) => values.map(column => column[index] ?? '')).filter(row => row.some(Boolean));
}

export function readLessonFields(form: FormData, previous?: LessonContent) {
  const text = (key: string) => field(form, key);
  const pair = (name: string) => enTe(text(name + 'En'), text(name + 'Te'));
  const list = (key: string, paragraphs = false) => text(key).split(paragraphs ? /\r?\n\s*\r?\n/ : /\r?\n/).map(item => item.trim()).filter(Boolean);
  const terms = collectRows(form, termColumns).map(([term, meaning, meaningTe]) => ({ term, meaning, meaningTe: meaningTe || undefined }));
  const resources = collectRows(form, resourceColumns).map(([label, url]) => ({ label, url }));
  const visualTitle = pair('visualTitle');
  const visualRows = collectRows(form, visualColumns).map(([labelEn, detailEn, labelTe, detailTe]) => ({ label: enTe(labelEn, labelTe), detail: enTe(detailEn, detailTe) }));
  const visual = visualRows.length || visualTitle.en || visualTitle.te ? { kind: text('visualKind'), title: visualTitle, rows: visualRows } : undefined;
  const practical = Object.fromEntries(practicalFields.map(([key]) => [key, pair(key)]));
  const hasPractical = Boolean(previous?.practical) || Object.entries(practical).some(([key, value]) => key !== 'goal' && (value.en || value.te));
  const steps = list('stepsEn');
  return {
    edition: previous?.edition, introduction: text('introductionEn'), introductionTe: text('introductionTe') || undefined,
    objectives: list('objectivesEn'), objectivesTe: optional(list('objectivesTe')),
    theoryEn: list('theoryEn', true), theoryTe: list('theoryTe', true), terms, resources,
    demonstration: text('goalEn'), demonstrationTe: text('goalTe') || undefined,
    examples: list('examplesEn'), examplesTe: optional(list('examplesTe')), steps, stepsTe: optional(list('stepsTe')),
    diagram: previous?.diagram ?? (visual?.rows.length ? visual.rows.map(row => row.label.en) : steps),
    tools: list('tools'), prompts: list('promptsEn', true), promptsTe: optional(list('promptsTe', true)),
    exercises: list('exercisesEn'), exercisesTe: optional(list('exercisesTe')),
    assignment: text('assignmentEn'), assignmentTe: text('assignmentTe') || undefined,
    summary: text('summaryEn'), summaryTe: text('summaryTe') || undefined, facultyNotes: text('facultyNotes'),
    check: { question: text('checkQuestion') || text('goalEn'), answer: text('checkAnswer') || text('interpretationEn') },
    practical: hasPractical ? practical : undefined, visual,
  };
}

export type QuestionForm = { text: string; explanation: string; difficulty: string; options: string[]; correct: number };
export const blankQuestion = (): QuestionForm => ({ text: '', explanation: '', difficulty: 'FOUNDATION', options: ['', '', '', ''], correct: 0 });
export function QuizFields({ questions, onChange }: { questions: QuestionForm[]; onChange: (items: QuestionForm[]) => void }) {
  const update = (index: number, changes: Partial<QuestionForm>) => onChange(questions.map((question, i) => i === index ? { ...question, ...changes } : question));
  return <div className="stack">
    {questions.map((question, index) => <fieldset className="editor-group" key={index}>
      <legend>Question {index + 1}</legend>
      <label>Question text<textarea required value={question.text} rows={2} onChange={event => update(index, { text: event.target.value })} /></label>
      <div className="editor-columns">{question.options.map((option, optionIndex) => <label key={optionIndex}>Option {optionIndex + 1}<input required value={option} onChange={event => update(index, { options: question.options.map((value, i) => i === optionIndex ? event.target.value : value) })} /></label>)}</div>
      <div className="editor-columns"><label>Correct option<select value={question.correct} onChange={event => update(index, { correct: Number(event.target.value) })}>{question.options.map((_, i) => <option value={i} key={i}>Option {i + 1}</option>)}</select></label>
      <label>Difficulty<select value={question.difficulty} onChange={event => update(index, { difficulty: event.target.value })}><option value="FOUNDATION">Foundation</option><option value="APPLICATION">Application</option><option value="SYNTHESIS">Synthesis</option></select></label></div>
      <label>Answer explanation<textarea required value={question.explanation} rows={2} onChange={event => update(index, { explanation: event.target.value })} /></label>
      <div className="actions">{question.options.length < 4 && <button className="button secondary" type="button" onClick={() => update(index, { options: [...question.options, ''] })}>Add option</button>}<button className="button secondary" type="button" disabled={questions.length <= 2} onClick={() => onChange(questions.filter((_, i) => i !== index))}>Remove question</button></div>
    </fieldset>)}
    <button className="button secondary" type="button" disabled={questions.length >= 100} onClick={() => onChange([...questions, blankQuestion()])}>Add question</button>
  </div>;
}

type QualityRow = { id: string; day: number; week: number; title: string; theory: boolean; practical: boolean; assignment: boolean; quiz: boolean; language: boolean; material: boolean; complete: boolean; questions: number; duplicates: string[] };
type QualityCourse = { id: string; title: string; lessons: QualityRow[] };
const checks = [['theory', 'Theory'], ['practical', 'Lab'], ['assignment', 'Assignment'], ['quiz', 'Quiz'], ['language', 'Bilingual'], ['material', 'Learning materials']] as const;

export function CurriculumQualityReport() {
  const [open, setOpen] = useState(false);
  const query = useData<QualityCourse[]>('/staff/curriculum-quality', open);
  return <details className="card expandable" onToggle={event => setOpen(event.currentTarget.open)}><summary>Curriculum quality report</summary>
    {open && <Data query={query}>{courses => courses.length ? courses.map(course => <section className="spaced" key={course.id}>
      <h2>{course.title}</h2><p>{course.lessons.filter(lesson => lesson.complete).length} of {course.lessons.length} lessons meet content checks.</p>
      <div className="table-wrap"><table><thead><tr><th>Lesson</th>{checks.map(([key, label]) => <th key={key}>{label}</th>)}<th>Status</th></tr></thead><tbody>
      {course.lessons.map(lesson => <tr key={lesson.id}><th scope="row"><Link to={'/app/lessons/' + lesson.id}>Day {lesson.day} · {lesson.title}</Link></th>
        {checks.map(([key]) => <td key={key}>{lesson[key] ? (key === 'quiz' ? lesson.questions + ' questions' : 'Ready') : 'Needs review'}</td>)}
        <td><strong>{lesson.complete ? 'Complete' : 'Incomplete'}</strong>{!!lesson.duplicates.length && <small>Repeated {lesson.duplicates.join(', ').toLowerCase()}</small>}</td>
      </tr>)}</tbody></table></div>
    </section>) : <Empty>No courses are available for review.</Empty>}</Data>}
  </details>;
}

