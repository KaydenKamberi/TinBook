// Split chapter text into pieces small enough for the speech engines.
//
// Kokoro silently truncates input past ~510 tokens, and both engines sound
// best when fed whole sentences, so we group sentences into chunks of at most
// `maxChars` characters and mark where paragraphs end (longer pause there).

const SENTENCE_END = /(?<=[.!?…]["'”’)\]]*)\s+(?=["'“‘(\[]*[A-Z0-9])/u;

/** Split one paragraph into sentences (keeps the punctuation). */
export function splitSentences(paragraph) {
  const text = paragraph.replace(/\s+/g, " ").trim();
  if (!text) return [];
  return text.split(SENTENCE_END).map((s) => s.trim()).filter(Boolean);
}

/** Break a single over-long sentence at commas/semicolons, then at spaces. */
function splitLong(sentence, maxChars) {
  if (sentence.length <= maxChars) return [sentence];
  const parts = [];
  let current = "";
  const clauses = sentence.split(/(?<=[,;:—])\s+/u);
  for (const clause of clauses) {
    if (clause.length > maxChars) {
      if (current) {
        parts.push(current);
        current = "";
      }
      let rest = clause;
      while (rest.length > maxChars) {
        let cut = rest.lastIndexOf(" ", maxChars);
        if (cut <= 0) cut = maxChars;
        parts.push(rest.slice(0, cut).trim());
        rest = rest.slice(cut).trim();
      }
      current = rest;
      continue;
    }
    const joined = current ? `${current} ${clause}` : clause;
    if (joined.length > maxChars) {
      parts.push(current);
      current = clause;
    } else {
      current = joined;
    }
  }
  if (current) parts.push(current);
  return parts.filter(Boolean);
}

/**
 * Split chapter text (paragraphs separated by blank lines) into speech chunks.
 * @param {string} text
 * @param {number} maxChars
 * @returns {{text: string, paragraphEnd: boolean}[]}
 */
export function chunkText(text, maxChars = 300) {
  const chunks = [];
  const paragraphs = String(text ?? "").split(/\n\s*\n/);
  for (const paragraph of paragraphs) {
    const pieces = [];
    let current = "";
    for (const sentence of splitSentences(paragraph)) {
      for (const piece of splitLong(sentence, maxChars)) {
        const joined = current ? `${current} ${piece}` : piece;
        if (joined.length > maxChars && current) {
          pieces.push(current);
          current = piece;
        } else {
          current = joined;
        }
      }
    }
    if (current) pieces.push(current);
    pieces.forEach((piece, i) => {
      chunks.push({ text: piece, paragraphEnd: i === pieces.length - 1 });
    });
  }
  return chunks;
}

/** Rough listening time for `words` at an average narration pace. */
export function estimateMinutes(words) {
  return Math.max(1, Math.round((Number(words) || 0) / 155));
}
