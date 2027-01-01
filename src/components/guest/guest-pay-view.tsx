import { useCanGoBack, useNavigate, useRouter } from '@tanstack/react-router'
import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import {
  BanknoteIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  CopyIcon,
  SendIcon,
} from 'lucide-react'
import { CombinedCoverNotice } from '#/components/bills/combined-cover-notice.tsx'
import {
  LostPaymentNotices,
  OverpaidNote,
  ReturnedNote,
  TransferRejectedNotice,
  TransferWaitingNote,
  useRejectedTransfer,
} from '#/components/guest/guest-money-notes.tsx'
import {
  moneyBackForPhone,
  paysForOthersStill,
  settledBigNumber,
} from '#/lib/guest-money-back.ts'
import { BillHeaderSlot } from '#/components/layout/bill-header-title.tsx'
import { LeaderRow, Perforation } from '#/components/receipt/paper.tsx'
import {
  ReceiptLoading,
  ReceiptMessage,
} from '#/components/receipt/receipt-states.tsx'
import { SeatsProvider } from '#/components/receipt/seats.tsx'
import { ShareLines } from '#/components/receipt/share-lines.tsx'
import { Stamp } from '#/components/receipt/stamp.tsx'
import { Button } from '#/components/ui/button.tsx'
import { useGuestPayment } from '#/hooks/use-guest-payment.ts'
import type { GuestTransfers } from '#/hooks/use-guest-transfers.ts'
import type { SessionCheck } from '#/hooks/use-guest-session-heartbeat.ts'
import { useNumberBefore } from '#/hooks/use-seen-sum.ts'
import { formatEur } from '#/lib/format-currency.ts'
import { PAY_COPY } from '#/lib/pay-copy.ts'
import { joinLabels } from '#/lib/participant-labels.ts'
import { cn } from '#/lib/utils.ts'
import { useGuestLiveReceipt } from '#/hooks/use-guest-live-receipt.ts'
import type { FunctionReturnType } from 'convex/server'
import type { api } from '../../../convex/_generated/api'
import type { Id } from '../../../convex/_generated/dataModel'
import { besideFriendPays } from '../../../shared/combined-payment.ts'
import type { FriendPays } from '../../../shared/combined-payment.ts'
import { formatIbanGroups } from '../../../shared/payment-settings-schema.ts'

type GuestBillData = NonNullable<
  FunctionReturnType<typeof api.bills.getForGuest>
>

type ActiveSeats = FunctionReturnType<
  typeof api.guestSessions.listActiveForBill
>

export interface GuestPayViewProps {
  billId: Id<'bills'>
  shareToken: string
  sessionToken: string
  data: GuestBillData
  payerId: Id<'participants'>
  mySeatIds: Id<'participants'>[]
  activeSeats: ActiveSeats | undefined
  labels: Record<string, string>
  readOnly: boolean
  /** The server confirmed lately that this phone still holds its seat. */
  sessionCheck: SessionCheck
  pendingCover: FriendPays | null
  heldElsewhereIds: string[]
  transfers: GuestTransfers
}

/**
 * The Guest's payment: the sum, then one way to pay in red and the others
 * under it. Opening Revolut, copying the IBAN or „Ще дам в брой“ records the
 * payment; the Host confirms it and the slip gets its „Платено“ stamp.
 */
