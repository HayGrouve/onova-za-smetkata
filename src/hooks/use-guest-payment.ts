import { useMutation, useQuery } from 'convex/react'
import { useState } from 'react'
import { toast } from 'sonner'
import { copyToClipboard } from '#/lib/copy-to-clipboard.ts'
import { formatEur } from '#/lib/format-currency.ts'
import { getConvexErrorMessage } from '#/lib/convex-error.ts'
import {
  buildRevolutPaymentNote,
  buildRevolutUrl,
} from '#/lib/payment-settings.ts'
import { PAY_COPY } from '#/lib/pay-copy.ts'
import type { GuestTransfers } from '#/hooks/use-guest-transfers.ts'
import { payWays } from '#/lib/pay-way.ts'
import type { PayWay } from '#/lib/pay-way.ts'
import { launchRevolut } from '#/lib/revolut-launch.ts'
import {
  getCoveredParticipantIds,
  notInRequestCents,
} from '../../shared/combined-payment'
import { formatEurInput } from '../../shared/validation/eur'
import { api } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'

export interface GuestParticipantBalance {
  participantId: Id<'participants'>
  name: string
  remainingCents: number
}

export interface UseGuestPaymentOptions {
  billId: Id<'bills'>
  shareToken: string
  sessionToken: string
  payerId: Id<'participants'>
  /** Covered seats this phone handles — always part of the payment. */
  coveredSeatIds: Id<'participants'>[]
  balances: GuestParticipantBalance[]
  labels: Record<string, string>
  restaurantName: string
  /** Someone else is paying for this guest, or the bill is final. */
  locked: boolean
  /** Seats another phone already claims and pays for. */
  heldElsewhereIds?: string[]
  /**
   * Seats another phone's transfer already pays for, until the Host settles
   * it. Undefined from a server that does not send them yet.
   */
  waitingSeatIds?: string[]
  transfers: GuestTransfers
}

/**
 * Guest pay step: who this phone pays for, the amount, and the Revolut / IBAN
 * hand-off that records a request for the Host to confirm.
 */
