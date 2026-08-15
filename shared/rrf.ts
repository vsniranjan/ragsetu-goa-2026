export interface RankedItem<T> {
  key: string;
  value: T;
}

export interface FusedItem<T> extends RankedItem<T> {
  score: number;
}

export function reciprocalRankFusion<T>(
  rankings: ReadonlyArray<ReadonlyArray<RankedItem<T>>>,
  rankConstant = 2,
): FusedItem<T>[] {
  if (!Number.isFinite(rankConstant) || rankConstant <= 0) {
    throw new Error("The RRF rank constant must be a positive finite number.");
  }

  const fused = new Map<string, FusedItem<T> & { firstSeen: number }>();
  let firstSeen = 0;
  for (const ranking of rankings) {
    for (const [rank, item] of ranking.entries()) {
      const existing = fused.get(item.key);
      if (existing) existing.score += 1 / (rankConstant + rank);
      else fused.set(item.key, { ...item, score: 1 / (rankConstant + rank), firstSeen: firstSeen++ });
    }
  }

  return [...fused.values()]
    .sort((left, right) => right.score - left.score || left.firstSeen - right.firstSeen)
    .map(({ key, value, score }) => ({ key, value, score }));
}
