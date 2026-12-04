import { ConvexError } from 'convex/values'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx } from '../_generated/server'
import { GUEST_FLOW_MESSAGES } from '../../shared/guest-flow-messages'
import { hashSessionToken } from './sessionTokenHash'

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

/** „Върни“ used it: it works once (by token and moment, not by object). */
export async function forgetReleasedSeat(
  ctx: MutationCtx,
  bill: Doc<'bills'>,
  released: Pick<ReleasedSeat, 'creatorTokenHash' | 'releasedAt'>,
): Promise<void> {
  await ctx.db.patch(bill._id, {
    releasedSeats: (bill.releasedSeats ?? []).filter(
      (entry) =>
        entry.creatorTokenHash !== released.creatorTokenHash ||
        entry.releasedAt !== released.releasedAt,
    ),
  })
}

/**
 * One phone the Host freed a seat from: its own seat (`covered` unset — the
 * token waits before claiming anything) or a seat it covered (only that seat
 * stays out of its covers).
 */
export type FreedFromPhone = {
  tokenHash: string
  seatId: Id<'participants'>
  covered?: true
}

/** The Host freed a seat: remember which phones let go of it, and how. */
export async function rememberFreedSessions(
  ctx: MutationCtx,
  bill: Doc<'bills'>,
  freed: FreedFromPhone[],
  now: number,
): Promise<void> {
  const freedSessions = [
    ...(bill.freedSessions ?? []).filter(
      (entry) => now - entry.freedAt < FREED_SESSION_MS,
    ),
    ...freed.map((entry) => ({ ...entry, freedAt: now })),
  ].slice(-FREED_SESSIONS_KEPT)
  await ctx.db.patch(bill._id, { freedSessions })
}

function recentlyFreed(bill: Doc<'bills'>, tokenHash: string, now: number) {
  return (bill.freedSessions ?? []).filter(
    (entry) =>
      entry.tokenHash === tokenHash && now - entry.freedAt < FREED_SESSION_MS,
  )
}

/** The Host freed this token's own seat for another phone („Освободи мястото“). */
export async function assertNotFreedByHost(
  bill: Doc<'bills'>,
  sessionToken: string,
  now: number,
): Promise<void> {
  if ((bill.freedSessions ?? []).length === 0) return
  const tokenHash = await hashSessionToken(sessionToken)
  if (recentlyFreed(bill, tokenHash, now).some((entry) => !entry.covered)) {
    throw new ConvexError(GUEST_FLOW_MESSAGES.seatFreedByHost)
  }
}

/** Seats the Host freed from this token's covers: it may not cover them yet. */
export async function coversFreedByHost(
  bill: Doc<'bills'>,
  sessionToken: string,
  now: number,
): Promise<Set<string>> {
  if ((bill.freedSessions ?? []).length === 0) return new Set()
  const tokenHash = await hashSessionToken(sessionToken)
  return new Set(
    recentlyFreed(bill, tokenHash, now)
      .filter((entry) => entry.covered && entry.seatId !== undefined)
      .map((entry) => entry.seatId as string),
  )
}

/** The Host freed `seatId` from this token (as its own seat or a cover) lately. */
export async function freedFromSeat(
  bill: Pick<Doc<'bills'>, 'freedSessions'>,
  sessionToken: string,
  seatId: Id<'participants'>,
  now: number,
): Promise<boolean> {
  if ((bill.freedSessions ?? []).length === 0) return false
  const tokenHash = await hashSessionToken(sessionToken)
  return (bill.freedSessions ?? []).some(
    (entry) =>
      entry.tokenHash === tokenHash &&
      entry.seatId === seatId &&
      now - entry.freedAt < FREED_SESSION_MS,
  )
}

/** How many recent merges a bill remembers for phones that come back. */
const SEAT_MERGES_KEPT = 20

type SeatMerge = NonNullable<Doc<'bills'>['seatMerges']>[number]

/** The Host merged one seat into another: phones on it hear whom it became. */
export async function rememberMerge(
  ctx: MutationCtx,
  bill: Doc<'bills'>,
  merge: SeatMerge,
): Promise<void> {
  const seatMerges = [...(bill.seatMerges ?? []), merge].slice(
    -SEAT_MERGES_KEPT,
  )
  await ctx.db.patch(bill._id, { seatMerges })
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
