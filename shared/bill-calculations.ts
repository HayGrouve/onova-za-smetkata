import { countItemsWithEmptyUnits } from './unit-coverage'
import {
  hasAtLeastOneParticipant,
  hasItemsWithPositiveLineTotal,
  isRestaurantReady,
} from './bill-readiness'
import { splitUnitShareAmongAssignees } from './unit-share-allocation'
import { settleBySender } from './overpay'
import type { PaymentRecord } from './overpay'

export type PaymentStatus = 'unpaid' | 'partial' | 'paid'

export interface ParticipantInput {
  id: string
  sortOrder: number
}

export interface ItemInput {
  id: string
  unitPriceCents: number
  quantity: number
}

export interface AssignmentInput {
  itemId: string
  participantId: string
  unitIndex: number
}

/**
 * A payment row. Who sent it (`paidByParticipantId`), refunds and `paidAt`
 * settle shortfalls per sender (`settleBySender`); a row without them is
 * the seat's own money.
 */
export type PaymentInput = PaymentRecord

export interface BillCalculationInput {
  participants: ParticipantInput[]
  items: ItemInput[]
  assignments: AssignmentInput[]
  payments: PaymentInput[]
  tipCents?: number
  /** When set, collection status for this Participant is always paid. */
  hostParticipantId?: string
}

export interface ParticipantTotals {
  owedCents: number
  paidCents: number
  /**
   * Owed minus paid, less any shortfall that counts as paid: covered by the
   * sender's overpay on another seat, or rounding (`settleBySender`).
   */
  balanceCents: number
  status: PaymentStatus
}

export interface BillTotals {
  billTotalCents: number
  byParticipant: Record<string, ParticipantTotals>
}

export function lineTotalCents(item: ItemInput): number {
  return item.unitPriceCents * item.quantity
}

function sortParticipantIds(
  participantIds: string[],
  participants: ParticipantInput[],
): string[] {
  return [...participantIds].sort((a, b) => {
    const orderA = participants.find((p) => p.id === a)?.sortOrder ?? 0
    const orderB = participants.find((p) => p.id === b)?.sortOrder ?? 0
    return orderA - orderB
  })
}

function paymentStatus(owedCents: number, paidCents: number): PaymentStatus {
  // Nothing to collect: a Participant with no Share never blocks finalize.
  if (owedCents <= 0) return 'paid'
  if (paidCents <= 0) return 'unpaid'
  if (paidCents >= owedCents) return 'paid'
  return 'partial'
}

function applyAlwaysPaidHostCollection(
  totals: BillTotals,
  hostParticipantId: string | undefined,
): BillTotals {
  if (!hostParticipantId) return totals

  const host = totals.byParticipant[hostParticipantId]

  return {
    ...totals,
    byParticipant: {
      ...totals.byParticipant,
      [hostParticipantId]: {
        owedCents: host.owedCents,
        paidCents: host.owedCents,
        balanceCents: 0,
        status: 'paid',
      },
    },
  }
}

/** Round half up of a × b ÷ c, exact for any cents (c > 0). */
function roundedProportion(a: number, b: number, c: number): number {
  const big = (2n * BigInt(a) * BigInt(b) + BigInt(c)) / (2n * BigInt(c))
  return Number(big)
}

/**
 * The tip that rides on some food: round(food × tip ÷ bill food), where bill
 * food is every line, claimed or not. A Guest seat's tip and the tip carried
 * by unclaimed food (in Outstanding, in „Раздели поравно“) both use it.
 */
export function tipForFoodCents(
  foodCents: number,
  billFoodCents: number,
  tipCents: number,
): number {
  if (foodCents <= 0 || billFoodCents <= 0 || tipCents <= 0) return 0
  return roundedProportion(foodCents, tipCents, billFoodCents)
}

