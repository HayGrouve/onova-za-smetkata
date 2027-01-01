import type { Id } from '../../convex/_generated/dataModel'

/**
 * What one page hands to a bill's own: the photos picked on Home for the bill
 * it made, that the Host types the lines by hand, and the photos that went up
 * while the Host was elsewhere. In memory only, since a File cannot outlive
 * the page anyway, and taken once.
 */
export type BillStart = { kind: 'photos'; files: File[] } | { kind: 'manual' }

const starts = new Map<string, BillStart>()
const unread = new Map<string, Id<'billReceipts'>[]>()

/**
 * Photos already waiting for that bill stay with it: a start nobody opened
 * leaves it empty, and the server gives an empty bill to the next one.
 */
export function leaveStartFor(billId: string, start: BillStart): void {
  const before = starts.get(billId)
  const files = [before, start].flatMap((s) =>
    s?.kind === 'photos' ? s.files : [],
  )
  starts.set(billId, files.length > 0 ? { kind: 'photos', files } : start)
}

export function startWaitsFor(
  billId: string,
  kind: BillStart['kind'],
): boolean {
  return starts.get(billId)?.kind === kind
}

export function takePhotosFor(billId: string): File[] | null {
  const start = starts.get(billId)
  if (start?.kind !== 'photos') return null
  starts.delete(billId)
  return start.files
}

/** True once: the line sheet opens by itself on the new bill. */
export function takeManualStartFor(billId: string): boolean {
  if (!startWaitsFor(billId, 'manual')) return false
  starts.delete(billId)
  return true
}

/** Photos that went up after the Host left: read once they are back. */
export function leaveUnreadFor(
  billId: string,
  receiptIds: Id<'billReceipts'>[],
): void {
  if (receiptIds.length === 0) return
  unread.set(billId, [...(unread.get(billId) ?? []), ...receiptIds])
}

export function takeUnreadFor(billId: string): Id<'billReceipts'>[] {
  const receiptIds = unread.get(billId) ?? []
  unread.delete(billId)
  return receiptIds
}
