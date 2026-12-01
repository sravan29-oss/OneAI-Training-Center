import assert from 'node:assert/strict';
import test from 'node:test';
import JSZip from 'jszip';
import PDFDocument from 'pdfkit';
import {
  defaultAutoAssessmentPolicy,
  evaluateRubricDraft,
  extractAndRepairJson,
  matchesFillBlank,
  planQuestionDistribution,
  validateGeneratedAssessment,
} from '../shared/assessment.js';
import {
  detectCodeSignals,
  detectLanguageHint,
  extractDocxDetails,
  extractImageDetails,
  extractLessonTextDetails,
  extractMaterialByMime,
  extractPdfDetails,
  extractPptxDetails,
  extractVideoDetails,
} from '../server/content-extractor.js';
import { generateValidatedAssessment } from '../server/assessment-ai.js';
import { scoreAssessmentSubmission } from '../server/rules.js';

function buildPdf(text: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument();
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    doc.fontSize(13).text(text);
    doc.end();
  });
}

async function buildDocx(bodyXml: string): Promise<Buffer> {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"></Types>');
  zip.file('word/document.xml', `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${bodyXml}</w:body></w:document>`);
  return zip.generateAsync({ type: 'nodebuffer' });
}

async function buildPptx(slides: { num: number; text: string; notes?: string }[]): Promise<Buffer> {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"></Types>');
  zip.file('ppt/presentation.xml', '<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"></p:presentation>');
  for (const s of slides) {
    zip.file(`ppt/slides/slide${s.num}.xml`, `<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:p><a:r><a:t>${s.text}</a:t></a:r></a:p></p:sld>`);
    if (s.notes) {
      zip.file(`ppt/notesSlides/notesSlide${s.num}.xml`, `<p:notes xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:p><a:r><a:t>${s.notes}</a:t></a:r></a:p></p:notes>`);
    }
  }
  return zip.generateAsync({ type: 'nodebuffer' });
}

test('extractors parse PDF, DOCX tables/headings, numerically sorted PPTX slides/notes, and structured text lessons accurately', async () => {
  const pdfBuf = await buildPdf('Gradient descent iteratively minimizes loss by stepping opposite the gradient.');
  const pdfRes = await extractPdfDetails(pdfBuf, 'Gradient_Notes.pdf');
  assert.equal(pdfRes.ok, true);
  assert.equal(pdfRes.method, 'pdf-text');
  assert.match(pdfRes.text, /\[Gradient_Notes\.pdf · Page 1\]/);
  assert.match(pdfRes.text, /Gradient descent/i);

  const docxBuf = await buildDocx(
    '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Backpropagation</w:t></w:r></w:p>'
    + '<w:tr><w:tc><w:p><w:r><w:t>Layer</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Computes local gradients via chain rule.</w:t></w:r></w:p></w:tc></w:tr>',
  );
  const docxRes = await extractDocxDetails(docxBuf, 'DeepLearning.docx');
  assert.equal(docxRes.ok, true);
  assert.equal(docxRes.method, 'docx-xml');
  assert.match(docxRes.text, /Backpropagation/);
  assert.match(docxRes.text, /Layer \| Computes local gradients via chain rule\./);

  const pptxBuf = await buildPptx([
    { num: 10, text: 'Slide ten covers evaluation metrics including precision and recall.' },
    { num: 2, text: 'Slide two introduces token embeddings.', notes: 'Emphasize cosine similarity here.' },
  ]);
  const pptxRes = await extractPptxDetails(pptxBuf, 'Deck.pptx');
  assert.equal(pptxRes.ok, true);
  assert.ok(pptxRes.text.indexOf('Slide 2') < pptxRes.text.indexOf('Slide 10'), 'Slides must sort numerically (2 before 10)');
  assert.match(pptxRes.text, /Speaker notes: Emphasize cosine similarity/);

  const lessonRes = extractLessonTextDetails({
    id: 'lesson-1',
    day: 1,
    title: 'Prompt Engineering',
    content: {
      introduction: 'Prompt engineering structures clear instructions for large language models to follow accurately.',
      objectives: ['Design constrained prompts with examples'],
      theoryEn: ['Zero-shot prompting provides only instructions, while few-shot prompting adds curated input-output pairs.'],
      facultyNotes: 'INTERNAL_SECRET_FACULTY_NOTE_DO_NOT_LEAK',
    },
  });
  assert.equal(lessonRes.ok, true);
  assert.equal(lessonRes.text.includes('INTERNAL_SECRET_FACULTY_NOTE_DO_NOT_LEAK'), false);

  // Unrelated title/day change must preserve identical sourceHash
  const renamedLesson = extractLessonTextDetails({
    id: 'lesson-1',
    day: 9,
    title: 'Renamed Title Only',
    content: {
      introduction: 'Prompt engineering structures clear instructions for large language models to follow accurately.',
      objectives: ['Design constrained prompts with examples'],
      theoryEn: ['Zero-shot prompting provides only instructions, while few-shot prompting adds curated input-output pairs.'],
    },
  });
  assert.equal(lessonRes.sourceHash, renamedLesson.sourceHash);
});