/** Each seat's part of one Unit's price. */
function unitFoodPortions(
  item: ItemInput,
  unitIndex: number,
  itemAssignments: AssignmentInput[],
  participants: ParticipantInput[],
): Array<{ id: string; cents: number }> {
  const assigneeIds = itemAssignments
    .filter((assignment) => assignment.unitIndex === unitIndex)
    .map((assignment) => assignment.participantId)
  if (assigneeIds.length === 0) return []
  return splitUnitShareAmongAssignees(
    item.unitPriceCents,
    assigneeIds,
    participants,
  )
}

export interface SeatTipInput {
  participants: ParticipantInput[]
  items: ItemInput[]
  assignments: AssignmentInput[]
  tipCents?: number
  hostParticipantId?: string
}

/** Food each seat is on, to the cent. */
function seatFoodCents(input: SeatTipInput): Map<string, number> {
  const foodById = new Map<string, number>()
  for (const p of input.participants) foodById.set(p.id, 0)
  for (const item of input.items) {
    const itemAssignments = input.assignments.filter(
      (a) => a.itemId === item.id,
    )
    if (itemAssignments.length === 0) continue
    for (let unitIndex = 0; unitIndex < item.quantity; unitIndex++) {
      for (const portion of unitFoodPortions(
        item,
        unitIndex,
        itemAssignments,
        input.participants,
      )) {
        foodById.set(
          portion.id,
          (foodById.get(portion.id) ?? 0) + portion.cents,
        )
      }
    }
  }
  return foodById
}

/**
 * Tip share. A Guest seat's tip is round(its food × tip ÷ bill food): it
 * depends only on that seat's food and the bill, so it never moves when
 * other seats join, claim or pay, and equal food means equal tip. Unclaimed
 * food carries its own rounded tip the same way. The Host seat takes what is
 * left, so a fully claimed bill adds up to the tip exactly: when the Guests'
 * rounded tips come to a cent or two more than the tip, the Host's tip goes
 * below 0 to make up for it, down to minus the Host's food (the Host's Share
 * never goes below 0, so only a Host who ate nothing can leave the cents).
 * With no Host seat (Quick bill) seats get their floor and the leftover cents
 * go to the largest remainders, so the seats add up to the tip exactly.
 * A tip on a bill with no priced food goes to the Host seat.
 */
export function tipBySeat(input: SeatTipInput): Map<string, number> {
  const foodById = seatFoodCents(input)
  const tips = new Map<string, number>()
  for (const p of input.participants) tips.set(p.id, 0)

  const tipCents = input.tipCents ?? 0
  const billFood = input.items.reduce(
    (sum, item) => sum + lineTotalCents(item),
    0,
  )
  const hostId = input.participants.some(
    (p) => p.id === input.hostParticipantId,
  )
    ? input.hostParticipantId
    : undefined
  if (tipCents <= 0) return tips
  // No priced food: the tip is still in the bill total, and only the Host
  // pays it (nobody else ate anything to carry it).
  if (billFood <= 0) {
    if (hostId !== undefined) tips.set(hostId, tipCents)
    return tips
  }

  let claimedFood = 0
  for (const cents of foodById.values()) claimedFood += cents
  const unclaimedTip = tipForFoodCents(
    billFood - claimedFood,
    billFood,
    tipCents,
  )

  if (hostId !== undefined) {
    let guestTips = 0
    for (const p of input.participants) {
      if (p.id === hostId) continue
      const tip = tipForFoodCents(foodById.get(p.id) ?? 0, billFood, tipCents)
      tips.set(p.id, tip)
      guestTips += tip
    }
    const hostFood = foodById.get(hostId) ?? 0
    tips.set(hostId, Math.max(-hostFood, tipCents - guestTips - unclaimedTip))
    return tips
  }

  // Largest remainder over the seats, after unclaimed food takes its tip.
  const food = BigInt(billFood)
  const tip = BigInt(tipCents)
  const ranked = [...input.participants]
    .sort((a, b) => a.sortOrder - b.sortOrder || (a.id < b.id ? -1 : 1))
    .map((p, order) => {
      const scaled = BigInt(foodById.get(p.id) ?? 0) * tip
      return { id: p.id, order, floor: scaled / food, rest: scaled % food }
    })
  let leftover = BigInt(tipCents - unclaimedTip)
  for (const seat of ranked) leftover -= seat.floor
  const byRest = [...ranked]
    .filter((seat) => seat.rest > 0n)
    .sort((a, b) =>
      a.rest === b.rest ? a.order - b.order : a.rest > b.rest ? -1 : 1,
    )
  for (const seat of ranked) tips.set(seat.id, Number(seat.floor))
  for (const seat of byRest) {
    if (leftover <= 0n) break
    tips.set(seat.id, (tips.get(seat.id) ?? 0) + 1)
    leftover -= 1n
  }
  return tips
}