export function GuestPayView({
  billId,
  shareToken,
  sessionToken,
  data,
  payerId,
  mySeatIds,
  activeSeats,
  labels,
  readOnly,
  sessionCheck,
  pendingCover,
  heldElsewhereIds,
  transfers,
}: GuestPayViewProps) {
  const navigate = useNavigate()
  const router = useRouter()
  const canGoBack = useCanGoBack()
  const payment = useGuestPayment({
    billId,
    shareToken,
    sessionToken,
    payerId,
    coveredSeatIds: mySeatIds.filter((id) => id !== payerId),
    balances: data.participantBalances,
    labels,
    restaurantName: data.bill.restaurantName,
    locked: readOnly || pendingCover !== null,
    heldElsewhereIds,
    waitingSeatIds: data.waitingTransferSeatIds,
    transfers,
  })
  const rejected = useRejectedTransfer({
    billId,
    sessionToken,
    closed: readOnly,
  })

  const receipt = useGuestLiveReceipt(data, activeSeats)
  const { freeUnits } = receipt
  const owed = mySeatIds.reduce(
    (sum, id) => sum + (receipt.seat(id)?.owedCents ?? 0),
    0,
  )
  const remaining = mySeatIds.reduce(
    (sum, id) => sum + payment.remainingOf(id),
    0,
  )
  const numberBefore = useNumberBefore({
    billId,
    assignments: data.assignments,
    seatIds: mySeatIds,
    owedCents: owed,
    others: Object.fromEntries(
      payment.coveredIds
        .filter((id) => !mySeatIds.some((mine) => mine === id))
        .map((id) => [id, receipt.seat(id)?.owedCents ?? 0]),
    ),
    numberCents: payment.amountCents,
  })
  const friend =
    pendingCover &&
    besideFriendPays(
      pendingCover,
      payerId,
      mySeatIds,
      data.waitingTransferSeatIds,
      payment.remainingOf,
    )
  // The server shows this phone only the overpay that goes back to it.
  const { overpaidCents, returnedCents, overpaid } = moneyBackForPhone(
    receipt.seats,
    payerId,
  )
  const moneyMoved = overpaidCents > 0 || returnedCents > 0
  const nothingClaimed = owed === 0 && !moneyMoved && payment.amountCents <= 0
  const settled =
    remaining === 0 &&
    (owed > 0 || moneyMoved) &&
    !paysForOthersStill(receipt.seats, mySeatIds, transfers.intent)
  const pending = payment.transferInitiated
  /** One the Host may not know of, has to confirm or did not see: not settled. */
  const unheard =
    transfers.lost.length > 0 ||
    transfers.intent !== null ||
    pending ||
    rejected !== null
  const cash = payment.cashPromised
  const undelivered = readOnly || settled ? null : payment.undelivered
  const stamped = settled || pending
  const waiting = payment.waitingIds.length > 0
  /** The Guest may pay from here now. */
  const choosing =
    !readOnly &&
    !settled &&
    !pending &&
    !undelivered &&
    !pendingCover &&
    !waiting &&
    !nothingClaimed
  // A notice above says the money may have gone already: still possible to
  // pay, but nothing red pushes for it.
  const quiet = transfers.lost.length > 0 || rejected !== null

  const nameOf = (id: string) =>
    id === payerId ? 'теб' : (labels[id] ?? 'Участник')
  /** Everyone the sum is for. */
  const paidForIds: string[] = [payerId, ...payment.coveredIds]
  const hostName = data.hostParticipantId
    ? (labels[data.hostParticipantId] ?? 'Домакинът')
    : 'Домакинът'
  const settledNumber = settled
    ? settledBigNumber({
        sentByMeCents: data.sentByMeCents,
        returnedCents,
        seats: mySeatIds.map((id) => ({
          name: nameOf(id),
          owedCents: receipt.seat(id)?.owedCents ?? 0,
        })),
      })
    : null
  const cents = settledNumber
    ? settledNumber.cents
    : readOnly
      ? owed
      : payment.amountCents
  const amount = formatEur(cents)
  const numberLabel =
    pending || undelivered
      ? cash
        ? PAY_COPY.cashLabel(hostName)
        : PAY_COPY.transferLabel(hostName)
      : readOnly || pendingCover
        ? 'Твоят дял'
        : waiting
          ? 'Още не е потвърдено'
          : PAY_COPY.toPay(hostName)
  const label = settledNumber
    ? settledNumber.label
    : paidForIds.length > 1
      ? `${numberLabel}, за ${joinLabels(paidForIds.map(nameOf))}`
      : numberLabel

  // Paying, cancelling and „Платено“ take away the button under the focus:
  // it goes to the sum, which is what the page is about.
  const sum = useRef<HTMLDivElement>(null)
  const stage = settled
    ? 'settled'
    : pending
      ? 'pending'
      : undelivered
        ? 'undelivered'
        : 'choosing'
  const stageBefore = useRef(stage)
  useEffect(() => {
    if (stageBefore.current === stage) return
    stageBefore.current = stage
    if (document.activeElement === document.body) {
      sum.current?.focus({ preventScroll: true })
    }
  }, [stage])

  function backToReceipt() {
    // Step back to the receipt rather than stacking another claim entry, so
    // the phone's Back button then leaves the bill.
    if (canGoBack && router.state.location.state.fromReceipt) {
      router.history.back()
      return
    }
    void navigate({
      to: '/bills/$billId/claim',
      params: { billId },
      search: { t: shareToken },
      replace: true,
    })
  }

  // No amount to pay before the seat is known to be still this phone's, nor
  // before it is known whether a transfer is already on its way. A sent one
  // stays in view (the bank app may need its details again), and so do one the
  // Host has not heard of and a paid Slip: none of them asks for money.
  if (!readOnly && !pending && !undelivered && !settled) {
    if (sessionCheck === 'unconfirmed') {
      return <PayWaitsForConnection onBack={backToReceipt} />
    }
    if (
      sessionCheck === 'checking' ||
      !payment.pendingLoaded ||
      !payment.settingsLoaded
    ) {
      return <ReceiptLoading />
    }
  }

  return (
    <SeatsProvider
      participants={data.participants}
      hostParticipantId={data.hostParticipantId}
    >
      <BackInHeader onBack={backToReceipt} />
      <div className="mx-auto w-full max-w-[460px] px-3 pt-3 pb-16 sm:pt-8">
        <div className="mb-3 space-y-2 empty:hidden">
          <LostPaymentNotices
            payments={transfers}
            closed={readOnly}
            hostName={hostName}
          />
          {rejected ? (
            <TransferRejectedNotice rejected={rejected} hostName={hostName} />
          ) : null}
          {pendingCover && friend ? (
            <CombinedCoverNotice
              payerName={pendingCover.payerName}
              coveredAmountCents={friend.paysCents}
              note={
                friend.leftCents > 0
                  ? PAY_COPY.notInFriends(formatEur(friend.leftCents), hostName)
                  : undefined
              }
            />
          ) : null}
        </div>

        <motion.div
          initial={{ y: 24, opacity: 0 }}
          animate={{ y: 0, opacity: 1 }}
          transition={{ type: 'spring', stiffness: 220, damping: 26 }}
          className="paper-shadow"
        >
          <div className="paper stub thermal relative px-5 pt-5 pb-5">
            {nothingClaimed ? (
              readOnly ? (
                <p className="text-[13px]">Сметката е приключена.</p>
              ) : (
                <div className="space-y-4">
                  <p className="text-[14px]">{PAY_COPY.nothingTaken}</p>
                  <Button
                    type="button"
                    size="lg"
                    className="w-full text-[15px]"
                    onClick={backToReceipt}
                  >
                    {PAY_COPY.takeYours}
                  </Button>
                </div>
              )
            ) : (
              <>
                <div
                  ref={sum}
                  tabIndex={-1}
                  role="group"
                  aria-label={`${label}: ${amount}`}
                  className="outline-none"
                >
                  <p
                    className="text-[12px] leading-snug break-words text-ink-muted"
                    data-testid="pay-total-label"
                  >
                    {label}
                  </p>
                  <div className="mt-1 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                    <p
                      className={cn(
                        'font-display leading-none font-extrabold tracking-[-0.03em] sm:text-[56px]',
                        numberSize(amount),
                      )}
                      data-testid="pay-total"
                    >
                      {amount}
                    </p>
                    {(choosing || undelivered) &&
                    !cash &&
                    payment.canCopyAmount ? (
                      <Button
                        type="button"
                        variant="outline"
                        className="gap-1.5 px-3 text-[12px]"
                        aria-label="Копирай сумата"
                        onClick={() => void payment.copyAmount()}
                      >
                        <CopyIcon
                          className="size-3.5"
                          strokeWidth={1.75}
                          aria-hidden
                        />
                        Копирай
                      </Button>
                    ) : null}
                    {stamped ? (
                      <div
                        className="pointer-events-none shrink-0 px-1 py-1"
                        data-testid="pay-stamp"
                      >
                        {settled ? (
                          <Stamp
                            key="paid"
                            className="text-[15px] min-[390px]:text-[18px]"
                          >
                            Платено
                          </Stamp>
                        ) : (
                          <Stamp key="wait" kind="wait" className="text-[16px]">
                            Чака
                          </Stamp>
                        )}
                      </div>
                    ) : null}
                  </div>
                </div>

                {/* Before everything else: under bank details it would end up
                    below the screen. */}
                {undelivered ? (
                  <Undelivered
                    payment={payment}
                    hostName={hostName}
                    refused={undelivered.refused}
                    onRetry={undelivered.retry}
                  />
                ) : null}
                {pending && !settled ? (
                  <Waiting payment={payment} hostName={hostName} />
                ) : null}
                {choosing && numberBefore !== null ? (
                  <p
                    role="status"
                    className="mt-3 border-l-[3px] border-stamp bg-paper-2 px-3 py-2 text-[12px] leading-snug"
                    data-testid="pay-sum-changed"
                  >
                    {PAY_COPY.sumChanged(formatEur(numberBefore), amount)}
                  </p>
                ) : null}

                <Fold title="Какво плащаш">
                  {(settled || readOnly ? mySeatIds : paidForIds).map(
                    (seatId, _, all) => {
                      const seat = receipt.seat(seatId)
                      const paid = seat
                        ? seat.owedCents - seat.remainingCents
                        : 0
                      return (
                        <div key={seatId} className="pb-3">
                          {all.length > 1 ? (
                            <p className="pt-1 pb-0.5 text-[12px] font-semibold">
                              {labels[seatId] ?? 'Участник'}
                            </p>
                          ) : null}
                          <ShareLines
                            breakdownInput={receipt.breakdownInput}
                            participantId={seatId}
                            labels={labels}
                          />
                          {choosing && paid > 0 ? (
                            <LeaderRow
                              className="text-[12px]"
                              label="Вече платени"
                              value={`−${formatEur(paid)}`}
                            />
                          ) : null}
                        </div>
                      )
                    },
                  )}
                </Fold>

                {choosing && freeUnits > 0 ? (
                  <p
                    className="pb-2 text-[12px] leading-snug"
                    data-testid="pay-free-units-warning"
                  >
                    {PAY_COPY.freeUnits(freeUnits)}
                  </p>
                ) : null}

                {settled ? (
                  <div className="space-y-3 text-[12px]">
                    <p className="leading-relaxed">
                      {hostName} потвърди плащането.
                      {moneyMoved || unheard
                        ? null
                        : ' Сметката ти е чиста, можеш да затвориш страницата.'}
                    </p>
                    {overpaidCents > 0 ? (
                      <OverpaidNote items={overpaid} hostName={hostName} />
                    ) : null}
                    {returnedCents > 0 ? (
                      <ReturnedNote
                        cents={returnedCents}
                        sentCents={data.sentByMeCents}
                        settled={overpaidCents === 0 && !unheard}
                        hostName={hostName}
                      />
                    ) : null}
                  </div>
                ) : readOnly ? (
                  <p className="text-[12px] leading-relaxed">
                    Сметката е приключена. Ако дължиш нещо, {hostName} ще ти
                    пише.
                  </p>
                ) : pending || undelivered ? null : pendingCover ? (
                  <p className="text-[12px] leading-relaxed">
                    {PAY_COPY.ifTheyStop(pendingCover.payerName)}
                  </p>
                ) : waiting ? (
                  <TransferWaitingNote
                    own={payment.waitingIds.includes(payerId)}
                    names={payment.waitingIds.map(
                      (id) => labels[id] ?? 'Участник',
                    )}
                    hostName={hostName}
                  />
                ) : (
                  <WaysToPay
                    payment={payment}
                    amount={amount}
                    hostName={hostName}
                    quiet={quiet}
                  />
                )}

                {choosing && payment.extraCandidates.length > 0 ? (
                  <PayForOthers payment={payment} labels={labels} />
                ) : null}
              </>
            )}
          </div>
        </motion.div>
      </div>
    </SeatsProvider>
  )
}

