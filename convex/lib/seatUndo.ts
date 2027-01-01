/**
 * Undoing the removal of a person. `remove` keeps what the seat held; „Отмени“
 * puts all of it back under a new seat id (Convex never reuses one), or
 * refuses and changes nothing when the bill moved on: a Unit of theirs changed
 * hands, a line changed, money came in, the name is taken. Edits that leave
 * their Units alone (a new person, another line, a corrected price) do not
 * stand in the way.
 *
 * Not restored: an unsent Reservation (the Pay step prices a new one) and the
 * phone's own session. That phone was told the seat is gone and may already
 * be elsewhere; one that slept through it finds the seat through
 * `rememberRestoredSeat` and takes it again.
 */
import { ConvexError } from 'convex/values'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx } from '../_generated/server'
import {
  PARTICIPANT_MESSAGES,
  SEAT_UNDO_MS,
} from '../../shared/participant-messages'
import {
  findSeatNamed,
  validateParticipantCount,
} from '../../shared/participant-schema'
import { namesSeat } from '../../shared/seat-removal'
import { sessionsForBill } from './guestSession'
import {
  moveRejectionsToSeat,
  onCoveredSeatRestored,
  sentPayRequestsForBill,
} from './payRequest'
import { openRejections } from './rejectionNotice'
import { rememberRestoredSeat } from './seatHandoff'
import { billPaymentsOf } from './seats'

type RemovedSeat = Doc<'removedSeats'>
type KeptUnit = RemovedSeat['units'][number]
type SeatId = Id<'participants'>

type SeatHoldings = Pick<
  RemovedSeat,
  'units' | 'payments' | 'coveredBySessionIds'
> & { openRejectionIds: Id<'combinedPaymentRequests'>[] }

async function unitMembers(
  ctx: MutationCtx,
  unit: Pick<KeptUnit, 'itemId' | 'unitIndex'>,
): Promise<SeatId[]> {
  const rows = await ctx.db
    .query('itemAssignments')
    .withIndex('by_itemId', (q) => q.eq('itemId', unit.itemId))
    .collect()
  return rows
    .filter((row) => row.unitIndex === unit.unitIndex)
    .map((row) => row.participantId)
}

/** What the seat holds, read just before it is removed. */
export async function seatHoldings(
  ctx: MutationCtx,
  seat: Doc<'participants'>,
): Promise<SeatHoldings> {
  const assignments = await ctx.db
    .query('itemAssignments')
    .withIndex('by_participantId', (q) => q.eq('participantId', seat._id))
    .collect()
  const units: KeptUnit[] = []
  for (const { itemId, unitIndex } of assignments) {
    const item = await ctx.db.get(itemId)
    if (!item) continue
    const members = await unitMembers(ctx, { itemId, unitIndex })
    units.push({
      itemId,
      itemName: item.name,
      quantity: item.quantity,
      unitIndex,
      sharedWith: members.filter((id) => id !== seat._id),
    })
  }
  const payments = (await billPaymentsOf(ctx, seat.billId))
    .filter((payment) => namesSeat(payment, seat._id))
    .map(({ _id, _creationTime, billId: _billId, ...kept }) => kept)
  const sessions = await sessionsForBill(ctx, seat.billId)
  return {
    units,
    payments,
    coveredBySessionIds: sessions
      .filter((session) => session.coveredParticipantIds?.includes(seat._id))
      .map((session) => session._id),
    openRejectionIds: (await openRejections(ctx, seat.billId)).map(
      (request) => request._id,
    ),
  }
}