export function useGuestPayment({
  billId,
  shareToken,
  sessionToken,
  payerId,
  coveredSeatIds,
  balances,
  labels,
  restaurantName,
  locked,
  heldElsewhereIds = [],
  waitingSeatIds = [],
  transfers,
}: UseGuestPaymentOptions) {
  const settings = useQuery(api.paymentSettings.getForGuest, {
    billId,
    shareToken,
  })
  const pending = useQuery(api.combinedPayments.getPendingForGuest, {
    billId,
    sessionToken,
  })
  const reserve = useMutation(api.combinedPayments.reserve)
  const cancelRequest = useMutation(api.combinedPayments.cancel)
  /** Other Guests picked while the server is still saving the pick. */
  const [optimisticIds, setOptimisticIds] = useState<string[] | null>(null)
  const [working, setBusy] = useState(false)
  const [revolutBlocked, setRevolutBlocked] = useState(false)
  const [copyFailed, setCopyFailed] = useState(false)
  /** How this phone last paid here; the server knows only „transfer“. */
  const [way, setWay] = useState(() => payWays.read(billId))

  const remainingOf = (id: string) =>
    balances.find((balance) => balance.participantId === id)?.remainingCents ??
    0

  /** The Host has it; the server's own word, once this page hears it. */
  const sent = pending?.transferInitiatedAt != null ? pending : null
  /** Marked on this phone, and not known to have arrived. */
  const intent = sent ? null : transfers.intent
  const transferInitiated = sent !== null || intent?.delivered === true
  const undelivered = intent?.delivered ? null : intent
  /** On its way, and no reason yet to think it will not arrive. */
  const justSent =
    undelivered !== null && !undelivered.late && !undelivered.refused
  /** One tap at a time: the buttons stay in place and take no other. */
  const busy = working || justSent
  const cashPromised = (sent ?? intent)?.method === 'cash'
  // The server always adds this phone's Covered seats that still owe; the
  // phone only picks the other Guests.
  const otherIds: string[] =
    optimisticIds ??
    intent?.otherIds ??
    (pending ? getCoveredParticipantIds(pending) : []).filter(
      (id) => !coveredSeatIds.includes(id as Id<'participants'>),
    )
  const coveredIds: string[] = sent
    ? // What was sent stays as it went, whatever its people take next.
      getCoveredParticipantIds(sent)
    : [
        ...new Set<string>([
          ...coveredSeatIds.filter((id) => remainingOf(id) > 0),
          ...otherIds,
        ]),
      ]

  const payerRemainingCents = remainingOf(payerId)
  // Revolut opens before the server is asked, so a Share whose transfer is
  // already on its way locks paying here, not only there.
  const waitingIds =
    transferInitiated || undelivered
      ? []
      : [payerId, ...coveredIds].filter(
          (id) => waitingSeatIds.includes(id) && remainingOf(id) > 0,
        )
  const transferWaiting = waitingIds.length > 0
  /** What a tap now would pay for each seat; together, the amount. */
  const seatCents = Object.fromEntries(
    [payerId, ...coveredIds].map((id) => [id, remainingOf(id)]),
  )
  const amountCents =
    sent?.totalCents ??
    intent?.amountCents ??
    Object.values(seatCents).reduce((sum, cents) => sum + cents, 0)

  const revolutUsername = settings?.revolutUsername?.trim() ?? ''
  const iban = settings?.iban?.trim() ?? ''
  const recipientName = settings?.recipientName?.trim() ?? ''

  /** Other guests with something left to pay that this phone may also cover. */
  const extraCandidates = balances.filter(
    (balance) =>
      balance.participantId !== payerId &&
      !coveredSeatIds.includes(balance.participantId) &&
      !heldElsewhereIds.includes(balance.participantId) &&
      !waitingSeatIds.includes(balance.participantId) &&
      balance.remainingCents > 0,
  )

  const selectionLocked =
    locked ||
    busy ||
    transferInitiated ||
    transferWaiting ||
    undelivered !== null

  async function toggleExtra(id: Id<'participants'>) {
    if (selectionLocked) return
    const next = otherIds.includes(id)
      ? otherIds.filter((entry) => entry !== id)
      : [...otherIds, id]
    setOptimisticIds(next)
    setBusy(true)
    try {
      // Reserve the picked seats now so their phones show who is paying.
      await reserve({
        billId,
        sessionToken,
        otherParticipantIds: next as Id<'participants'>[],
      })
    } catch (error) {
      toast.error(getConvexErrorMessage(error))
    } finally {
      setOptimisticIds(null)
      setBusy(false)
    }
  }

  /**
   * The Guest marked a payment. It is saved on the phone first and sent from
   * there (`use-guest-transfers`), with what it marked for each seat: the bill
   * may move before it arrives.
   */
  function keepTransfer(by: PayWay | 'cash'): string {
    if (by !== 'cash') {
      payWays.write(billId, by)
      setWay(by)
    }
    return transfers.keep({
      seatId: payerId,
      otherIds,
      amountCents,
      seatCents,
      ...(by === 'cash' ? { method: by } : {}),
    })
  }

  function markSent(by: PayWay | 'cash') {
    if (canPay) transfers.send(keepTransfer(by))
  }

  const canPay =
    !locked &&
    !transferInitiated &&
    (!undelivered || justSent) &&
    !transferWaiting &&
    amountCents > 0
  // Still useful after „Копирай IBAN“ records the transfer: the bank app
  // needs the amount too, and copying it records nothing.
  const canCopyAmount = !locked && !transferWaiting && amountCents > 0

  // The IBAN follows the other ways to pay: only while this phone may pay, or
  // for the transfer it already marked (the bank app may need it again).
  const canCopyIban = canPay || transferInitiated || undelivered !== null

  const paymentNote = buildRevolutPaymentNote(
    restaurantName,
    [payerId, ...coveredIds].map((id) => labels[id] ?? ''),
  )

  const revolutUrl = revolutUsername
    ? buildRevolutUrl(revolutUsername, amountCents, paymentNote)
    : null

  function payWithRevolut() {
    if (!revolutUrl || !canPay || busy) return
    let intentId = ''
    const result = launchRevolut({
      url: revolutUrl,
      openWindow: (targetUrl) => window.open(targetUrl),
      keep: () => {
        intentId = keepTransfer('revolut')
      },
      drop: () => transfers.drop(intentId),
      send: () => transfers.send(intentId),
      copyAmount: () => {
        void copyToClipboard(formatEurInput(amountCents))
      },
    })
    if (result === 'blocked') setRevolutBlocked(true)
  }

  /** The plain link was tapped: the browser follows it, so it is on its way. */
  function followRevolutLink() {
    if (!canPay || busy) return
    markSent('revolut')
    void copyToClipboard(formatEurInput(amountCents))
  }

  /** For a chat app's browser that follows no link: paste it in a real one. */
  async function copyRevolutLink() {
    if (!revolutUrl || !canPay || busy) return
    const copying = copyToClipboard(revolutUrl)
    setBusy(true)
    if (await copying) {
      markSent('revolut')
      toast.success(PAY_COPY.revolutLinkCopied)
    } else {
      toast.error('Неуспешно копиране')
    }
    setBusy(false)
  }

  /** „Ще дам в брой“: the Host confirms once the money is in hand. */
  function promiseCash() {
    if (!canPay || busy) return
    markSent('cash')
  }

  /**
   * Copies the IBAN, then marks the transfer as sent. In that order: Safari
   * lets a page write to the clipboard only within the tap itself, and a
   * transfer whose IBAN never got copied is not
   * on its way.
   */
  async function copyIban() {
    if (!iban || !canCopyIban || busy) return
    // Only the IBAN: a bank's IBAN field does not take "amount, newline, IBAN".
    const copying = copyToClipboard(iban)
    setBusy(true)
    const copied = await copying
    setCopyFailed(!copied)
    if (copied) {
      markSent('iban')
      toast.success('IBAN е копиран')
    }
    setBusy(false)
  }

  /** The IBAN did not copy and the Guest took it by hand: they say it is sent. */
  function markTransfer() {
    if (!canPay || busy) return
    markSent('iban')
    setCopyFailed(false)
  }

  /** Revolut opened again for the payment that waits: records nothing. */
  function reopenRevolut() {
    void copyToClipboard(formatEurInput(amountCents))
  }

  /** Copies just the amount for the bank's amount field; records nothing. */
  async function copyAmount() {
    if (!canCopyAmount) return
    const copied = await copyToClipboard(formatEurInput(amountCents))
    if (copied) {
      toast.success(`Сумата ${formatEur(amountCents)} е копирана`)
    } else {
      toast.error('Неуспешно копиране')
    }
  }

  /** Recipient and reason for the bank form; copying them records nothing. */
  async function copyForBank(text: string, done: string) {
    if (await copyToClipboard(text)) toast.success(done)
    else toast.error('Неуспешно копиране')
  }

  async function cancelPending() {
    if (intent) {
      transfers.withdraw(intent.intentId)
      return
    }
    if (!pending) return
    try {
      await cancelRequest({ billId, sessionToken, requestId: pending._id })
    } catch (error) {
      toast.error(getConvexErrorMessage(error))
    }
  }

  return {
    settingsLoaded: settings !== undefined,
    hasRevolut: Boolean(revolutUsername),
    hasIban: Boolean(iban),
    iban,
    recipientName,
    paymentNote,
    pending,
    pendingLoaded: pending !== undefined,
    transferInitiated,
    /**
     * The Host does not know of the payment yet: it is slow to arrive, or the
     * server refused it (`refused` says why). Null while it is just being sent.
     */
    undelivered:
      undelivered && !justSent
        ? { refused: undelivered.refused, retry: transfers.retry }
        : null,
    /** Null when this phone does not remember (or paid in cash). */
    way: cashPromised ? null : way,
    /** For this phone's seats, and not in the payment that waits. */
    notInTransferCents: notInRequestCents(
      sent,
      [payerId, ...coveredSeatIds],
      remainingOf,
    ),
    reopenRevolut,
    /** What waits for the Host is cash this phone promised. */
    cashPromised,
    waitingIds,
    coveredIds,
    extraCandidates,
    selectionLocked,
    amountCents,
    payerRemainingCents,
    remainingOf,
    canPay,
    busy,
    toggleExtra,
    payWithRevolut,
    /** The browser opened no window for Revolut: offer the link itself. */
    revolutBlocked,
    revolutUrl,
    followRevolutLink,
    copyRevolutLink,
    promiseCash,
    copyIban,
    /** The last „Копирай IBAN“ copied nothing, so nothing was marked. */
    copyFailed,
    markTransfer,
    copyAmount,
    copyForBank,
    canCopyAmount,
    canCopyIban,
    cancelPending,
  }
}