/** As big as leaves „Копирай“ on the same row of a phone. */
function numberSize(amount: string): string {
  // „3,00 €“, „12,34 €“ and „123,45 €“.
  if (amount.length <= 6) return 'text-[40px] min-[390px]:text-[48px]'
  if (amount.length === 7) return 'text-[36px] min-[390px]:text-[44px]'
  return 'text-[30px] min-[390px]:text-[38px]'
}

/** In the header, so it is there however far down the page is. */
function BackInHeader({ onBack }: { onBack: () => void }) {
  return (
    <BillHeaderSlot>
      <button
        type="button"
        onClick={onBack}
        className="-ml-1 flex min-h-11 items-center gap-1 pr-2 text-[13px] font-semibold"
      >
        <ChevronLeftIcon
          className="size-5 shrink-0"
          strokeWidth={1.75}
          aria-hidden
        />
        {PAY_COPY.back}
      </button>
    </BillHeaderSlot>
  )
}

/** A closed part of the slip that opens in place. */
function Fold({
  title,
  hint,
  children,
}: {
  title: string
  hint?: string
  children: ReactNode
}) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen((now) => !now)}
        aria-expanded={open}
        className="mt-1 flex min-h-11 w-full items-center gap-1 text-left text-[12px]"
      >
        <span className="font-semibold">{title}</span>
        {hint ? (
          <span className="min-w-0 truncate text-ink-muted"> · {hint}</span>
        ) : null}
        <ChevronDownIcon
          className={cn(
            'size-4 shrink-0 transition-transform',
            open && 'rotate-180',
          )}
          strokeWidth={1.75}
          aria-hidden
        />
      </button>
      <AnimatePresence initial={false}>
        {open ? (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            className="overflow-hidden"
          >
            {children}
          </motion.div>
        ) : null}
      </AnimatePresence>
    </>
  )
}

