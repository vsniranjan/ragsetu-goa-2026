export type ChunkKind = "passage" | "sentence-window" | "token-overflow";

export interface Chunk {
  id: string;
  parentId: string;
  kind: ChunkKind;
  text: string;
  startToken: number;
  endToken: number;
}

export interface ChunkOptions {
  shortPassageTokens: number;
  targetTokens: number;
  maxTokens: number;
  overlapTokens: number;
}

export const DEFAULT_CHUNK_OPTIONS: ChunkOptions = {
  shortPassageTokens: 180,
  targetTokens: 140,
  maxTokens: 180,
  overlapTokens: 32,
};

function words(text: string): string[] {
  const segmenter = new Intl.Segmenter("en", { granularity: "word" });
  return [...segmenter.segment(text)]
    .filter((segment) => segment.isWordLike)
    .map((segment) => segment.segment);
}

function sentences(text: string): string[] {
  const segmenter = new Intl.Segmenter("en", { granularity: "sentence" });
  return [...segmenter.segment(text)]
    .map((segment) => segment.segment.trim())
    .filter(Boolean);
}

function chunkId(parentId: string, index: number, kind: ChunkKind): string {
  return `${parentId}:${kind}:${index}`;
}

function tokenOverflow(
  text: string,
  parentId: string,
  offset: number,
  options: ChunkOptions,
): Chunk[] {
  const tokens = words(text);
  const step = Math.max(1, options.maxTokens - options.overlapTokens);
  const chunks: Chunk[] = [];

  for (let start = 0; start < tokens.length; start += step) {
    const end = Math.min(start + options.maxTokens, tokens.length);
    chunks.push({
      id: chunkId(parentId, offset + chunks.length, "token-overflow"),
      parentId,
      kind: "token-overflow",
      text: tokens.slice(start, end).join(" "),
      startToken: start,
      endToken: end,
    });
    if (end === tokens.length) break;
  }
  return chunks;
}

export function chunkPassage(
  text: string,
  parentId: string,
  options: ChunkOptions = DEFAULT_CHUNK_OPTIONS,
): Chunk[] {
  const normalized = text.replace(/\s+/gu, " ").trim();
  if (!normalized) return [];

  const passageTokens = words(normalized);
  if (passageTokens.length <= options.shortPassageTokens) {
    return [
      {
        id: chunkId(parentId, 0, "passage"),
        parentId,
        kind: "passage",
        text: normalized,
        startToken: 0,
        endToken: passageTokens.length,
      },
    ];
  }

  const units = sentences(normalized);
  if (units.length <= 1) return tokenOverflow(normalized, parentId, 0, options);

  const chunks: Chunk[] = [];
  let sentenceIndex = 0;
  let globalToken = 0;

  while (sentenceIndex < units.length) {
    const window: string[] = [];
    let windowTokens = 0;
    let cursor = sentenceIndex;

    while (cursor < units.length) {
      const candidateTokens = words(units[cursor]!).length;
      if (window.length > 0 && windowTokens + candidateTokens > options.maxTokens) break;
      if (candidateTokens > options.maxTokens) {
        if (window.length === 0) {
          const overflow = tokenOverflow(units[cursor]!, parentId, chunks.length, options);
          chunks.push(...overflow);
          globalToken += candidateTokens;
          cursor += 1;
        }
        break;
      }
      window.push(units[cursor]!);
      windowTokens += candidateTokens;
      cursor += 1;
      if (windowTokens >= options.targetTokens) break;
    }

    if (window.length > 0) {
      chunks.push({
        id: chunkId(parentId, chunks.length, "sentence-window"),
        parentId,
        kind: "sentence-window",
        text: window.join(" "),
        startToken: globalToken,
        endToken: globalToken + windowTokens,
      });
      globalToken += words(units[sentenceIndex]!).length;
      sentenceIndex = Math.max(sentenceIndex + 1, cursor - 1);
    } else {
      sentenceIndex = Math.max(sentenceIndex + 1, cursor);
    }
  }

  return chunks;
}

