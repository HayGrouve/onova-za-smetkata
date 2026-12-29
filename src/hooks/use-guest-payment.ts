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
import { launchRevolut } from '#/lib/revolut-launch.ts'
import { getCoveredParticipantIds } from '../../shared/combined-payment'
import { formatEurInput } from '../../shared/validation/eur'
import { COMBINED_PAYMENT_MESSAGES } from '../../shared/combined-payment-messages'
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
  const sendTransfer = useMutation(api.combinedPayments.recordTransfer)
  const cancelRequest = useMutation(api.combinedPayments.cancel)
  /** Other Guests picked while the server is still saving the pick. */
  const [optimisticIds, setOptimisticIds] = useState<string[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [revolutBlocked, setRevolutBlocked] = useState(false)
  const [copyFailed, setCopyFailed] = useState(false)

  const remainingOf = (id: string) =>
    balances.find((balance) => balance.participantId === id)?.remainingCents ??
    0

  const transferInitiated = pending?.transferInitiatedAt != null
  const cashPromised = transferInitiated && pending.method === 'cash'
  // The server always adds this phone's Covered seats that still owe; the
  // phone only picks the other Guests.
  const otherIds: string[] =
    optimisticIds ??
    (pending ? getCoveredParticipantIds(pending) : []).filter(
      (id) => !coveredSeatIds.includes(id as Id<'participants'>),
    )
  const coveredIds: string[] = [
    ...new Set<string>([
      ...coveredSeatIds.filter((id) => remainingOf(id) > 0),
      ...otherIds,
    ]),
  ]

  const payerRemainingCents = remainingOf(payerId)
  // Revolut opens before the server is asked, so a Share whose transfer is
  // already on its way locks paying here, not only there.
  const waitingIds = transferInitiated
    ? []
    : [payerId, ...coveredIds].filter(
        (id) => waitingSeatIds.includes(id) && remainingOf(id) > 0,
      )
  const transferWaiting = waitingIds.length > 0
  const amountCents =
    pending && transferInitiated
      ? pending.totalCents
      : payerRemainingCents +
        coveredIds.reduce((sum, id) => sum + remainingOf(id), 0)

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

  const selectionLocked = locked || busy || transferInitiated || transferWaiting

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

  /** The server prices the request afresh and marks it Sent in one step. */
  async function recordTransfer(method?: 'cash'): Promise<boolean> {
    if (transferInitiated) return true
    try {
      await sendTransfer({
        billId,
        sessionToken,
        otherParticipantIds: otherIds as Id<'participants'>[],
        ...(method ? { method } : {}),
      })
      return true
    } catch (error) {
      toast.error(getConvexErrorMessage(error))
      return false
    }
  }

  const canPay =
    !locked && !transferInitiated && !transferWaiting && amountCents > 0
  // Still useful after „Копирай IBAN“ records the transfer: the bank app
  // needs the amount too, and copying it records nothing.
  const canCopyAmount = !locked && !transferWaiting && amountCents > 0

  // The IBAN follows the other ways to pay: only while this phone may pay, or
  // for the transfer it already marked (the bank app may need it again).
  const canCopyIban = canPay || transferInitiated

  const paymentNote = buildRevolutPaymentNote(
    restaurantName,
    [payerId, ...coveredIds].map((id) => labels[id] ?? ''),
  )

  const revolutUrl = revolutUsername
    ? buildRevolutUrl(revolutUsername, amountCents, paymentNote)
    : null

  function payWithRevolut() {
    if (!revolutUrl || !canPay) return
    setBusy(true)
    void launchRevolut({
      url: revolutUrl,
      openWindow: (targetUrl) => window.open(targetUrl),
      copyAmount: () => {
        void copyToClipboard(formatEurInput(amountCents))
      },
      recordTransfer: () => recordTransfer(),
    })
      .then((result) => {
        if (result === 'blocked') {
          setRevolutBlocked(true)
        } else if (result === 'opened') {
          toast.success('Отворен Revolut')
        }
      })
      .finally(() => setBusy(false))
  }

  /** The plain link was tapped: the browser follows it, so it is on its way. */
  async function followRevolutLink() {
    if (!canPay || busy) return
    setBusy(true)
    void copyToClipboard(formatEurInput(amountCents))
    await recordTransfer()
    setBusy(false)
  }

  /** For a chat app's browser that follows no link: paste it in a real one. */
  async function copyRevolutLink() {
    if (!revolutUrl || !canPay || busy) return
    const copying = copyToClipboard(revolutUrl)
    setBusy(true)
    if (!(await copying)) toast.error('Неуспешно копиране')
    else if (await recordTransfer()) toast.success(PAY_COPY.revolutLinkCopied)
    setBusy(false)
  }

  /** „Ще дам в брой“: the Host confirms once the money is in hand. */
  async function promiseCash() {
    if (!canPay || busy) return
    setBusy(true)
    await recordTransfer('cash')
    setBusy(false)
  }

  /**
   * Copies the IBAN, then marks the transfer as sent. In that order: Safari
   * lets a page write to the clipboard only within the tap itself, not after
   * waiting for the server, and a transfer whose IBAN never got copied is not
   * on its way.
   */
  async function copyIban() {
    if (!iban || !canCopyIban || busy) return
    // Only the IBAN: a bank's IBAN field does not take "amount, newline, IBAN".
    const copying = copyToClipboard(iban)
    setBusy(true)
    const copied = await copying
    setCopyFailed(!copied)
    if (copied && (await recordTransfer())) toast.success('IBAN е копиран')
    setBusy(false)
  }

  /** The IBAN did not copy and the Guest took it by hand: they say it is sent. */
  async function markTransfer() {
    if (!canPay || busy) return
    setBusy(true)
    if (await recordTransfer()) setCopyFailed(false)
    setBusy(false)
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
    pendingStatusLabel: COMBINED_PAYMENT_MESSAGES.statusPending,
  }
}