/**
 * The first way the Host gave is the red one and says the sum: Revolut, then
 * the IBAN, then cash. It stays on the screen whatever else the page holds.
 */
function WaysToPay({
  payment,
  amount,
  hostName,
  quiet,
}: {
  payment: ReturnType<typeof useGuestPayment>
  amount: string
  hostName: string
  /** The money may have gone already: nothing red. */
  quiet: boolean
}) {
  const { hasRevolut, hasIban } = payment
  const disabled = !payment.canPay || payment.busy
  const first = {
    type: 'button',
    size: 'lg',
    variant: quiet ? 'outline' : 'default',
    // The sum and the way fit on the narrowest phone.
    className:
      'min-h-14 w-full px-3 text-[14px] min-[390px]:text-[15px] max-[389px]:[&_svg]:hidden',
    disabled,
  } as const
  return (
    <>
      <div className="sticky bottom-0 z-10 -mx-5 bg-linear-to-b from-transparent to-paper to-[6px] px-5 pt-1 pb-3">
        {payment.revolutBlocked && payment.revolutUrl ? (
          <RevolutLink
            payment={payment}
            url={payment.revolutUrl}
            quiet={quiet}
          />
        ) : hasRevolut ? (
          <Button {...first} onClick={payment.payWithRevolut}>
            <SendIcon className="size-4" strokeWidth={1.75} aria-hidden />
            {PAY_COPY.payRevolut(amount)}
          </Button>
        ) : hasIban ? (
          <Button {...first} onClick={() => void payment.copyIban()}>
            <CopyIcon className="size-4" strokeWidth={1.75} aria-hidden />
            {PAY_COPY.copyIbanFor(amount)}
          </Button>
        ) : (
          <>
            <p className="pb-3 text-[12px] leading-relaxed">
              {PAY_COPY.noDetails(hostName)}
            </p>
            <Button {...first} onClick={payment.promiseCash}>
              <BanknoteIcon className="size-4" strokeWidth={1.75} aria-hidden />
              {PAY_COPY.cashFor(amount)}
            </Button>
          </>
        )}
      </div>
      {payment.copyFailed ? <BankDetails payment={payment} /> : null}
      {hasRevolut || hasIban ? (
        <div className="flex gap-2">
          {hasRevolut && hasIban && !payment.copyFailed ? (
            <Button
              type="button"
              variant="outline"
              className="flex-1 px-2"
              disabled={disabled}
              onClick={() => void payment.copyIban()}
            >
              {PAY_COPY.copyIban}
            </Button>
          ) : null}
          <Button
            type="button"
            variant="outline"
            className="flex-1 px-2"
            disabled={disabled}
            onClick={payment.promiseCash}
          >
            {PAY_COPY.cash}
          </Button>
        </div>
      ) : null}
    </>
  )
}

