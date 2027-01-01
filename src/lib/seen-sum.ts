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

/**
 * What the people in the Pay step's big number owe in all, paid or not: this
 * phone's seats as one, and each other person the Guest picked.
 */
export type SumParts = Readonly<Record<string, number>>

/**
 * The parts to compare with from now on. Picking or dropping a person is the
 * Guest's own tap, no news: a new part starts at what it is now.
 */
export function seenParts(seen: SumParts, now: SumParts): SumParts {
  return Object.fromEntries(
    Object.entries(now).map(([id, cents]) => [id, seen[id] ?? cents]),
  )
}

const total = (parts: SumParts) =>
  Object.values(parts).reduce((sum, cents) => sum + cents, 0)

/**
 * What the number (`cents`, still to pay) was before somebody else moved it;
 * null if nobody did. Money that came in changes no Share, so it is no news.
 */
export function numberBefore(
  seen: SumParts,
  now: SumParts,
  cents: number,
): number | null {
  const moved = total(now) - total(seenParts(seen, now))
  const before = Math.max(0, cents - moved)
  return before === cents ? null : before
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
