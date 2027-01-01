/**
 * What Home hands to the page of the bill it just made: the photos picked
 * there, or that the Host types the lines by hand. In memory only, since a
 * File cannot outlive the page anyway, and taken once.
 */
export type BillStart = { kind: 'photos'; files: File[] } | { kind: 'manual' }

let left: { billId: string; start: BillStart } | null = null

export function leaveStartFor(billId: string, start: BillStart): void {
  left = { billId, start }
}

export function startWaitsFor(
  billId: string,
  kind: BillStart['kind'],
): boolean {
  return left?.billId === billId && left.start.kind === kind
}

export function takePhotosFor(billId: string): File[] | null {
  if (left?.billId !== billId || left.start.kind !== 'photos') return null
  const { files } = left.start
  left = null
  return files
}

/** True once: the line sheet opens by itself on the new bill. */
export function takeManualStartFor(billId: string): boolean {
  if (!startWaitsFor(billId, 'manual')) return false
  left = null
  return true
}