/** The Host has word of it: what comes next, and what if it did not go. */
function Waiting({
  payment,
  hostName,
}: {
  payment: ReturnType<typeof useGuestPayment>
  hostName: string
}) {
  const { way, notInTransferCents } = payment
  const cash = payment.cashPromised
  const cancel = (
    <Button
      type="button"
      variant="outline"
      className="w-full text-[13px]"
      onClick={() => void payment.cancelPending()}
    >
      {cash ? PAY_COPY.cancelCash : PAY_COPY.cancelTransfer}
    </Button>
  )
  return (
    <div className="mt-3 space-y-3 text-[13px]">
      <p role="status" className="leading-relaxed">
        <b>{(cash ? PAY_COPY.cashWaiting : PAY_COPY.waiting)(hostName)}</b>{' '}
        {cash ? PAY_COPY.cashNext(hostName) : PAY_COPY.next}
      </p>
      {notInTransferCents > 0 ? (
        <p
          className="border-l-[3px] border-stamp bg-paper-2 px-3 py-2 text-[12px] leading-snug"
          data-testid="pay-not-in-transfer"
        >
          {PAY_COPY.notInIt(formatEur(notInTransferCents), cash)}
        </p>
      ) : null}
      {!cash && way !== 'revolut' && payment.hasIban ? (
        <BankDetails payment={payment} />
      ) : null}
      {cash ? (
        cancel
      ) : (
        <div className="space-y-2">
          <p className="text-ink-muted">{PAY_COPY.didNotGo}</p>
          {way !== 'iban' && payment.revolutUrl ? (
            <Button asChild variant="outline" className="w-full text-[13px]">
              <a
                href={payment.revolutUrl}
                target="_blank"
                rel="noreferrer"
                onClick={payment.reopenRevolut}
              >
                <SendIcon className="size-4" strokeWidth={1.75} aria-hidden />
                {PAY_COPY.reopenRevolut}
              </a>
            </Button>
          ) : null}
          {cancel}
        </div>
      )}
    </div>
  )
}