export function calculateBillTotals(input: BillCalculationInput): BillTotals {
  const tipCents = input.tipCents ?? 0
  const foodById = seatFoodCents(input)
  const tips = tipBySeat(input)
  const owedByParticipant: Record<string, number> = {}
  for (const p of input.participants) {
    owedByParticipant[p.id] = (foodById.get(p.id) ?? 0) + (tips.get(p.id) ?? 0)
  }
  const billTotalCents =
    Math.max(0, tipCents) +
    input.items.reduce((sum, item) => sum + lineTotalCents(item), 0)

  const paidByParticipant: Record<string, number> = {}
  for (const p of input.participants) {
    paidByParticipant[p.id] = 0
  }
  for (const payment of input.payments) {
    paidByParticipant[payment.participantId] =
      (paidByParticipant[payment.participantId] ?? 0) + payment.amountCents
  }

  // Shortfalls settle per sender across the bill, the mirror of overpay.
  const settled = settleBySender({
    seats: input.participants
      .filter((p) => p.id !== input.hostParticipantId)
      .map((p) => ({ seatId: p.id, owedCents: owedByParticipant[p.id] ?? 0 })),
    payments: input.payments,
  })
  const byParticipant: Record<string, ParticipantTotals> = {}
  for (const p of input.participants) {
    const owedCents = owedByParticipant[p.id] ?? 0
    const paidCents = paidByParticipant[p.id] ?? 0
    const forgiven = settled.get(p.id)?.forgivenCents ?? 0
    byParticipant[p.id] = {
      owedCents,
      paidCents,
      balanceCents: owedCents - paidCents - forgiven,
      status: paymentStatus(owedCents, paidCents + forgiven),
    }
  }

  return applyAlwaysPaidHostCollection(
    { billTotalCents, byParticipant },
    input.hostParticipantId,
  )
}

export interface ItemBreakdownInput extends ItemInput {
  name: string
}

export interface BillBreakdownInput {
  participants: ParticipantInput[]
  items: ItemBreakdownInput[]
  assignments: AssignmentInput[]
  tipCents?: number
  /** The Host seat takes the tip's leftover cents (see tipBySeat). */
  hostParticipantId?: string
}

export type ParticipantBreakdownLine =
  | {
      kind: 'item'
      itemId: string
      label: string
      amountCents: number
      sharedWithCount?: number
      sharedWithParticipantIds?: string[]
      units?: number
      totalUnits?: number
    }
  | {
      kind: 'tip'
      amountCents: number
    }

export interface ParticipantBreakdown {
  itemsSubtotalCents: number
  tipCents: number
  owedCents: number
  lines: ParticipantBreakdownLine[]
}

/**
 * One seat's Share as lines. `tips` is `tipBySeat(input)`: a caller asking
 * for several seats works it out once and passes it in.
 */
