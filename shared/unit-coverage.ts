import type { AssignmentInput, ItemInput } from './bill-calculations'
import { unitKey } from './claim-groups'
import type { UnitRef } from './claim-groups'

export function itemHasEmptyUnit(
  item: ItemInput,
  assignments: AssignmentInput[],
): boolean {
  for (let unitIndex = 0; unitIndex < item.quantity; unitIndex++) {
    const covered = assignments.some(
      (assignment) =>
        assignment.itemId === item.id && assignment.unitIndex === unitIndex,
    )
    if (!covered) return true
  }
  return false
}

/** The one word for free Units on every Host screen: „Ничия“ / „Ничии“. */
export function freeUnitsWord(count: number): string {
  return count === 1 ? 'Ничия' : 'Ничии'
}

/** „1 ничия“, „3 ничии“. */
export function freeUnitsText(count: number): string {
  return `${count} ${freeUnitsWord(count).toLowerCase()}`
}

/** The Units nobody has taken, line by line. */
export function freeUnits<TItemId extends string>(
  items: ReadonlyArray<{ id: TItemId; quantity: number }>,
  assignments: readonly UnitRef[],
): Array<{ itemId: TItemId; unitIndex: number }> {
  const taken = new Set(assignments.map(unitKey))
  return items.flatMap((item) =>
    Array.from({ length: item.quantity }, (_, unitIndex) => ({
      itemId: item.id,
      unitIndex,
    })).filter((unit) => !taken.has(unitKey(unit))),
  )
}

/** The same Units, in any order and each named once. */
export function isSameUnitSet(
  a: readonly UnitRef[],
  b: readonly UnitRef[],
): boolean {
  const left = new Set(a.map(unitKey))
  return (
    a.length === b.length &&
    left.size === a.length &&
    new Set(b.map(unitKey)).size === b.length &&
    b.every((unit) => left.has(unitKey(unit)))
  )
}

/** How many Units nobody has taken, over all lines. */
export function countFreeUnits(
  items: ItemInput[],
  assignments: AssignmentInput[],
): number {
  return freeUnits(items, assignments).length
}

export function itemHasFullUnitCoverage(
  item: ItemInput,
  assignments: AssignmentInput[],
): boolean {
  return !itemHasEmptyUnit(item, assignments)
}
