import { useConvex, useQueries } from 'convex/react'
import { ConvexHttpClient } from 'convex/browser'
import {
  useEffect,
  useEffectEvent,
  useMemo,
  useState,
  useSyncExternalStore,
} from 'react'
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

/**
 * Seats this phone marked a payment for: the bill says if one was merged away.
 * Only grows, so a payment that arrives does not load the bill anew.
 */
export function useMarkedSeatIds(billId: string): string[] {
  const intents = useIntents(useOutbox())
  const [seatIds, setSeatIds] = useState<string[]>([])
  const added = intents
    .filter((one) => one.billId === billId && !seatIds.includes(one.seatId))
    .map((one) => one.seatId)
  if (added.length === 0) return seatIds
  const next = [...new Set([...seatIds, ...added])]
  setSeatIds(next)
  return next
}

/** The bill as this phone sees it now, for payments marked on it earlier. */
type BillForPayments = BillNow & {
  participantBalances: Array<{
    participantId: string
    owedCents: number
    remainingCents: number
  }>
}

/** The seat a payment was marked for, wherever the Host merged it since. */
function seatNow(intent: TransferIntent, bill: BillNow | undefined): string {
  return (
    (bill &&
      seatMergedInto(bill.seatMerges, intent.seatId, bill.participants)
        ?.intoId) ??
    intent.seatId
  )
}

/**
 * This bill's marked payments, in two: `mine`, for the seat this phone holds,
 * which it sends by itself; and `lost`, which it cannot send any more (the
 * seat was removed, or another phone has it, or the bill is closed) and the
 * Host does not know of. Nobody but the Guest can tell the Host about those.
 */
function useBillPayments(
  box: TransferOutbox,
  billId: Id<'bills'>,
  bill: BillForPayments | undefined,
  { seatId, closed }: { seatId: string | undefined; closed: boolean },
) {
  const all = useIntents(box)
  const intents = useMemo(
    () => all.filter((one) => one.billId === billId && !one.withdrawn),
    [all, billId],
  )

  // Asked on the page's own socket, so the answer comes together with the
  // request itself: the slip goes from „not sent“ to „Чака“ in one step. Also
  // when the server took the payment and only its answer was lost. A closed
  // bill no longer remembers. `useQueries`, not `useQuery`: against functions
  // from before this query it gives an error back instead of throwing the page.
  const arrived = useQueries(
    useMemo(
      () =>
        Object.fromEntries(
          (closed ? [] : intents).map(({ intentId }) => [
            intentId,
            {
              query: api.combinedPayments.isTransferDelivered,
              args: { billId, intentId },
            },
          ]),
        ),
      [intents, billId, closed],
    ),
  ) as Record<string, boolean | Error | undefined>
  const arrivedIds = intents
    .map((one) => one.intentId)
    .filter((id) => arrived[id] === true)
    .join(' ')
  useEffect(() => {
    for (const id of arrivedIds.split(' ')) if (id) box.drop(id)
  }, [box, arrivedIds])

  const mine = closed
    ? []
    : intents.filter(
        (one) => one.seatId === seatId || seatNow(one, bill) === seatId,
      )
  const settled = (one: TransferIntent) =>
    bill?.participantBalances.some(
      (seat) =>
        seat.participantId === seatNow(one, bill) &&
        seat.owedCents > 0 &&
        seat.remainingCents <= 0,
    )
  const lost = !bill
    ? []
    : intents.filter(
        (one) =>
          !one.delivered &&
          !one.dismissed &&
          !mine.includes(one) &&
          (closed
            ? !settled(one)
            : arrived[one.intentId] !== undefined &&
              arrived[one.intentId] !== true),
      )
  return { mine, lost }
}

/** What the join page shows, where this phone holds no seat. */
export function useLostPayments(
  billId: Id<'bills'>,
  bill: BillForPayments | undefined,
  closed: boolean,
) {
  const box = useOutbox()
  const { lost } = useBillPayments(box, billId, bill, {
    seatId: undefined,
    closed,
  })
  return { lost, dismiss: box.dismiss }
}

export type LostPayments = ReturnType<typeof useLostPayments>

/**
 * The payments this phone marked for its seat, and their way to the server:
 * sent in the tap, and again whenever the page is back, until the server has
 * them. Nothing goes out without a `session` (no seat) or once `closed`.
 */
export function useGuestTransfers({
  billId,
  session,
  bill,
  closed,
}: {
  billId: Id<'bills'>
  session: StoredGuestSession | null
  /** For a seat the Host merged since the tap. */
  bill: BillForPayments | undefined
  closed: boolean
}) {
  const box = useOutbox()
  const seatId = session?.participantId
  const sessionToken = closed ? undefined : session?.sessionToken
  const { mine, lost } = useBillPayments(box, billId, bill, { seatId, closed })
  const intent = mine.at(0) ?? null
  // With what the Guest took back and the server has not heard: that goes too.
  const withdrawn = useIntents(box).filter(
    (one) =>
      one.withdrawn && one.billId === billId && seatNow(one, bill) === seatId,
  )
  const unheard = [...withdrawn, ...mine]

  const resend = useEffectEvent(() => {
    if (sessionToken && document.visibilityState === 'visible') {
      box.resend(unheard, sessionToken)
    }
  })
  const undelivered = unheard.some((one) => !one.delivered)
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
    lost,
    dismiss: box.dismiss,
    keep: (tap: Omit<Parameters<TransferOutbox['keep']>[0], 'billId'>) =>
      box.keep({ ...tap, billId }),
    drop: box.drop,
    send: (intentId: string) => {
      if (sessionToken) box.send(intentId, sessionToken)
    },
    /** „Опитай сега“ */
    retry: () => {
      if (sessionToken) box.resend(unheard, sessionToken, { asked: true })
    },
    withdraw: (intentId: string) => {
      if (sessionToken) box.withdraw(intentId, sessionToken)
    },
  }
}

export type GuestTransfers = ReturnType<typeof useGuestTransfers>
