import { useEffect } from 'react'
import { toast } from 'sonner'
import type { GuestTransfers } from '#/hooks/use-guest-transfers.ts'
import { PAY_COPY } from '#/lib/pay-copy.ts'

const TOAST_ID = 'undelivered-payment'
/** The page has just opened and sends it: usually it is there before this. */
const SETTLE_MS = 2_000

/**
 * On the claim page, where a phone lands after its seat lapsed in the bank
 * app: the Host does not know of the payment yet. Stays until they do; the
 * Pay step says the same on the slip itself.
 */
export function useUndeliveredToast(
  { intent, retry }: GuestTransfers,
  hostName: string,
) {
  const text =
    intent && !intent.delivered
      ? intent.refused
        ? PAY_COPY.refused(hostName, intent.refused)
        : intent.late
          ? PAY_COPY.undelivered(hostName, intent.method === 'cash')
          : null
      : null

  useEffect(() => {
    if (text === null) return
    const timer = setTimeout(() => {
      toast(text, {
        id: TOAST_ID,
        duration: Infinity,
        action: {
          label: PAY_COPY.retryNow,
          onClick: (event) => {
            // It goes when the payment has arrived, not on the tap.
            event.preventDefault()
            retry()
          },
        },
      })
    }, SETTLE_MS)
    return () => {
      clearTimeout(timer)
      toast.dismiss(TOAST_ID)
    }
    // `retry` is new on every render; the toast changes with its words.
  }, [text])
}
