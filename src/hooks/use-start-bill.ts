import { useNavigate, useRouter } from '@tanstack/react-router'
import { useMutation, useQuery } from 'convex/react'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useSubscriptionPaywall } from '#/components/subscription/subscription-provider.tsx'
import { getConvexErrorData } from '#/lib/convex-error.ts'
import { saysOffline } from '#/lib/offline.ts'
import { leaveStartFor } from '#/lib/photo-start.ts'
import type { BillStart } from '#/lib/photo-start.ts'
import { api } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'

export const BILL_NOT_MADE = 'Сметката не се създаде. Опитай пак.'

/** Longer than this and the Host hears what is going on. */
const SLOW_START_MS = 4000

/**
 * Starting a bill from a photo or by hand. The camera opens in the tap itself
 * (`mayStart` awaits nothing), and the bill is made only once there is a
 * photo: a closed camera leaves nothing behind.
 */
export function useStartBill(
  /** Makes the bill; the welcome sheet's is the guided first one. */
  create?: () => Promise<Id<'bills'>>,
) {
  const navigate = useNavigate()
  const router = useRouter()
  const createBill = useMutation(api.bills.create)
  const limits = useQuery(api.startLimits.get, {})
  const { handleMutationError, openPaywall } = useSubscriptionPaywall()
  /** What is being started, and whether it takes long. */
  const [underway, setUnderway] = useState<{
    kind: BillStart['kind']
    slow: boolean
  } | null>(null)
  /**
   * The start going on, if any: two taps before the next render still make
   * one bill, and one the Host gave up on opens nothing.
   */
  const attemptRef = useRef<symbol | null>(null)
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  /**
   * Asked at the tap, before the camera: false once it said what is in the
   * way (no connection, a used-up limit). Limits not loaded yet let it
   * through; the server still decides.
   */
  function mayStart(kind: BillStart['kind']): boolean {
    if (attemptRef.current || saysOffline()) return false
    const now = Date.now()
    const isUsedUp = (limit: { until: number }) => limit.until > now
    const noBill = limits?.bill.find(isUsedUp)
    const noScan = kind === 'photos' ? limits?.scan.find(isUsedUp) : undefined
    const usedUp = noBill ?? noScan
    if (!usedUp) return true
    if (usedUp.quota) openPaywall(usedUp.quota, usedUp.message)
    else if (noBill) toast.error(usedUp.message)
    else {
      // The toast lies over the button of the same name, so it has its own.
      toast.error(usedUp.message, {
        action: {
          label: 'Въведи на ръка',
          onClick: () => {
            if (mayStart('manual')) void start({ kind: 'manual' })
          },
        },
        actionButtonStyle: { height: 44 },
        // Over the welcome sheet too, where the page takes no taps: a tap on
        // the words must not go through to what closes the sheet.
        style: { pointerEvents: 'auto' },
      })
    }
    return false
  }

  /**
   * Make the bill and open it on „Бележка“, where the photos go up. False when
   * nothing came of it here: given up on, refused, or the Host went on.
   */
  async function start(begin: BillStart): Promise<boolean> {
    if (attemptRef.current) return false
    const attempt = Symbol()
    const givenUp = () => attemptRef.current !== attempt
    attemptRef.current = attempt
    setUnderway({ kind: begin.kind, slow: false })
    const slowTimer = setTimeout(() => {
      if (!givenUp()) setUnderway({ kind: begin.kind, slow: true })
    }, SLOW_START_MS)
    const startedOn = router.history.location.pathname
    try {
      const billId = await (create ? create() : createBill({}))
      // Left empty, it is the bill the next start opens.
      if (givenUp()) return false
      leaveStartFor(billId, begin)
      const open = () =>
        navigate({
          to: '/bills/$billId',
          params: { billId },
          search: { step: 1 },
        })
      if (
        !mountedRef.current ||
        router.history.location.pathname !== startedOn
      ) {
        // The Host went on with something else: it waits for them on Home.
        // The photo lives in this page only, so the toast asks for it now.
        toast(
          begin.kind === 'photos'
            ? 'Новата сметка е готова. Отвори я, за да влезе снимката.'
            : 'Новата сметка е готова и те чака в началото.',
          { action: { label: 'Отвори', onClick: () => void open() } },
        )
        return mountedRef.current
      }
      await open()
      return true
    } catch (error) {
      if (givenUp() || handleMutationError(error)) return false
      toast.error(getConvexErrorData(error) ?? BILL_NOT_MADE)
      return false
    } finally {
      clearTimeout(slowTimer)
      if (!givenUp()) {
        attemptRef.current = null
        setUnderway(null)
      }
    }
  }

  /** „Откажи“ on a start that takes long: the photo is let go of. */
  function giveUp() {
    attemptRef.current = null
    setUnderway(null)
  }

  return {
    mayStart,
    start,
    starting: underway !== null,
    /** What takes long to start, until it opens or is given up on. */
    slowStart: underway?.slow ? underway.kind : null,
    giveUp,
  }
}
