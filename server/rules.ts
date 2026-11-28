type ScoredQuestion = { id: string; options: { id: string; correct: boolean }[] };
export function calculateScore(questions: ScoredQuestion[], answers: Record<string, string>) {
  if (!questions.length) return 0;
  const correct = questions.filter(question => question.options.some(option => option.correct && option.id === answers[question.id])).length;
  return Math.round(100 * correct / questions.length);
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

