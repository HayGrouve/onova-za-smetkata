import { useNavigate } from '@tanstack/react-router'
import { useMutation, useQuery } from 'convex/react'
import { useRef, useState } from 'react'
import { toast } from 'sonner'
import { useSubscriptionPaywall } from '#/components/subscription/subscription-provider.tsx'
import { leaveStartFor } from '#/lib/photo-start.ts'
import type { BillStart } from '#/lib/photo-start.ts'
import { api } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'

/**
 * Starting a bill from a photo or by hand. The camera opens in the tap itself
 * (`mayStart` awaits nothing), and the bill is made only once there is a
 * photo: a closed camera leaves nothing behind.
 */
export function useStartBill() {
  const navigate = useNavigate()
  const createBill = useMutation(api.bills.create)
  const limits = useQuery(api.startLimits.get, {})
  const { handleMutationError, openPaywall } = useSubscriptionPaywall()
  const [starting, setStarting] = useState(false)
  /** Two taps before the next render still make one bill. */
  const startingRef = useRef(false)

  /**
   * Asked at the tap, before the camera: false once it said which limit is
   * used up. Limits not loaded yet let it through; the server still decides.
   */
  function mayStart(kind: BillStart['kind']): boolean {
    if (startingRef.current) return false
    const now = Date.now()
    const usedUp = [
      ...(limits?.bill ?? []),
      ...(kind === 'photos' ? (limits?.scan ?? []) : []),
    ].find((limit) => limit.until > now)
    if (!usedUp) return true
    if (usedUp.quota) openPaywall(usedUp.quota, usedUp.message)
    else toast.error(usedUp.message)
    return false
  }

  /** Make the bill and open it on „Бележка“, where the photos go up. */
  async function start(
    begin: BillStart,
    create: () => Promise<Id<'bills'>> = () => createBill({}),
  ) {
    if (startingRef.current) return
    startingRef.current = true
    setStarting(true)
    try {
      const billId = await create()
      leaveStartFor(billId, begin)
      await navigate({
        to: '/bills/$billId',
        params: { billId },
        search: { step: 1 },
      })
    } catch (error) {
      if (!handleMutationError(error)) {
        toast.error('Неуспешно създаване на сметка')
      }
    } finally {
      startingRef.current = false
      setStarting(false)
    }
  }

  return { mayStart, start, starting }
}
