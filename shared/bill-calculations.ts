import { countItemsWithEmptyUnits } from './unit-coverage'
import {
  hasAtLeastOneParticipant,
  hasItemsWithPositiveLineTotal,
  isRestaurantReady,
} from './bill-readiness'
import { splitUnitShareAmongAssignees } from './unit-share-allocation'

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

export interface PaymentInput {
  participantId: string
  amountCents: number
}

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

function unitTipKey(itemId: string, unitIndex: number): string {
  return `${itemId}:${unitIndex}`
}

/**
 * Tip share: every Unit carries part of the tip in proportion to its price,
 * so a seat's tip is its food ÷ bill food × tip and a seat with no food owes
 * none. Cumulative rounding over the bill's Units (in item id order, the same
 * on every phone) makes the Units' tips add up to the tip exactly; a Unit's
 * tip is then split among its seats like its price. A seat's tip depends only
 * on the bill and its own Units, so it never moves when others join or claim.
 */
function allocateTipToUnits(
  items: ItemInput[],
  tipCents: number,
): Map<string, number> {
  const byUnit = new Map<string, number>()
  const foodCents = items.reduce((sum, item) => sum + lineTotalCents(item), 0)
  if (tipCents <= 0 || foodCents <= 0) return byUnit

  const food = BigInt(foodCents)
  const tip = BigInt(tipCents)
  // Round half up: floor((2·running·tip + food) / (2·food)).
  const roundedShare = (running: bigint) =>
    Number((2n * running * tip + food) / (2n * food))

  const ordered = [...items].sort((a, b) =>
    a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
  )
  let running = 0n
  let allocated = 0
  for (const item of ordered) {
    for (let unitIndex = 0; unitIndex < item.quantity; unitIndex++) {
      running += BigInt(item.unitPriceCents)
      const upToHere = roundedShare(running)
      byUnit.set(unitTipKey(item.id, unitIndex), upToHere - allocated)
      allocated = upToHere
    }
  }
  return byUnit
}

/** Each seat's part of one Unit: its price and the tip it carries. */
function unitPortions(
  item: ItemInput,
  unitIndex: number,
  itemAssignments: AssignmentInput[],
  participants: ParticipantInput[],
  tipByUnit: Map<string, number>,
): Array<{ id: string; foodCents: number; tipCents: number }> {
  const assigneeIds = itemAssignments
    .filter((assignment) => assignment.unitIndex === unitIndex)
    .map((assignment) => assignment.participantId)
  if (assigneeIds.length === 0) return []

  const food = splitUnitShareAmongAssignees(
    item.unitPriceCents,
    assigneeIds,
    participants,
  )
  const tip = splitUnitShareAmongAssignees(
    tipByUnit.get(unitTipKey(item.id, unitIndex)) ?? 0,
    assigneeIds,
    participants,
  )
  return food.map((portion, index) => ({
    id: portion.id,
    foodCents: portion.cents,
    tipCents: tip[index]?.cents ?? 0,
  }))
}

export function calculateBillTotals(input: BillCalculationInput): BillTotals {
  const owedByParticipant: Record<string, number> = {}
  for (const p of input.participants) {
    owedByParticipant[p.id] = 0
  }

  const tipCents = input.tipCents ?? 0
  const tipByUnit = allocateTipToUnits(input.items, tipCents)
  let billTotalCents = Math.max(0, tipCents)

  for (const item of input.items) {
    billTotalCents += lineTotalCents(item)

    const itemAssignments = input.assignments.filter(
      (a) => a.itemId === item.id,
    )

    for (let unitIndex = 0; unitIndex < item.quantity; unitIndex++) {
      for (const portion of unitPortions(
        item,
        unitIndex,
        itemAssignments,
        input.participants,
        tipByUnit,
      )) {
        owedByParticipant[portion.id] =
          (owedByParticipant[portion.id] ?? 0) +
          portion.foodCents +
          portion.tipCents
      }
    }
  }

  const paidByParticipant: Record<string, number> = {}
  for (const p of input.participants) {
    paidByParticipant[p.id] = 0
  }
  for (const payment of input.payments) {
    paidByParticipant[payment.participantId] =
      (paidByParticipant[payment.participantId] ?? 0) + payment.amountCents
  }

  const byParticipant: Record<string, ParticipantTotals> = {}
  for (const p of input.participants) {
    const owedCents = owedByParticipant[p.id] ?? 0
    const paidCents = paidByParticipant[p.id] ?? 0
    const balanceCents = owedCents - paidCents
    byParticipant[p.id] = {
      owedCents,
      paidCents,
      balanceCents,
      status: paymentStatus(owedCents, paidCents),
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

export function calculateParticipantBreakdown(
  input: BillBreakdownInput,
  participantId: string,
): ParticipantBreakdown {
  const lines: ParticipantBreakdownLine[] = []
  let itemsSubtotalCents = 0
  let tipCents = 0
  const tipByUnit = allocateTipToUnits(input.items, input.tipCents ?? 0)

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
      const portions = unitPortions(
        item,
        unitIndex,
        itemAssignments,
        input.participants,
        tipByUnit,
      )
      const portion = portions.find((p) => p.id === participantId)
      if (!portion) continue
      amountCents += portion.foodCents
      tipCents += portion.tipCents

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

  if (tipCents > 0) {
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
