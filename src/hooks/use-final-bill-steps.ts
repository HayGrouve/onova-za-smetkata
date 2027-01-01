import { useNavigate, useRouter, useRouterState } from '@tanstack/react-router'
import type { HistoryState } from '@tanstack/react-router'
import { useEffect, useRef } from 'react'
import type { BillStep } from '#/lib/bill-steps.ts'
import { shouldRedirectFinalBillToSummary } from '../../shared/bill-editing-controller.ts'

/** The history state of one more step on the same bill. */
export function nextBillStop(prev: HistoryState): HistoryState {
  return { billStops: (prev.billStops ?? 0) + 1 }
}

/**
 * A closed bill has one page to show, whatever steps were walked while it was
 * open: it takes the place of the first of them, so the next Back leaves the
 * bill. Forward onto a step that is left over comes back to it.
 */
export function useFinalBillSteps(
  billId: string,
  status: 'draft' | 'final',
  step: BillStep,
) {
  const navigate = useNavigate()
  const router = useRouter()
  const stops = useRouterState({ select: (s) => s.location.state.billStops })
  const entry = useRouterState({ select: (s) => s.location.state.__TSR_key })
  /** The history entry being left: the browser takes a moment. */
  const leavingRef = useRef<string | undefined>(undefined)

  // Closed just now: its total and its stamp are at the top. Not on every look
  // at a closed bill, which keeps its place on a reload.
  const openRef = useRef(false)
  useEffect(() => {
    if (status === 'final' && openRef.current) window.scrollTo({ top: 0 })
    openRef.current = status !== 'final'
  }, [status])

  useEffect(() => {
    if (leavingRef.current && leavingRef.current === entry) return
    const sentHere = leavingRef.current !== undefined
    leavingRef.current = undefined
    if (status !== 'final') return
    if (stops) {
      leavingRef.current = entry
      router.history.go(-stops)
      return
    }
    // Sent back to „Плащане“ itself: again from the top, not where it was left.
    if (sentHere || shouldRedirectFinalBillToSummary(status, step)) {
      // Replace: Back must not land on a step that only sends it here again.
      void navigate({
        to: '/bills/$billId',
        params: { billId },
        search: { step: 4 },
        resetScroll: true,
        replace: true,
      })
    }
  }, [billId, entry, navigate, router, status, step, stops])
}