test('image OCR, video transcription, and unsupported files report limitations instead of pretending success', async t => {
  const previousFetch = globalThis.fetch;
  const previousGemini = process.env.GEMINI_API_KEY;
  t.after(() => {
    globalThis.fetch = previousFetch;
    if (previousGemini === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = previousGemini;
  });

  delete process.env.GEMINI_API_KEY;
  delete process.env.TUTOR_API_KEY;
  delete process.env.OPENAI_API_KEY;

  const pngBytes = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
  const imgNoKey = await extractImageDetails(pngBytes, 'image/png', 'diagram.png');
  assert.equal(imgNoKey.ok, false);
  assert.match(imgNoKey.errorMessage ?? '', /GEMINI_API_KEY|vision/i);

  const mp4Bytes = Buffer.from('00000018667479706d703432', 'hex');
  const vidNoKey = await extractVideoDetails(mp4Bytes, 'video/mp4', 'lecture.mp4');
  assert.equal(vidNoKey.ok, false);
  assert.equal(vidNoKey.awaitingTranscript, true);
  assert.match(vidNoKey.errorMessage ?? '', /Awaiting transcript|GEMINI_API_KEY/i);

  const legacyDoc = await extractMaterialByMime({ name: 'old.doc', mime: 'application/msword', buffer: Buffer.from('d0cf11e0a1b11ae1', 'hex') });
  assert.equal(legacyDoc.ok, false);
  assert.match(legacyDoc.errorMessage ?? '', /\.doc/);

  // With GEMINI_API_KEY configured + multimodal response, image OCR and video transcript succeed
  process.env.GEMINI_API_KEY = 'unit-test-key';
  globalThis.fetch = async () => Response.json({
    candidates: [{
      content: {
        parts: [{
          text: JSON.stringify({
            extractedText: 'Transformer Self-Attention computes Query, Key, and Value scaled dot-product weights.',
            summary: 'Architecture diagram illustrating multi-head attention and residual connections.',
            limitations: [],
          }),
        }],
      },
    }],
  });

  const imgOk = await extractImageDetails(pngBytes, 'image/png', 'transformer.png');
  assert.equal(imgOk.ok, true);
  assert.equal(imgOk.method, 'image-ocr-gemini');
  assert.match(imgOk.text, /Self-Attention/);

  const vidOk = await extractVideoDetails(mp4Bytes, 'video/mp4', 'attention-lecture.mp4');
  assert.equal(vidOk.ok, true);
  assert.equal(vidOk.method, 'video-multimodal-gemini');
  assert.match(vidOk.text, /Query, Key, and Value/);
});

test('validator rejects duplicates, ungrounded hallucinations, coding questions on non-code lessons, and repairs malformed JSON', async t => {
  assert.equal(detectCodeSignals('Today we learn soft skills, empathy, and customer communication strategies.'), false);
  assert.equal(detectCodeSignals('```python\ndef softmax(logits):\n  return exp_vals / sum(exp_vals)\n```'), true);
  assert.equal(detectLanguageHint('కృత్రిమ మేధస్సు డేటా నుండి నమూనాలను నేర్చుకుంటుంది మరియు అంచనాలను ఇస్తుంది.'), 'te');

  assert.equal(defaultAutoAssessmentPolicy.timeLimitMinutes, 10);
  assert.equal(defaultAutoAssessmentPolicy.passPercent, 70);
  assert.equal(defaultAutoAssessmentPolicy.maxAttempts, 3);
  assert.equal(defaultAutoAssessmentPolicy.mcqCount, 10);

  const defaultDist = planQuestionDistribution(885, defaultAutoAssessmentPolicy, false);
  assert.equal(defaultDist.total, 10);
  assert.equal(defaultDist.byType.MCQ, 10);

  const shortDist = planQuestionDistribution(90, defaultAutoAssessmentPolicy, false);
  assert.equal(shortDist.byType.CODING, 0);
  assert.ok(shortDist.total < 12, 'Short lessons should scale question count down');

  const nonCodeText = '[Lesson · Page 1]\nSupervised learning pairs labeled training examples with target answers to train predictive models.';

  const invalidCoding = validateGeneratedAssessment({
    title: 'Supervised Learning Quiz',
    language: 'English',
    learningObjectives: ['Explain supervised learning'],
    keyConcepts: ['Labeled data', 'Predictive models'],
    questions: [
      {
        questionText: 'Write a sorting algorithm in Rust.',
        questionType: 'CODING',
        options: [],
        correctIndex: null,
        correctAnswer: 'fn sort() {}',
        explanation: 'Sorting arrays in Rust.',
        difficulty: 'ADVANCED',
        marks: 5,
        topic: 'Rust',
        sourceReference: 'Lesson · Page 1',
        rubric: 'Must compile cleanly',
        codingSpec: {
          language: 'rust',
          problemStatement: 'Sort integers ascending.',
          expectedInput: '[3,1]',
          expectedOutput: '[1,3]',
          constraints: '',
          starterCode: '',
          testCases: [{ input: '[3,1]', expectedOutput: '[1,3]' }],
        },
      },
      {
        questionText: 'What does supervised learning pair with labeled examples?',
        questionType: 'MCQ',
        options: ['Target answers', 'Random noise', 'Unlabeled images', 'Target answers'], // duplicate option!
        correctIndex: 0,
        correctAnswer: 'Target answers',
        explanation: 'Pairs training inputs with target labels.',
        difficulty: 'FOUNDATION',
        marks: 1,
        topic: 'Supervised learning',
        sourceReference: 'Lesson · Page 1',
      },
    ],
  }, { sourceText: nonCodeText, hasCodeSignals: false });
  assert.equal(invalidCoding.valid, false);

  const repairedRaw = extractAndRepairJson('```json\n{"a": 1, "b": [2, 3,],}\n```');
  assert.deepEqual(JSON.parse(repairedRaw), { a: 1, b: [2, 3] });

  // Test AI retry (429 backoff) + malformed JSON repair call recovery
  const previousFetch = globalThis.fetch;
  const previousGemini = process.env.GEMINI_API_KEY;
  t.after(() => {
    globalThis.fetch = previousFetch;
    if (previousGemini === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = previousGemini;
  });

  process.env.GEMINI_API_KEY = 'unit-test-key';
  let attempt = 0;
  globalThis.fetch = async () => {
    attempt++;
    if (attempt === 1) {
      return Response.json({ error: { status: 'RESOURCE_EXHAUSTED' } }, { status: 429 });
    }
    if (attempt === 2) {
      // Malformed JSON triggers repair pass
      return Response.json({ candidates: [{ content: { parts: [{ text: '{ "title": "Broken", ' }] } }] });
    }
    return Response.json({
      candidates: [{
        content: {
          parts: [{
            text: JSON.stringify({
              title: 'Supervised Learning Assessment',
              language: 'English',
              learningObjectives: ['Distinguish labeled training data from predictions'],
              keyConcepts: ['Supervised learning', 'Target answers', 'Predictive models'],
              questions: [
                {
                  questionText: 'In supervised learning, what are labeled training examples paired with?',
                  questionType: 'MCQ',
                  options: ['Target answers', 'Hardware interrupts', 'SQL schemas', 'Audio codecs'],
                  correctIndex: 0,
                  correctAnswer: 'Target answers',
                  explanation: 'The lesson notes that supervised learning pairs labeled examples with target answers.',
                  difficulty: 'FOUNDATION',
                  marks: 1,
                  topic: 'Labeled data',
                  sourceReference: 'Lesson · Page 1',
                },
                {
                  questionText: 'True or False: Supervised learning uses labeled examples to train predictive models.',
                  questionType: 'TRUE_FALSE',
                  options: ['True', 'False'],
                  correctIndex: 0,
                  correctAnswer: 'True',
                  explanation: 'Explicitly stated in the uploaded lesson content.',
                  difficulty: 'FOUNDATION',
                  marks: 1,
                  topic: 'Predictive models',
                  sourceReference: 'Lesson · Page 1',
                },
                {
                  questionText: 'Supervised learning trains ____ models from labeled training pairs.',
                  questionType: 'FILL_BLANK',
                  options: [],
                  correctIndex: null,
                  correctAnswer: 'predictive',
                  acceptedAnswers: ['predictive'],
                  explanation: 'The lesson states models trained from labeled examples are predictive models.',
                  difficulty: 'INTERMEDIATE',
                  marks: 2,
                  topic: 'Predictive modeling',
                  sourceReference: 'Lesson · Page 1',
                },
                {
                  questionText: 'Briefly explain how supervised learning uses labeled data.',
                  questionType: 'SHORT_ANSWER',
                  options: [],
                  correctIndex: null,
                  correctAnswer: 'It pairs labeled examples with target answers to train a predictive model.',
                  explanation: 'Core definition from page 1.',
                  difficulty: 'INTERMEDIATE',
                  marks: 3,
                  topic: 'Supervised learning mechanism',
                  sourceReference: 'Lesson · Page 1',
                  rubric: 'Must mention labeled examples and target answers used to train predictive models.',
                },
              ],
            }),
          }],
        },
      }],
    });
  };

  const pdfExtracted = await extractMaterialByMime({
    name: 'notes.txt',
    mime: 'text/plain',
    buffer: Buffer.from(nonCodeText, 'utf8'),
  });
  const res = await generateValidatedAssessment({
    courseTitle: 'AI Basics',
    moduleTitle: 'Week 1',
    lessonDay: 1,
    lessonTitle: 'Supervised Learning',
    extracted: pdfExtracted,
    retryDelayMs: 5,
  });

  assert.equal(attempt, 3, 'Should retry 429 once and then repair malformed JSON once');
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.equal(res.assessment.questions.length, 4);
  }
});

test('scoring helpers handle MCQ, fill-in-the-blank, and subjective rubric evaluation cleanly', () => {
  assert.equal(matchesFillBlank('  Predictive ', 'predictive'), true);
  assert.equal(matchesFillBlank('backpropagation', 'backprop|backpropagation'), true);
  assert.equal(matchesFillBlank('unsupervised', 'predictive'), false);

  const rubric = evaluateRubricDraft(
    'Supervised learning pairs labeled training examples with target answers to build predictive models.',
    'Supervised learning pairs labeled training examples with target answers.',
    'Must cover labeled examples, target answers, and predictive models.',
    5,
  );
  assert.ok(rubric.suggestedMarks >= 4);

  const scored = scoreAssessmentSubmission([
    {
      id: 'q1',
      questionType: 'MCQ',
      marks: 2,
      correctAnswerText: 'Alpha',
      rubric: '',
      options: [{ id: 'o1', correct: true }, { id: 'o2', correct: false }],
    },
    {
      id: 'q2',
      questionType: 'FILL_BLANK',
      marks: 2,
      correctAnswerText: 'gradient descent',
      rubric: '',
      options: [],
    },
    {
      id: 'q3',
      questionType: 'SHORT_ANSWER',
      marks: 4,
      correctAnswerText: 'Minimizes loss iteratively using slope',
      rubric: 'Must mention loss and gradient or slope',
      options: [],
    },
  ], {
    q1: { optionId: 'o1' },
    q2: { textAnswer: 'Gradient Descent' },
    q3: { textAnswer: 'It minimizes loss using the negative gradient slope at each iteration.' },
  });

  assert.equal(scored.totalMarks, 8);
  assert.equal(scored.gradingStatus, 'PENDING_REVIEW');
  assert.ok(scored.score >= 75);
});
