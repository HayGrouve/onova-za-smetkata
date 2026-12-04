import { ConvexError } from 'convex/values'
import type { Doc } from '../_generated/dataModel'
import type { MutationCtx } from '../_generated/server'
import { GUEST_FLOW_MESSAGES } from '../../shared/guest-flow-messages'
import { hashSessionToken } from './seats'

/**
 * What the bill remembers when a seat changes hands outside a normal pick:
 * „Не съм …“ that can be undone („Върни“), seats the Host freed for another
 * phone („Освободи мястото“), and the merges a phone may be told about.
 * Never sent to a browser except through `mergesOfSeats`.
 */

/** How long „Върни“ can put a seat back after „Не съм …“. */
export const SEAT_RESTORE_WINDOW_MS = 2 * 60_000
const RELEASED_SEATS_KEPT = 10

/** How long a phone whose seat the Host freed may not take it back alone. */
export const FREED_SESSION_MS = 10 * 60_000
const FREED_SESSIONS_KEPT = 20

type ReleasedSeat = NonNullable<Doc<'bills'>['releasedSeats']>[number]

/** „Не съм Иван“ took a Self-added seat off the bill: keep it for „Върни“. */
export async function rememberReleasedSeat(
  ctx: MutationCtx,
  bill: Doc<'bills'>,
  released: ReleasedSeat,
): Promise<void> {
  const releasedSeats = [
    ...(bill.releasedSeats ?? []).filter(
      (entry) =>
        released.releasedAt - entry.releasedAt < SEAT_RESTORE_WINDOW_MS,
    ),
    released,
  ].slice(-RELEASED_SEATS_KEPT)
  await ctx.db.patch(bill._id, { releasedSeats })
}

/** The newest seat this token let go of, while „Върни“ may still bring it back. */
export function findReleasedSeat(
  bill: Doc<'bills'>,
  tokenHash: string,
  now: number,
): ReleasedSeat | null {
  return (
    [...(bill.releasedSeats ?? [])]
      .reverse()
      .find(
        (entry) =>
          entry.creatorTokenHash === tokenHash &&
          now - entry.releasedAt < SEAT_RESTORE_WINDOW_MS,
      ) ?? null
  )
}

/** „Върни“ used it: it works once. */
export async function forgetReleasedSeat(
  ctx: MutationCtx,
  bill: Doc<'bills'>,
  released: ReleasedSeat,
): Promise<void> {
  await ctx.db.patch(bill._id, {
    releasedSeats: (bill.releasedSeats ?? []).filter(
      (entry) => entry !== released,
    ),
  })
}

/** The Host freed these phones' seat: their tokens wait before claiming. */
export async function rememberFreedSessions(
  ctx: MutationCtx,
  bill: Doc<'bills'>,
  tokenHashes: string[],
  now: number,
): Promise<void> {
  const freedSessions = [
    ...(bill.freedSessions ?? []).filter(
      (entry) => now - entry.freedAt < FREED_SESSION_MS,
    ),
    ...tokenHashes.map((tokenHash) => ({ tokenHash, freedAt: now })),
  ].slice(-FREED_SESSIONS_KEPT)
  await ctx.db.patch(bill._id, { freedSessions })
}

/** The Host freed this token's seat for another phone („Освободи мястото“). */
export async function assertNotFreedByHost(
  bill: Doc<'bills'>,
  sessionToken: string,
  now: number,
): Promise<void> {
  const freed = bill.freedSessions ?? []
  if (freed.length === 0) return
  const tokenHash = await hashSessionToken(sessionToken)
  if (
    freed.some(
      (entry) =>
        entry.tokenHash === tokenHash && now - entry.freedAt < FREED_SESSION_MS,
    )
  ) {
    throw new ConvexError(GUEST_FLOW_MESSAGES.seatFreedByHost)
  }
}

/** Seats a phone may remember at most: its own plus every Covered seat. */
const REMEMBERED_SEATS_MAX = 12

/**
 * The merges that took `seatIds` somewhere, following each chain (Мими →
 * Мари → Мария), in the order they happened.
 *
 * Seat ids are not secret — every link holder sees the seats on the bill —
 * so this only keeps the table's older merges out of casual view; it is not
 * access control.
 */
export function mergesOfSeats<T extends { fromId: string; intoId: string }>(
  merges: readonly T[],
  seatIds: readonly string[],
): T[] {
  const followed = new Set(seatIds.slice(0, REMEMBERED_SEATS_MAX))
  const kept = new Set<T>()
  // Each pass follows one more hop; a chain never loops past the merge count.
  for (const _pass of merges) {
    let grew = false
    for (const merge of merges) {
      if (followed.has(merge.fromId) && !kept.has(merge)) {
        kept.add(merge)
        followed.add(merge.intoId)
        grew = true
      }
    }
    if (!grew) break
  }
  return merges.filter((merge) => kept.has(merge))
}