/** „Плати и за още хора“: closed, it says how many owe or who is picked. */
function PayForOthers({
  payment,
  labels,
}: {
  payment: ReturnType<typeof useGuestPayment>
  labels: Record<string, string>
}) {
  const { extraCandidates } = payment
  const nameOf = (one: (typeof extraCandidates)[number]) =>
    labels[one.participantId] ?? one.name
  const picked = extraCandidates.filter((one) =>
    payment.coveredIds.includes(one.participantId),
  )
  return (
    <>
      <Perforation className="-mx-5 mt-4" />
      <Fold
        title={PAY_COPY.payOthers}
        hint={
          picked.length > 0
            ? PAY_COPY.payingFor(joinLabels(picked.map(nameOf)))
            : PAY_COPY.owing(extraCandidates.length)
        }
      >
        {extraCandidates.map((one) => (
          <PayForRow
            key={one.participantId}
            label={nameOf(one)}
            amountCents={one.remainingCents}
            selected={picked.includes(one)}
            locked={payment.selectionLocked}
            onToggle={() => void payment.toggleExtra(one.participantId)}
          />
        ))}
      </Fold>
    </>
  )
}

/**
 * The browser blocked the Revolut window. A link the Guest taps themselves is
 * not a pop-up, so it goes through where `window.open` did not.
 */
