import type { KeptValue } from '#/lib/kept-value.ts'

/** The sum a Guest last saw for their seats, and for which Units. */
export interface SeenSum {
  units: string
  cents: number
}

const BILLS_KEPT = 5

/**
 * Who is on each Unit these seats have a part of. The same Units at another
 * sum: the Host changed a price, the tip, the discount or the service charge.
 */
export function unitsSeen(
  assignments: ReadonlyArray<{
    itemId: string
    unitIndex: number
    participantId: string
  }>,
  seatIds: readonly string[],
): string {
  const members = new Map<string, string[]>()
  for (const { itemId, unitIndex, participantId } of assignments) {
    const key = `${itemId}:${unitIndex}`
    members.set(key, [...(members.get(key) ?? []), participantId])
  }
  return [...members]
    .filter(([, ids]) => ids.some((id) => seatIds.includes(id)))
    .map(([key, ids]) => `${key}=${ids.sort().join('+')}`)
    .sort()
    .join(',')
}

/** What the same Units cost when last seen; null when there is no news. */
export function sumBefore(seen: SeenSum | null, now: SeenSum): number | null {
  if (!seen || seen.units !== now.units || seen.cents === now.cents) return null
  return seen.cents
}

/** Per bill, on this phone; only the last few bills are kept. */
export function createSeenSums(kept: KeptValue) {
  function all(): Array<[string, SeenSum]> {
    try {
      const rows: unknown = JSON.parse(kept.read() ?? '[]')
      return Array.isArray(rows) ? (rows as Array<[string, SeenSum]>) : []
    } catch {
      return []
    }
  }
  return {
    read: (billId: string): SeenSum | null =>
      all().find(([id]) => id === billId)?.[1] ?? null,
    write(billId: string, seen: SeenSum) {
      const others = all().filter(([id]) => id !== billId)
      kept.write(
        JSON.stringify([[billId, seen], ...others].slice(0, BILLS_KEPT)),
      )
    },
  }
}
