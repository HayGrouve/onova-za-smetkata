import { useQuery } from 'convex/react'
import { useCallback, useRef } from 'react'
import { useConfirmAction } from '#/components/confirm-action-provider.tsx'
import type { ConfirmOptions } from '#/lib/destructive-action-copy.ts'
import { getMoneyMoveCopy, moneyMoveLines } from '#/lib/money-move-copy.ts'
import { buildParticipantLabels } from '#/lib/participant-labels.ts'
import { api } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import { moneyMoves } from '../../shared/money-moves.ts'
import type { MoneyChange } from '../../shared/money-moves.ts'

export interface MoneyMoveGuard {
  /** The change moves the sum of somebody who paid or marked it as sent. */
  moves: (change: MoneyChange) => boolean
  /**
   * True when the change may go on: nobody's money moves, or the Host saw
   * whose and said yes. `base` is a question the action asks in any case.
   */
  allows: (change: MoneyChange, base?: ConfirmOptions) => Promise<boolean>
}

/**
 * Every way to change the tip, the discount, the service charge, a line or
 * who is on the bill asks here first. Works it out from the bill as it is at that moment.
 */
export function useMoneyMoveGuard(billId: Id<'bills'>): MoneyMoveGuard {
  const data = useQuery(api.bills.get, { billId })
  const sent = useQuery(
    api.combinedPayments.listPendingForBill,
    data && data.bill.status !== 'final' ? { billId } : 'skip',
  )
  const { confirm } = useConfirmAction()
  const latest = useRef({ data, sent })
  latest.current = { data, sent }

  const linesFor = useCallback((change: MoneyChange): string[] => {
    const now = latest.current
    if (!now.data) return []
    const labels = buildParticipantLabels(now.data.participants)
    return moneyMoveLines(
      moneyMoves({ bill: now.data, change, sent: now.sent ?? [] }),
      (seatId) => labels[seatId] ?? 'Участник',
    )
  }, [])

  const moves = useCallback(
    (change: MoneyChange) => linesFor(change).length > 0,
    [linesFor],
  )
  const allows = useCallback(
    async (change: MoneyChange, base?: ConfirmOptions) => {
      let lines = linesFor(change)
      if (lines.length === 0 && !base) return true
      for (;;) {
        const question = lines.length > 0 ? getMoneyMoveCopy(lines, base) : base
        if (question && !(await confirm(question))) return false
        // A payment may have landed while it was open: what the Host said yes
        // to must still be what happens.
        const now = linesFor(change)
        if (now.length === 0 || now.join('\n') === lines.join('\n')) return true
        lines = now
      }
    },
    [linesFor, confirm],
  )
  return { moves, allows }
}