function RevolutLink({
  payment,
  url,
  quiet,
}: {
  payment: ReturnType<typeof useGuestPayment>
  url: string
  quiet: boolean
}) {
  const disabled = !payment.canPay || payment.busy
  return (
    <div role="alert" className="space-y-2">
      <p className="text-[12px] leading-relaxed">{PAY_COPY.revolutBlocked}</p>
      <Button
        asChild
        size="lg"
        variant={quiet ? 'outline' : 'default'}
        className="min-h-14 w-full text-[15px] aria-disabled:pointer-events-none aria-disabled:opacity-45"
      >
        <a
          href={url}
          aria-disabled={disabled}
          target="_blank"
          rel="noreferrer"
          onClick={(event) => {
            if (disabled) event.preventDefault()
            else payment.followRevolutLink()
          }}
        >
          <SendIcon className="size-4" strokeWidth={1.75} aria-hidden />
          {PAY_COPY.revolutOpen}
        </a>
      </Button>
      <Button
        type="button"
        variant="outline"
        className="w-full"
        disabled={disabled}
        onClick={() => void payment.copyRevolutLink()}
      >
        <CopyIcon className="size-4" strokeWidth={1.75} aria-hidden />
        {PAY_COPY.revolutCopyLink}
      </Button>
    </div>
  )
}

/**
 * The payment is marked on this phone, but the Host's shows nothing yet: say
 * so plainly, since the Guest may already have paid.
 */
function Undelivered({
  payment,
  hostName,
  refused,
  onRetry,
}: {
  payment: ReturnType<typeof useGuestPayment>
  hostName: string
  /** The server's reason; without one it is only the connection. */
  refused: string | undefined
  onRetry: () => void
}) {
  const cash = payment.cashPromised
  return (
    <div
      className="mt-3 space-y-2.5 text-[12px]"
      data-testid="payment-undelivered"
    >
      <p
        role="status"
        className="border-l-[3px] border-stamp bg-paper-2 p-3 leading-relaxed"
      >
        {refused
          ? PAY_COPY.refused(hostName, refused, cash)
          : PAY_COPY.undelivered(hostName, cash)}
      </p>
      <Button
        type="button"
        // Never red: it sends the news again, not the money.
        variant="outline"
        className="w-full"
        onClick={onRetry}
      >
        {PAY_COPY.retryNow}
      </Button>
      <Button
        type="button"
        variant="outline"
        className="w-full text-[12px]"
        onClick={() => void payment.cancelPending()}
      >
        {cash ? PAY_COPY.cancelCash : PAY_COPY.cancelTransfer}
      </Button>
      {/* They may be filling in the bank's form right now. */}
      {!cash && payment.way !== 'revolut' && payment.hasIban ? (
        <BankDetails payment={payment} />
      ) : null}
    </div>
  )
}

