import { useConvex, useQuery } from 'convex/react'
import { ConvexHttpClient } from 'convex/browser'
import { useEffect, useEffectEvent, useMemo, useSyncExternalStore } from 'react'
import { api } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import { seatMergedInto } from '#/lib/guest-flow-session/guest-flow-session.ts'
import type {
  BillNow,
  StoredGuestSession,
} from '#/lib/guest-flow-session/guest-flow-session.ts'
import { createGuestSessionToken } from '#/lib/guest-flow-session/local-seat-store.ts'
import { createKeptValue } from '#/lib/kept-value.ts'
import { createTransferOutbox } from '#/lib/transfer-outbox.ts'
import type {
  TransferIntent,
  TransferOutbox,
  TransferServer,
} from '#/lib/transfer-outbox.ts'

/** While something is undelivered and the page is in view. */
const RETRY_MS = 5_000

/**
 * Over plain HTTP, not the page's socket: with `keepalive` the browser finishes
 * the request even when the page is frozen or closed behind the bank app.
 */
function keepaliveServer(url: string): TransferServer {
  const client = (signal: AbortSignal) =>
    new ConvexHttpClient(url, {
      logger: false,
      fetch: (input, init) =>
        fetch(input, { ...init, keepalive: true, signal }),
    })
  return {
    deliver: (args, signal) =>
      client(signal).mutation(
        api.combinedPayments.deliverTransfer,
        {
          ...args,
          billId: args.billId as Id<'bills'>,
          otherParticipantIds: args.otherParticipantIds as Id<'participants'>[],
        },
        { skipQueue: true },
      ),
    withdraw: (args, signal) =>
      client(signal).mutation(
        api.combinedPayments.withdrawTransfer,
        { ...args, billId: args.billId as Id<'bills'> },
        { skipQueue: true },
      ),
  }
}

let outbox: TransferOutbox | null = null

/** One per phone: it outlives the claim, join and pay pages. */
function useOutbox(): TransferOutbox {
  const { url } = useConvex()
  outbox ??= createTransferOutbox({
    kept: createKeptValue('onova-guest-marked-payments'),
    server: keepaliveServer(url),
    newId: createGuestSessionToken,
  })
  return outbox
}

const NONE: TransferIntent[] = []

function useIntents(from: TransferOutbox): TransferIntent[] {
  return useSyncExternalStore(from.subscribe, from.list, () => NONE)
}

/** Seats this phone marked a payment for: the bill says if one was merged away. */
export function useMarkedSeatIds(billId: string): string[] {
  const intents = useIntents(useOutbox())
  return useMemo(
    () => [
      ...new Set(
        intents
          .filter((intent) => intent.billId === billId)
          .map((intent) => intent.seatId),
      ),
    ],
    [intents, billId],
  )
}

/**
 * The payments this phone marked for its seat, and their way to the server:
 * sent in the tap, and again whenever the page is back, until the server has
 * them. `session` is null while the phone may not send (no seat, bill closed).
 */
export function useGuestTransfers({
  billId,
  session,
  bill,
}: {
  billId: Id<'bills'>
  session: StoredGuestSession | null
  /** For a seat the Host merged since the tap. */
  bill: BillNow | undefined
}) {
  const box = useOutbox()
  const intents = useIntents(box)
  const seatId = session?.participantId
  const sessionToken = session?.sessionToken

  const mine = useMemo(
    () =>
      intents.filter(
        (intent) =>
          intent.billId === billId &&
          (intent.seatId === seatId ||
            (bill !== undefined &&
              seatId !== undefined &&
              seatMergedInto(bill.seatMerges, intent.seatId, bill.participants)
                ?.intoId === seatId)),
      ),
    [intents, billId, seatId, bill],
  )
  const intent = mine.find((one) => !one.withdrawn) ?? null

  // Asked on the page's own socket, so the answer comes together with the
  // request itself: the slip goes from „not sent“ to „Чака“ in one step. Also
  // when the server took the payment and only its answer was lost.
  const delivered = useQuery(
    api.combinedPayments.isTransferDelivered,
    intent ? { billId, intentId: intent.intentId } : 'skip',
  )
  const deliveredId = delivered ? intent?.intentId : undefined
  useEffect(() => {
    if (deliveredId) box.drop(deliveredId)
  }, [box, deliveredId])

  const resend = useEffectEvent(() => {
    if (sessionToken && document.visibilityState === 'visible') {
      box.resend(mine, sessionToken)
    }
  })
  const undelivered = mine.some((one) => !one.delivered)
  useEffect(() => {
    if (!sessionToken || !undelivered) return
    const again = () => resend()
    again()
    const timer = window.setInterval(again, RETRY_MS)
    document.addEventListener('visibilitychange', again)
    window.addEventListener('pageshow', again)
    window.addEventListener('online', again)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', again)
      window.removeEventListener('pageshow', again)
      window.removeEventListener('online', again)
    }
  }, [sessionToken, seatId, undelivered])

  useEffect(() => {
    const onStorage = () => box.changed()
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [box])

  return {
    /** The marked payment the server is not known to have yet. */
    intent,
    keep: (tap: Omit<Parameters<TransferOutbox['keep']>[0], 'billId'>) =>
      box.keep({ ...tap, billId }),
    drop: box.drop,
    send: (intentId: string) => {
      if (sessionToken) box.send(intentId, sessionToken)
    },
    /** „Опитай сега“ */
    retry: () => {
      if (sessionToken) box.resend(mine, sessionToken, { asked: true })
    },
    withdraw: (intentId: string) => {
      if (sessionToken) box.withdraw(intentId, sessionToken)
    },
  }
}

export type GuestTransfers = ReturnType<typeof useGuestTransfers>