/** The seat is off the bill (and the bill touched): keep it for `restoreSeat`. */
export async function keepForUndo(
  ctx: MutationCtx,
  seat: Doc<'participants'>,
  { openRejectionIds, ...held }: SeatHoldings,
): Promise<Id<'removedSeats'>> {
  const now = Date.now()
  for (const old of await removedSeatsOf(ctx, seat.billId)) {
    if (isPastUndo(old, now)) await ctx.db.delete(old._id)
  }
  const settledRejections: RemovedSeat['settledRejections'] = []
  for (const requestId of openRejectionIds) {
    const seenAt = (await ctx.db.get(requestId))?.rejectionSeenAt
    if (seenAt != null) settledRejections.push({ requestId, seenAt })
  }
  return await ctx.db.insert('removedSeats', {
    billId: seat.billId,
    seatId: seat._id,
    name: seat.name,
    sortOrder: seat.sortOrder,
    addedByGuest: seat.addedByGuest,
    creatorTokenHash: seat.creatorTokenHash,
    ...held,
    settledRejections,
    paymentIds: (await billPaymentsOf(ctx, seat.billId)).map((p) => p._id),
    sentRequestIds: (await sentPayRequestsForBill(ctx, seat.billId)).map(
      (request) => request._id,
    ),
    removedAt: now,
  })
}

async function removedSeatsOf(ctx: MutationCtx, billId: Id<'bills'>) {
  return await ctx.db
    .query('removedSeats')
    .withIndex('by_billId', (q) => q.eq('billId', billId))
    .collect()
}

/** The bill goes, and the seats kept for an undo with it. */
export async function forgetRemovedSeats(
  ctx: MutationCtx,
  billId: Id<'bills'>,
): Promise<void> {
  for (const removed of await removedSeatsOf(ctx, billId)) {
    await ctx.db.delete(removed._id)
  }
}

function isPastUndo(removed: RemovedSeat, now: number): boolean {
  return now - removed.removedAt > SEAT_UNDO_MS
}

/** Throws, naming the reason, unless everything can go back as it was. */
async function assertRestorable(
  ctx: MutationCtx,
  removed: RemovedSeat,
  now: number,
): Promise<void> {
  const { billId, name } = removed
  if (isPastUndo(removed, now)) {
    throw new ConvexError(PARTICIPANT_MESSAGES.undoExpired)
  }
  const seats = await ctx.db
    .query('participants')
    .withIndex('by_billId', (q) => q.eq('billId', billId))
    .collect()
  if (findSeatNamed(seats, name)) {
    throw new ConvexError(PARTICIPANT_MESSAGES.undoNameTaken(name))
  }
  const room = validateParticipantCount(seats.length)
  if (!room.ok) throw new ConvexError(room.message)

  const onBill = new Set(seats.map((seat) => seat._id))
  for (const unit of removed.units) {
    const item = await ctx.db.get(unit.itemId)
    if (!item || item.quantity !== unit.quantity) {
      throw new ConvexError(
        PARTICIPANT_MESSAGES.undoItemChanged(name, unit.itemName),
      )
    }
    // A sharer removed since has left the Unit too, without anyone taking it.
    const expected = unit.sharedWith.filter((id) => onBill.has(id))
    const members = await unitMembers(ctx, unit)
    if (
      members.length !== expected.length ||
      members.some((id) => !expected.includes(id))
    ) {
      throw new ConvexError(
        PARTICIPANT_MESSAGES.undoUnitChanged(name, item.name),
      )
    }
  }

  const payments = await billPaymentsOf(ctx, billId)
  const sent = await sentPayRequestsForBill(ctx, billId)
  const namesGoneSeat = removed.payments.some((payment) =>
    [
      payment.participantId,
      payment.paidByParticipantId,
      payment.refundToParticipantId,
    ].some(
      (id) => id !== undefined && id !== removed.seatId && !onBill.has(id),
    ),
  )
  if (
    namesGoneSeat ||
    payments.some((payment) => !removed.paymentIds.includes(payment._id)) ||
    sent.some((request) => !removed.sentRequestIds.includes(request._id))
  ) {
    throw new ConvexError(PARTICIPANT_MESSAGES.undoMoneyChanged(name))
  }
}