/** IBAN, recipient, sum and reason, each copied on its own for the bank's form. */
function BankDetails({
  payment,
}: {
  payment: ReturnType<typeof useGuestPayment>
}) {
  const { recipientName, paymentNote } = payment
  return (
    <div className="mt-1 space-y-1" data-testid="bank-details">
      <div className="flex items-center gap-2">
        {/* Groups of four, wrapping between groups; the copy stays raw. */}
        <span className="min-w-0 flex-1 text-[13px] font-semibold break-words">
          {formatIbanGroups(payment.iban)}
        </span>
        <Button
          type="button"
          variant="outline"
          className="shrink-0"
          disabled={!payment.canCopyIban || payment.busy}
          onClick={() => void payment.copyIban()}
        >
          <CopyIcon className="size-4" strokeWidth={1.75} aria-hidden />
          {PAY_COPY.copyIban}
        </Button>
      </div>
      {payment.copyFailed ? (
        <div role="alert" className="space-y-2 py-1 text-[12px]">
          <p className="leading-relaxed">
            {payment.canPay ? PAY_COPY.copyFailed : PAY_COPY.copyFailedSent}
          </p>
          {payment.canPay ? (
            <Button
              type="button"
              variant="outline"
              className="w-full"
              disabled={payment.busy}
              onClick={payment.markTransfer}
            >
              {PAY_COPY.markTransfer}
            </Button>
          ) : null}
        </div>
      ) : null}
      {recipientName ? (
        <BankField
          label={PAY_COPY.recipient}
          value={recipientName}
          onCopy={() =>
            void payment.copyForBank(recipientName, PAY_COPY.recipientCopied)
          }
        />
      ) : null}
      {payment.canCopyAmount ? (
        <BankField
          label={PAY_COPY.amount}
          value={formatEur(payment.amountCents)}
          onCopy={() => void payment.copyAmount()}
        />
      ) : null}
      {paymentNote ? (
        <BankField
          label={PAY_COPY.reason}
          value={paymentNote}
          onCopy={() =>
            void payment.copyForBank(paymentNote, PAY_COPY.reasonCopied)
          }
        />
      ) : null}
    </div>
  )
}

function BankField({
  label,
  value,
  onCopy,
}: {
  label: string
  value: string
  onCopy: () => void
}) {
  return (
    <div className="flex items-center gap-2 text-[12px]">
      <span className="min-w-0 flex-1 leading-snug break-words">
        <span className="block text-[11px] text-ink-muted">{label}</span>
        {value}
      </span>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="shrink-0"
        aria-label={PAY_COPY.copyField(label)}
        onClick={onCopy}
      >
        <CopyIcon className="size-4" strokeWidth={1.75} aria-hidden />
      </Button>
    </div>
  )
}

function PayForRow({
  label,
  amountCents,
  selected,
  locked,
  onToggle,
}: {
  label: string
  amountCents: number
  selected: boolean
  locked: boolean
  onToggle: () => void
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      disabled={locked}
      onClick={onToggle}
      className={cn(
        'flex min-h-11 w-full items-center gap-2 text-left text-[12px]',
        locked && 'cursor-default',
      )}
    >
      <span
        aria-hidden
        className={cn(
          'grid size-5 shrink-0 place-items-center rounded-[3px] border-2 border-ink',
          selected && 'bg-ink text-paper',
        )}
      >
        {selected ? <CheckIcon className="size-3.5" strokeWidth={3} /> : null}
      </span>
      <span className="min-w-0 truncate font-medium">{label}</span>
      <span className="leader" aria-hidden />
      <span className="money shrink-0">{formatEur(amountCents)}</span>
    </button>
  )
}

/**
 * The phone lost the bill for longer than its seat is held: nothing to pay
 * until the server confirms the seat again, which it asks for by itself.
 */
function PayWaitsForConnection({ onBack }: { onBack: () => void }) {
  return (
    <>
      <BackInHeader onBack={onBack} />
      <ReceiptMessage
        title={PAY_COPY.waitsForConnection}
        action={
          <Button
            type="button"
            variant="outline"
            onClick={() => window.location.reload()}
          >
            Презареди
          </Button>
        }
      >
        <p role="status">{PAY_COPY.waitsForConnectionWhy}</p>
      </ReceiptMessage>
    </>
  )
}
