/**
 * The merges that took a seat where it is now, first to last (Мими → Мари →
 * Мария); empty when it was never merged away.
 */
export function mergeChain<TMerge extends { fromId: string; intoId: string }>(
  merges: readonly TMerge[],
  seatId: TMerge['fromId'],
): TMerge[] {
  const chain: TMerge[] = []
  const newestFirst = [...merges].reverse()
  let from: string = seatId
  // At most one hop per merge: a chain never loops forever.
  while (chain.length <= merges.length) {
    // The latest: a seat may have been merged, brought back and merged again.
    const next = newestFirst.find((merge) => merge.fromId === from)
    if (!next) break
    chain.push(next)
    from = next.intoId
  }
  return chain
}
