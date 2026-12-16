/**
 * Splits text into overlapping chunks (default 500 chars, 50 overlap).
 * Chunk ends are pulled back to the nearest whitespace when one exists in the
 * last 20% of the window, so words are not cut in half.
 */
export function chunkText(text: string, chunkSize = 500, overlap = 50): string[] {
  if (overlap >= chunkSize) throw new Error('overlap must be smaller than chunkSize');

  const clean = text
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!clean) return [];

  const chunks: string[] = [];
  let start = 0;
  while (start < clean.length) {
    let end = Math.min(start + chunkSize, clean.length);
    if (end < clean.length) {
      const lastSpace = clean.lastIndexOf(' ', end);
      const lastBreak = clean.lastIndexOf('\n', end);
      const boundary = Math.max(lastSpace, lastBreak);
      if (boundary > start + chunkSize * 0.8) end = boundary;
    }
    const chunk = clean.slice(start, end).trim();
    if (chunk) chunks.push(chunk);
    if (end >= clean.length) break;
    start = end - overlap;
  }
  return chunks;
}