/** Put the removed seat back; the caller touches the bill. */
export async function restoreSeat(
  ctx: MutationCtx,
  bill: Doc<'bills'>,
  removed: RemovedSeat,
  now: number,
): Promise<SeatId> {
  await assertRestorable(ctx, removed, now)
  const billId = bill._id
  const seatId = await ctx.db.insert('participants', {
    billId,
    name: removed.name,
    sortOrder: removed.sortOrder,
    addedByGuest: removed.addedByGuest,
    creatorTokenHash: removed.creatorTokenHash,
  })
  for (const { itemId, unitIndex } of removed.units) {
    await ctx.db.insert('itemAssignments', {
      billId,
      itemId,
      participantId: seatId,
      unitIndex,
    })
  }
  const paymentIds: Id<'payments'>[] = []
  for (const payment of removed.payments) {
    paymentIds.push(
      await ctx.db.insert('payments', {
        ...withSeatId(payment, removed.seatId, seatId),
        billId,
      }),
    )
  }

  await rememberRestoredSeat(
    ctx,
    bill,
    { fromId: removed.seatId, name: removed.name },
    seatId,
  )
  for (const sessionId of removed.coveredBySessionIds) {
    const session = await ctx.db.get(sessionId)
    if (!session) continue
    await onCoveredSeatRestored(ctx, session)
    await ctx.db.patch(sessionId, {
      coveredParticipantIds: [...(session.coveredParticipantIds ?? []), seatId],
    })
  }
  for (const { requestId, seenAt } of removed.settledRejections) {
    const request = await ctx.db.get(requestId)
    if (request?.rejectionSeenAt === seenAt) {
      await ctx.db.patch(requestId, { rejectionSeenAt: undefined })
    }
  }
  await moveRejectionsToSeat(ctx, billId, removed.seatId, seatId)

  await ctx.db.patch(removed._id, { restoredAs: seatId })
  await tellOtherUndos(ctx, removed, seatId, paymentIds)
  return seatId
}

function withSeatId(
  payment: RemovedSeat['payments'][number],
  fromId: SeatId,
  intoId: SeatId,
): RemovedSeat['payments'][number] {
  const moved = (id: SeatId) => (id === fromId ? intoId : id)
  return {
    ...payment,
    participantId: moved(payment.participantId),
    ...(payment.paidByParticipantId
      ? { paidByParticipantId: moved(payment.paidByParticipantId) }
      : {}),
    ...(payment.refundToParticipantId
      ? { refundToParticipantId: moved(payment.refundToParticipantId) }
      : {}),
  }
}

/**
 * Other people removed from this bill can still come back too: the seat that
 * just did is theirs to share with under its new id, not a stranger on their
 * Units or new money on the bill.
 */
async function tellOtherUndos(
  ctx: MutationCtx,
  restored: RemovedSeat,
  seatId: SeatId,
  paymentIds: Id<'payments'>[],
): Promise<void> {
  // Either row may be the one that names the other: whoever left last had
  // the Unit alone by then. Neither does when one took it after the other.
  const wereSharing = (other: RemovedSeat, unit: KeptUnit) =>
    unit.sharedWith.includes(restored.seatId) ||
    restored.units.some(
      (own) =>
        own.itemId === unit.itemId &&
        own.unitIndex === unit.unitIndex &&
        own.sharedWith.includes(other.seatId),
    )
  for (const other of await removedSeatsOf(ctx, restored.billId)) {
    if (other._id === restored._id || other.restoredAs) continue
    await ctx.db.patch(other._id, {
      units: other.units.map((unit) => ({
        ...unit,
        sharedWith: [
          ...unit.sharedWith.filter((id) => id !== restored.seatId),
          ...(wereSharing(other, unit) ? [seatId] : []),
        ],
      })),
      payments: other.payments.map((payment) =>
        withSeatId(payment, restored.seatId, seatId),
      ),
      paymentIds: [...other.paymentIds, ...paymentIds],
    })
  }
}
