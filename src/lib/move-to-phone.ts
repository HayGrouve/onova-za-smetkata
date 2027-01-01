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

type Draft = Omit<Parameters<typeof quickBillFromBill>[0], 'now'>

export type FinishOutcome =
  { ok: true } | { ok: false; reason: 'joined' | 'changed' }

const finishing = new Set<string>()

/**
 * „Без линк“, first half: the draft is written down as the phone's Бърза
 * сметка, still pointing at the draft and holding the one it replaced, so a
 * reload before the second half loses neither. False when it does not fit or the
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
  return keepQuickBill({
    bill,
    scan: { phase: 'read' },
    movedFrom: {
      billId,
      content: movedContentKey(draft),
      untouched: true,
      // One step back is enough: a copy of a copy would only grow.
      previous: previous?.movedFrom
        ? { ...previous, movedFrom: { ...previous.movedFrom, previous: null } }
        : previous,
    },
  })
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
    const outcome = await finish({
      billId: from.billId,
      content: from.content,
    })
    const current = readQuickBill()
    if (current?.movedFrom?.billId !== from.billId) return null
    if (!outcome.ok && current.movedFrom.untouched) {
      writeQuickBill(current.movedFrom.previous)
      return { billId: from.billId, reason: outcome.reason, kept: false }
    }
    const { movedFrom: _done, ...rest } = current
    writeQuickBill(rest)
    return outcome.ok
      ? null
      : { billId: from.billId, reason: outcome.reason, kept: true }
  } finally {
    finishing.delete(from.billId)
  }
}