export function calculateParticipantBreakdown(
  input: BillBreakdownInput,
  participantId: string,
  tips: ReadonlyMap<string, number> = tipBySeat(input),
): ParticipantBreakdown {
  const lines: ParticipantBreakdownLine[] = []
  let itemsSubtotalCents = 0
  const tipCents =
    (input.tipCents ?? 0) > 0 ? (tips.get(participantId) ?? 0) : 0

  for (const item of input.items) {
    const itemAssignments = input.assignments.filter(
      (a) => a.itemId === item.id,
    )
    const myUnitIndexes = itemAssignments
      .filter((assignment) => assignment.participantId === participantId)
      .map((assignment) => assignment.unitIndex)
    if (myUnitIndexes.length === 0) continue

    let amountCents = 0
    const sharedParticipantIdSet = new Set<string>()

    for (const unitIndex of myUnitIndexes) {
      const portions = unitFoodPortions(
        item,
        unitIndex,
        itemAssignments,
        input.participants,
      )
      const portion = portions.find((p) => p.id === participantId)
      if (!portion) continue
      amountCents += portion.cents

      if (portions.length > 1) {
        for (const { id } of portions) {
          if (id !== participantId) sharedParticipantIdSet.add(id)
        }
      }
    }

    itemsSubtotalCents += amountCents

    const sharedWithParticipantIds = sortParticipantIds(
      [...sharedParticipantIdSet],
      input.participants,
    )
    const sharedWithCount = sharedWithParticipantIds.length

    lines.push({
      kind: 'item',
      itemId: item.id,
      label: item.name,
      amountCents,
      ...(sharedWithCount > 0
        ? { sharedWithCount, sharedWithParticipantIds }
        : {}),
      ...(item.quantity > 1
        ? { units: myUnitIndexes.length, totalUnits: item.quantity }
        : {}),
    })
  }

  // The Host seat's tip can be below 0 (it evens out the Guests' rounding),
  // so any tip that is not 0 gets a line and the lines add up to the Share.
  if (tipCents !== 0) {
    lines.push({ kind: 'tip', amountCents: tipCents })
  }

  const owedCents = itemsSubtotalCents + tipCents

  return {
    itemsSubtotalCents,
    tipCents,
    owedCents,
    lines,
  }
}

export interface ValidationError {
  code:
    | 'no_participants'
    | 'no_items'
    | 'empty_units'
    | 'missing_restaurant'
    | 'unpaid_participants'
  message: string
}

export function validateBillForFinalize(input: {
  restaurantName: string
  participants: ParticipantInput[]
  items: ItemInput[]
  assignments: AssignmentInput[]
  payments?: PaymentInput[]
  tipCents?: number
  hostParticipantId?: string
}): ValidationError[] {
  const errors: ValidationError[] = []

  if (!isRestaurantReady(input.restaurantName)) {
    errors.push({
      code: 'missing_restaurant',
      message: 'Въведи име на ресторант.',
    })
  }

  if (!hasAtLeastOneParticipant(input.participants)) {
    errors.push({
      code: 'no_participants',
      message: 'Добави поне един участник.',
    })
  }

  if (!hasItemsWithPositiveLineTotal(input.items)) {
    errors.push({
      code: 'no_items',
      message: 'Добави поне един артикул с цена.',
    })
  }

  const emptyUnitItemCount = countItemsWithEmptyUnits(
    input.items,
    input.assignments,
  )
  if (emptyUnitItemCount > 0) {
    errors.push({
      code: 'empty_units',
      message:
        emptyUnitItemCount === 1
          ? 'Има 1 неразпределен артикул.'
          : `Има ${emptyUnitItemCount} неразпределени артикула.`,
    })
  }

  if (input.participants.length > 0) {
    const totals = calculateBillTotals({
      participants: input.participants,
      items: input.items,
      assignments: input.assignments,
      payments: input.payments ?? [],
      tipCents: input.tipCents,
      hostParticipantId: input.hostParticipantId,
    })
    const hasUnpaidParticipant = input.participants.some(
      (participant) => totals.byParticipant[participant.id].status !== 'paid',
    )
    if (hasUnpaidParticipant) {
      errors.push({
        code: 'unpaid_participants',
        message:
          'Маркирай всички участници като платили, преди да завършиш сметката.',
      })
    }
  }

  return errors
}
