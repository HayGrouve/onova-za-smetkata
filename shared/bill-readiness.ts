import type {
  AssignmentInput,
  ItemInput,
  ParticipantInput,
} from './bill-calculations'
import { lineTotalCents } from './bill-calculations'
import { itemHasFullUnitCoverage } from './unit-coverage'

export interface BillReadinessInput {
  restaurantName: string
  participants: ParticipantInput[]
  items: ItemInput[]
  assignments: AssignmentInput[]
  hostParticipantId?: string
}

export interface PreparedBillInput {
  restaurantName: string
  items: ItemInput[]
  assignments: AssignmentInput[]
}

export function isRestaurantReady(restaurantName: string): boolean {
  return restaurantName.trim().length > 0
}

export function hasAtLeastOneParticipant(
  participants: ParticipantInput[],
): boolean {
  return participants.length >= 1
}

/** Every item has a unit price greater than zero. */
export function hasPricedItems(items: ItemInput[]): boolean {
  return items.length > 0 && items.every((item) => item.unitPriceCents > 0)
}

/** At least one item line has a positive total (unit price × quantity). */
export function hasItemsWithPositiveLineTotal(items: ItemInput[]): boolean {
  return items.some((item) => lineTotalCents(item) > 0)
}

function hasFullUnitCoverageOnAllItems(
  items: ItemInput[],
  assignments: AssignmentInput[],
): boolean {
  return (
    items.length > 0 &&
    items.every((item) => itemHasFullUnitCoverage(item, assignments))
  )
}

/**
 * Prepared bill milestone (GLOSSARY.md): restaurant, priced items, every Unit
 * assigned. No Guest seat is needed up front: Guests may add themselves from
 * the link, and a Unit counts once anyone — the Host included — holds it.
 */
export function isPreparedBill(input: PreparedBillInput): boolean {
  return (
    isRestaurantReady(input.restaurantName) &&
    hasPricedItems(input.items) &&
    hasFullUnitCoverageOnAllItems(input.items, input.assignments)
  )
}

export function isPreparedBillFromParticipants(
  input: BillReadinessInput,
): boolean {
  return isPreparedBill({
    restaurantName: input.restaurantName,
    items: input.items,
    assignments: input.assignments,
  })
}

/** Editor step 3 / allocation guidance: priced items, full Unit coverage. */
export function isAllocationReady(input: {
  items: ItemInput[]
  assignments: AssignmentInput[]
}): boolean {
  return (
    hasPricedItems(input.items) &&
    hasFullUnitCoverageOnAllItems(input.items, input.assignments)
  )
}

/** Step 1 — restaurant name present and every item priced. */
export function isBillDetailsStepReady(input: {
  restaurantName: string
  items: ItemInput[]
}): boolean {
  return isRestaurantReady(input.restaurantName) && hasPricedItems(input.items)
}
