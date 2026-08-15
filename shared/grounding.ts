import type { AnswerClaim, Citation } from "./contracts";

function normalize(value: string): string {
  return value
    .normalize("NFKC")
    .replace(/[‐‑‒–—―−]/gu, "-")
    .replace(/[“”]/gu, '"')
    .replace(/[‘’]/gu, "'")
    .replace(/\s+/gu, " ")
    .trim()
    .toLocaleLowerCase();
}

export interface GroundingResult {
  grounded: boolean;
  failures: string[];
}

export function validateGrounding(claims: AnswerClaim[], citations: Citation[]): GroundingResult {
  const byId = new Map(citations.map((citation) => [citation.id, citation]));
  const failures: string[] = [];

  for (const [claimIndex, claim] of claims.entries()) {
    const missing = claim.citationIds.filter((id) => !byId.has(id));
    if (missing.length > 0) {
      failures.push(`Claim ${claimIndex + 1} cites missing sources: ${missing.join(", ")}.`);
      continue;
    }
    const quote = normalize(claim.evidenceQuote);
    const quoteExists = claim.citationIds.some((id) => {
      const citation = byId.get(id)!;
      return normalize(citation.text).includes(quote) || normalize(citation.englishText).includes(quote);
    });
    if (!quoteExists) failures.push(`Claim ${claimIndex + 1} has no exact evidence quotation.`);
  }

  return { grounded: failures.length === 0, failures };
}
