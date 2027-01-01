import { parseQuickBill } from '../../shared/quick-bill.ts'
import {
  movedContentKey,
  quickBillFromBill,
} from '../../shared/quick-bill-from-bill.ts'
import {
  keepQuickBill,
  readQuickBill,
  writeQuickBill,
} from './quick-bill-storage.ts'
import type { StoredQuickBill } from './quick-bill-storage.ts'

type Draft = Omit<Parameters<typeof quickBillFromBill>[0], 'now'>

export type FinishOutcome =
  { ok: true } | { ok: false; reason: 'joined' | 'changed' }

/** What the move put away, in case the draft cannot go after all. */
let replaced: { moved: string; previous: StoredQuickBill | null } | null = null
const finishing = new Set<string>()

/**
 * „Без линк“, first half: the draft is written down as the phone's Бърза
 * сметка, still pointing at the draft. False when it does not fit or the
 * phone refuses to keep it; then nothing changed.
 */
export function copyDraftToPhone(
  billId: string,
  draft: Draft,
  now: number = Date.now(),
): boolean {
  const bill = parseQuickBill(quickBillFromBill({ ...draft, now }))
  if (!bill) return false
  const previous = readQuickBill(now)
  const next: StoredQuickBill = {
    bill,
    scan: { phase: 'read' },
    movedFrom: { billId, content: movedContentKey(draft) },
  }
  if (!keepQuickBill(next)) return false
  replaced = { moved: JSON.stringify(next), previous }
  return true
}

/**
 * Second half, run again until it has an answer: the draft goes. Refused
 * (someone joined it, or it changed on another phone), the draft stays the
 * bill and the untouched copy leaves the phone; a copy already in use stays
 * beside it. An error changes nothing: the next visit asks again.
 */
export async function finishMove(
  finish: (args: { billId: string; content: string }) => Promise<FinishOutcome>,
): Promise<{
  billId: string
  reason: 'joined' | 'changed'
  kept: boolean
} | null> {
  const from = readQuickBill()?.movedFrom
  if (!from || finishing.has(from.billId)) return null
  finishing.add(from.billId)
  try {
    const outcome = await finish(from)
    const current = readQuickBill()
    if (current?.movedFrom?.billId !== from.billId) return null
    if (!outcome.ok && replaced?.moved === JSON.stringify(current)) {
      writeQuickBill(replaced.previous)
      replaced = null
      return { billId: from.billId, reason: outcome.reason, kept: false }
    }
    replaced = null
    const { movedFrom: _done, ...rest } = current
    writeQuickBill(rest)
    return outcome.ok
      ? null
      : { billId: from.billId, reason: outcome.reason, kept: true }
  } finally {
    finishing.delete(from.billId)
  }
}
