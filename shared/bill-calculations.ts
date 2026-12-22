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

/**
 * What a bill adds to or takes off its lines, in cents, as stored on it: the
 * discount („Отстъпка“, a positive amount that comes off), the service charge
 * („Такса обслужване“) and the tip. Absent is 0, as on every older bill.
 */
export interface BillExtras {
  discountCents?: number
  serviceCents?: number
  tipCents?: number
}

export interface BillCalculationInput extends BillExtras {
  participants: ParticipantInput[]
  items: ItemInput[]
  assignments: AssignmentInput[]
  payments: PaymentInput[]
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

/** a × b ÷ c in whole cents, exact for any cents (c > 0). */
function proportion(
  a: number,
  b: number,
  c: number,
  round: 'half' | 'up' | 'down',
): number {
  const product = BigInt(a) * BigInt(b)
  const by = BigInt(c)
  if (round === 'down') return Number(product / by)
  if (round === 'up') return Number((product + by - 1n) / by)
  return Number((2n * product + by) / (2n * by))
}

/** The bill's lines, claimed or not. */
export function billFoodCents(items: readonly ItemInput[]): number {
  return items.reduce((sum, item) => sum + lineTotalCents(item), 0)
}

/**
 * The bill's extras as they count: never below 0, and a discount never takes
 * off more than the lines come to (lines may go after it was typed).
 */
export function countedExtras(
  foodCents: number,
  extras: BillExtras,
): Required<BillExtras> {
  return {
    discountCents: Math.min(
      Math.max(0, extras.discountCents ?? 0),
      Math.max(0, foodCents),
    ),
    serviceCents: Math.max(0, extras.serviceCents ?? 0),
    tipCents: Math.max(0, extras.tipCents ?? 0),
  }
}

/** Lines − discount + service charge + tip: what the table pays. */
export function billTotalCents(foodCents: number, extras: BillExtras): number {
  const { discountCents, serviceCents, tipCents } = countedExtras(
    foodCents,
    extras,
  )
  return foodCents - discountCents + serviceCents + tipCents
}

/** One seat's part of each extra. `discountCents` comes off the Share. */
export type SeatExtras = Required<BillExtras>

/** What a seat's extras add to its food (less than 0 when the discount wins). */
export function extrasSumCents(extras: SeatExtras): number {
  return extras.serviceCents + extras.tipCents - extras.discountCents
}

const NO_EXTRAS: SeatExtras = { discountCents: 0, serviceCents: 0, tipCents: 0 }

/**
 * The extras that ride on some food, each its part of the bill's food. The
 * tip rounds half up. The discount rounds up and the service charge down, in
 * the Guest's favour, so what is left over for the Host seat is never less
 * than 0 of what it can carry and the Shares add up to the bill exactly even
 * when the Host ate nothing. A Guest seat's extras and those of unclaimed
 * food (in Outstanding, in „Раздели поравно“) both use it.
 */
export function extrasForFood(
  foodCents: number,
  billFood: number,
  extras: BillExtras,
): SeatExtras {
  if (foodCents <= 0 || billFood <= 0) return { ...NO_EXTRAS }
  const { discountCents, serviceCents, tipCents } = countedExtras(
    billFood,
    extras,
  )
  return {
    discountCents: proportion(foodCents, discountCents, billFood, 'up'),
    serviceCents: proportion(foodCents, serviceCents, billFood, 'down'),
    tipCents: proportion(foodCents, tipCents, billFood, 'half'),
  }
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

export interface SeatExtrasInput extends BillExtras {
  participants: ParticipantInput[]
  items: ItemInput[]
  assignments: AssignmentInput[]
  hostParticipantId?: string
}

/** Food each seat is on, to the cent. */
function seatFoodCents(input: SeatExtrasInput): Map<string, number> {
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

/** One extra over the seats by food, spare cents to the largest remainders. */
function apportion(
  seats: ReadonlyArray<{ id: string; foodCents: number }>,
  billFood: number,
  amountCents: number,
): Map<string, number> {
  const food = BigInt(billFood)
  const amount = BigInt(amountCents)
  const ranked = seats.map(({ id, foodCents }, order) => {
    const scaled = BigInt(foodCents) * amount
    return { id, order, floor: scaled / food, rest: scaled % food }
  })
  // Unclaimed food takes its own rounded part first.
  const claimed = seats.reduce((sum, seat) => sum + seat.foodCents, 0)
  let leftover =
    amount -
    BigInt(proportion(billFood - claimed, amountCents, billFood, 'half'))
  for (const seat of ranked) leftover -= seat.floor
  const parts = new Map(ranked.map((seat) => [seat.id, Number(seat.floor)]))
  const byRest = ranked
    .filter((seat) => seat.rest > 0n)
    .sort((a, b) =>
      a.rest === b.rest ? a.order - b.order : a.rest > b.rest ? -1 : 1,
    )
  for (const seat of byRest) {
    if (leftover <= 0n) break
    parts.set(seat.id, (parts.get(seat.id) ?? 0) + 1)
    leftover -= 1n
  }
  return parts
}

/**
 * Tip share, and the same for the discount and the service charge: each
 * follows the food. A Guest seat's part (`extrasForFood`) depends only on
 * that seat's food and the bill, so it never moves when other seats join,
 * claim or pay, and equal food means equal parts. Unclaimed food carries its
 * own parts the same way. The Host seat takes what is left of each, so a
 * fully claimed bill adds up exactly: the Host's discount may go below 0 (the
 * Guests' cents rounded up) and so may the Host's tip, down to minus the rest
 * of the Host's Share, which never goes below 0. Only the tip can leave cents
 * over, and only when the Host's Share is too small to take them.
 * With no Host seat (Quick bill) seats get their floor and the leftover cents
 * go to the largest remainders, so the seats add up exactly.
 * A tip or a service charge on a bill with no priced food goes to the Host
 * seat; a discount there takes nothing off.
 */
export function extrasBySeat(input: SeatExtrasInput): Map<string, SeatExtras> {
  const foodById = seatFoodCents(input)
  const bySeat = new Map<string, SeatExtras>()
  for (const p of input.participants) bySeat.set(p.id, { ...NO_EXTRAS })

  const billFood = billFoodCents(input.items)
  const extras = countedExtras(billFood, input)
  const { discountCents, serviceCents, tipCents } = extras
  if (discountCents + serviceCents + tipCents <= 0) return bySeat
  const hostId = input.participants.some(
    (p) => p.id === input.hostParticipantId,
  )
    ? input.hostParticipantId
    : undefined
  // No priced food: the tip and the service charge are still in the bill
  // total, and only the Host pays them (nobody else ate anything to carry them).
  if (billFood <= 0) {
    if (hostId !== undefined) bySeat.set(hostId, extras)
    return bySeat
  }

  if (hostId !== undefined) {
    let claimedFood = 0
    for (const cents of foodById.values()) claimedFood += cents
    const left = { ...extras }
    const takeOff = (part: SeatExtras) => {
      left.discountCents -= part.discountCents
      left.serviceCents -= part.serviceCents
      left.tipCents -= part.tipCents
    }
    takeOff(extrasForFood(billFood - claimedFood, billFood, extras))
    for (const p of input.participants) {
      if (p.id === hostId) continue
      const part = extrasForFood(foodById.get(p.id) ?? 0, billFood, extras)
      bySeat.set(p.id, part)
      takeOff(part)
    }
    const hostWithoutTip =
      (foodById.get(hostId) ?? 0) - left.discountCents + left.serviceCents
    bySeat.set(hostId, {
      ...left,
      tipCents: Math.max(-hostWithoutTip, left.tipCents),
    })
    return bySeat
  }

  const seats = [...input.participants]
    .sort((a, b) => a.sortOrder - b.sortOrder || (a.id < b.id ? -1 : 1))
    .map((p) => ({ id: p.id, foodCents: foodById.get(p.id) ?? 0 }))
  const discounts = apportion(seats, billFood, discountCents)
  const services = apportion(seats, billFood, serviceCents)
  const tips = apportion(seats, billFood, tipCents)
  for (const { id } of seats) {
    bySeat.set(id, {
      discountCents: discounts.get(id) ?? 0,
      serviceCents: services.get(id) ?? 0,
      tipCents: tips.get(id) ?? 0,
    })
  }
  return bySeat
}

export function calculateBillTotals(input: BillCalculationInput): BillTotals {
  const foodById = seatFoodCents(input)
  const extras = extrasBySeat(input)
  const owedByParticipant: Record<string, number> = {}
  for (const p of input.participants) {
    owedByParticipant[p.id] =
      (foodById.get(p.id) ?? 0) + extrasSumCents(extras.get(p.id) ?? NO_EXTRAS)
  }
  const totalCents = billTotalCents(billFoodCents(input.items), input)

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
    { billTotalCents: totalCents, byParticipant },
    input.hostParticipantId,
  )
}

export interface ItemBreakdownInput extends ItemInput {
  name: string
}

export interface BillBreakdownInput extends BillExtras {
  participants: ParticipantInput[]
  items: ItemBreakdownInput[]
  assignments: AssignmentInput[]
  /** The Host seat takes the leftover cents (see extrasBySeat). */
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
      /** `discount` comes off the Share, so its amount is below 0. */
      kind: 'discount' | 'service' | 'tip'
      amountCents: number
    }

export interface ParticipantBreakdown {
  itemsSubtotalCents: number
  extras: SeatExtras
  owedCents: number
  lines: ParticipantBreakdownLine[]
}

/**
 * One seat's Share as lines. `extras` is `extrasBySeat(input)`: a caller asking
 * for several seats works it out once and passes it in.
 */
export function calculateParticipantBreakdown(
  input: BillBreakdownInput,
  participantId: string,
  extras: ReadonlyMap<string, SeatExtras> = extrasBySeat(input),
): ParticipantBreakdown {
  const lines: ParticipantBreakdownLine[] = []
  let itemsSubtotalCents = 0
  const seatExtras = extras.get(participantId) ?? NO_EXTRAS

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

  // The Host seat's part can go the other way (it evens out the Guests'
  // rounding), so any part that is not 0 gets a line and the lines add up.
  const extraLines: Array<['discount' | 'service' | 'tip', number]> = [
    ['discount', -seatExtras.discountCents],
    ['service', seatExtras.serviceCents],
    ['tip', seatExtras.tipCents],
  ]
  for (const [kind, amountCents] of extraLines) {
    if (amountCents !== 0) lines.push({ kind, amountCents })
  }

  return {
    itemsSubtotalCents,
    extras: seatExtras,
    owedCents: itemsSubtotalCents + extrasSumCents(seatExtras),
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

export function validateBillForFinalize(
  input: BillExtras & {
    restaurantName: string
    participants: ParticipantInput[]
    items: ItemInput[]
    assignments: AssignmentInput[]
    payments?: PaymentInput[]
    hostParticipantId?: string
  },
): ValidationError[] {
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
      ...input,
      payments: input.payments ?? [],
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
