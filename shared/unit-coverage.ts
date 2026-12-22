import type { AssignmentInput, ItemInput } from './bill-calculations'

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

/** Units nobody has taken, over all lines. */
export function countFreeUnits(
  items: ItemInput[],
  assignments: AssignmentInput[],
): number {
  let free = 0
  for (const item of items) {
    const taken = new Set(
      assignments
        .filter(
          (row) => row.itemId === item.id && row.unitIndex < item.quantity,
        )
        .map((row) => row.unitIndex),
    )
    free += item.quantity - taken.size
  }
  return free
}

export function itemHasFullUnitCoverage(
  item: ItemInput,
  assignments: AssignmentInput[],
): boolean {
  return !itemHasEmptyUnit(item, assignments)
}
