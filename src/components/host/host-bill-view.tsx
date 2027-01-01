import { useNavigate } from '@tanstack/react-router'
import { useMutation, useQuery } from 'convex/react'
import { AnimatePresence, motion } from 'motion/react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import {
  ArrowRightIcon,
  ChevronDownIcon,
  LockIcon,
  QrCodeIcon,
  Share2Icon,
  SplitIcon,
} from 'lucide-react'
import { toast } from 'sonner'
import { CombinedPaymentBanner } from '#/components/bills/combined-payment-banner.tsx'
import { ParticipantDetailSheet } from '#/components/bills/participant-detail-sheet.tsx'
import { usePaymentSettingsSheet } from '#/components/bills/payment-settings-provider.tsx'
import { useActiveSeats } from '#/hooks/use-active-seats.ts'
import { BillHeaderSlot } from '#/components/layout/bill-header-title.tsx'
import {
  HostSlip,
  SlipStack,
  sortSlips,
} from '#/components/host/host-slips.tsx'
import type { HostSlipModel } from '#/components/host/host-slips.tsx'
import { HostUnitDrawer } from '#/components/host/host-unit-drawer.tsx'
import { preloadJoinQr } from '#/components/host/join-qr.tsx'
import { TableQr } from '#/components/host/table-qr.tsx'
import { useHostOnboarding } from '#/components/host-onboarding/host-onboarding-provider.tsx'
import { ClaimLine } from '#/components/receipt/claim-line.tsx'
import { FlightLayer, useFly } from '#/components/receipt/flight.tsx'
import {
  ReceiptHeader,
  ReceiptTotals,
  RestaurantTitle,
  Rule,
} from '#/components/receipt/paper.tsx'
import { SeatsProvider, useSeatLookup } from '#/components/receipt/seats.tsx'
import {
  ActivityFeed,
  SeatsRail,
  TransientTicker,
  UndoButton,
  toRailSeats,
  useUndo,
} from '#/components/receipt/table.tsx'
import type { RailSeat, UndoEntry } from '#/components/receipt/table.tsx'
import { ReceiptLoading } from '#/components/receipt/receipt-states.tsx'
import { Timeline } from '#/components/receipt/timeline.tsx'
import type { Phase } from '#/components/receipt/timeline.tsx'
import { Button } from '#/components/ui/button.tsx'
import { freeUnitsText, freeUnitsWord } from '../../../shared/unit-coverage.ts'
import { useConfirmAction } from '#/components/confirm-action-provider.tsx'
import { useBillActivity } from '#/hooks/use-bill-activity.ts'
import { useDockInset } from '#/hooks/use-dock-inset.ts'
import { useTableQr, useTableQrDecided } from '#/hooks/use-table-qr.ts'
import { useShortPhone } from '#/hooks/use-short-phone.ts'
import { useFlashError } from '#/hooks/use-flash-error.ts'
import {
  buildBillJoinUrl,
  joinLinkMessage,
  resolveAppOrigin,
} from '#/lib/bill-join-url.ts'
import { formatEur } from '#/lib/format-currency.ts'
import { GuidanceTarget } from '#/lib/guidance-focus/guidance-target.tsx'
import { getConvexErrorMessage } from '#/lib/convex-error.ts'
import type { GuidanceFocusHandle } from '#/lib/guidance-focus/use-guidance-focus.ts'
import { navigateToFinalBillSummary } from '#/lib/navigate-to-final-bill-summary.ts'
import { buildParticipantLabels, joinLabels } from '#/lib/participant-labels.ts'
import { buildCloseBlockers } from '#/lib/close-blockers.ts'
import {
  getCloseWithMoneyBackCopy,
  getEvenSplitCopy,
  EVEN_SPLIT_COPY,
} from '#/lib/destructive-action-copy.ts'
import { linesCopy } from '#/lib/scan-lines-toast.ts'
import { cn } from '#/lib/utils.ts'
import {
  calculateBillTotals,
  validateBillForFinalize,
} from '../../../shared/bill-calculations.ts'
import type { ValidationError } from '../../../shared/bill-calculations.ts'
import {
  billContextOf,
  toBillCalculationSnapshot,
} from '../../../shared/bill-calculation-snapshot.ts'
import { withExtrasText } from '../../../shared/bill-extras.ts'
import { shownBillName } from '../../../shared/default-bill-name.ts'
import { evenSplitSeats } from '../../../shared/even-split.ts'
import {
  giveBackOf,
  moneyBackByPerson,
  newestRefund,
  coveringSenderOf,
  netSentBySeat,
} from '../../../shared/overpay.ts'
import {
  SPLIT_REST_ATTR,
  flashSplitRest,
  scrollToFirstGiveBack,
} from '#/lib/scroll-to-give-back.ts'
import type { EvenSplitSeats } from '../../../shared/even-split.ts'
import type { ClaimGroup, UnitRef } from '../../../shared/claim-groups.ts'
import {
  buildLiveReceipt,
  buildSeatLedger,
} from '../../../shared/live-receipt.ts'
import type { FunctionReturnType } from 'convex/server'
import { api } from '../../../convex/_generated/api'
import type { Id } from '../../../convex/_generated/dataModel'

export type HostBillData = NonNullable<FunctionReturnType<typeof api.bills.get>>

/** What „Бележка“ puts on the paper; only the editor provides it. */
export interface AssembleSlots {
  /** Restaurant name field (replaces the printed title). */
  title: ReactNode
  /** Lines, tip and the people at the table. */
  body: ReactNode
  /** The phase's main action („Покажи QR кода“). */
  primary: {
    label: string
    onClick: () => void
    ready: boolean
    /** Outlined while something above needs the Host first; still works. */
    quiet?: boolean
  }
  blockers: string[]
  /** Increments to replay the onboarding "next" pop on the primary button. */
  popToken?: number
  onPopEnd?: () => void
}

export interface HostBillViewProps {
  billId: Id<'bills'>
  data: HostBillData
  phase: Phase
  onPhase?: (phase: Phase) => void
  /** Present on the editor; absent on the read-only summary. */
  assemble?: AssembleSlots
  /** „Добави хората“ on „Маса“: to the people on „Бележка“. */
  onAddPeople?: () => void
  /** Onboarding focus: the share button and the lines to allocate. */
  guidanceFocus?: GuidanceFocusHandle
  /** Onboarding bar, shown under the header. */
  guidance?: ReactNode
}

/**
 * The Host's phone: one living receipt moving through „Бележка“, „Маса“ and
 * „Плащане“. „Маса“ opens with the QR code; past it, people are seats around
 * the table and a seat is the brush that paints lines. Payments land as
 * stamps on the slips.
 */
export function HostBillView(props: HostBillViewProps) {
  const { billId, data, phase } = props
  const final = data.bill.status === 'final'
  const pendingRequests = useQuery(
    api.combinedPayments.listPendingForBill,
    final ? 'skip' : { billId },
  )
  const qrDecided = useTableQrDecided(billId)
  // A payment may be waiting: until that is known „Маса“ has no QR or lines to
  // show yet, and the bill goes on loading instead of turning one to the other.
  if (
    phase === 'table' &&
    !final &&
    !qrDecided &&
    data.items.length > 0 &&
    data.payments.length === 0 &&
    pendingRequests === undefined
  ) {
    return <ReceiptLoading lines={7} />
  }
  return (
    <SeatsProvider
      participants={props.data.participants}
      hostParticipantId={props.data.bill.hostParticipantId}
    >
      <FlightLayer>
        <HostBillTable {...props} />
      </FlightLayer>
    </SeatsProvider>
  )
}

function HostBillTable({
  billId,
  data,
  phase,
  onPhase,
  assemble,
  onAddPeople,
  guidanceFocus,
  guidance,
}: HostBillViewProps) {
  const { bill, participants, items, assignments, payments } = data
  const final = bill.status === 'final'
  const seatOf = useSeatLookup()
  const fly = useFly()
  const takeUnit = useMutation(api.assignments.takeUnit)
  const leaveUnits = useMutation(api.assignments.leaveUnits)
  const pendingRequests = useQuery(
    api.combinedPayments.listPendingForBill,
    final ? 'skip' : { billId },
  )
  const activeSeats = useActiveSeats(
    billId,
    final ? undefined : bill.shareToken,
  )
  const { openPaymentSettings } = usePaymentSettingsSheet()
  const { shareJoinLink } = useHostOnboarding()
  const [brushId, setBrushId] = useState<string | null>(null)
  const [openKey, setOpenKey] = useState<string | null>(null)
  const { lineError, flashError } = useFlashError()
  const [undo, pushUndo, clearUndo] = useUndo()
  const [detailId, setDetailId] = useState<string | null>(null)
  const noRoomForSeats = useShortPhone(SEATS_AND_PAYMENT_MIN_PX)
  const dockRef = useDockInset<HTMLDivElement>()
  const activePhase: Phase | 'final' = final ? 'final' : phase
  const assembling = activePhase === 'assemble' && assemble !== undefined

  const labels = useMemo(
    () => buildParticipantLabels(participants),
    [participants],
  )
  const snapshot = useMemo(
    () =>
      toBillCalculationSnapshot(
        { participants, items, assignments, payments },
        billContextOf(bill),
      ),
    [participants, items, assignments, payments, bill],
  )
  const totals = useMemo(
    () => calculateBillTotals(snapshot.calculationInput),
    [snapshot],
  )
  const activeIds = useMemo(
    () => (activeSeats ?? []).map((seat) => seat.participantId as string),
    [activeSeats],
  )
  const receipt = useMemo(
    () =>
      buildLiveReceipt({
        participants,
        items,
        assignments,
        ...billContextOf(bill),
        seatMoney: buildSeatLedger({
          totals,
          sentRequests: pendingRequests ?? [],
          payments,
          hostParticipantId: bill.hostParticipantId,
        }),
        joinedSeatIds: activeIds,
      }),
    [
      participants,
      items,
      assignments,
      bill,
      totals,
      pendingRequests,
      payments,
      activeIds,
    ],
  )
  const { membersOf, freeUnits, freeCents } = receipt
  const paymentsWait = (pendingRequests ?? []).length > 0
  const tableQr = useTableQr(
    billId,
    payments.length > 0 ||
      (pendingRequests === undefined ? undefined : paymentsWait),
  )
  const railSeats: RailSeat[] = toRailSeats(receipt.seats, seatOf)
  const guestSeats = participants.filter(
    (p) => p._id !== bill.hostParticipantId,
  )
  /** Only the Host is seated: nobody has opened the link yet. */
  const waitingForGuests = guestSeats.length === 0
  /** Typed names do not count until a phone opens the link. */
  const nobodyJoined =
    activeIds.length === 0 && !guestSeats.some((p) => p.addedByGuest)
  // Nobody typed in advance: people appear by adding themselves.
  const feedEmptyText = guestSeats.every((p) => p.addedByGuest)
    ? 'Тук ще виждаш кой какво взема, щом се добавят.'
    : undefined
  // The link mark tells the two kinds apart; on a table of one kind it says
  // nothing.
  const markSelfAdded =
    guestSeats.some((p) => p.addedByGuest) &&
    guestSeats.some((p) => !p.addedByGuest)

  // Each person's overpay, summed across the bill, gets its one „Върнах ги“
  // on their own Slip; each seat it sits on only notes its part.
  const people = moneyBackByPerson(
    receipt.seats.map((seat) => ({
      seatId: seat.id,
      open: seat.overpaid,
      returned: seat.returned,
    })),
  )
  const labelOf = (id: string) => labels[id] ?? 'Участник'
  const slips: HostSlipModel[] = receipt.seats.map((seat, index) => {
    const mine = people.find((person) => person.toId === seat.id)
    return {
      seat: railSeats[index].seat,
      status: seat.status,
      totals: totals.byParticipant[seat.id],
      units: seat.unitCount,
      // The Host's ledger knows every seat's payments.
      paidCents: seat.paidCents ?? 0,
      sentCents: netSentBySeat(payments, seat.id),
      paidByLabel: (() => {
        const sender = coveringSenderOf(payments, seat.id)
        return sender ? labelOf(sender) : null
      })(),
      myMoneyBack: mine
        ? {
            open: mine.open.map((part) => ({
              ...part,
              seatLabel: labelOf(part.seatId),
            })),
            returned: mine.returned.map((part) => ({
              ...part,
              seatLabel: labelOf(part.seatId),
            })),
            newestRefundCents: newestRefund(payments, seat.id)?.cents ?? 0,
          }
        : null,
      othersOnMe: [
        ...seat.overpaid
          .filter((back) => back.toId !== seat.id)
          .map((back) => ({ ...back, state: 'open' as const })),
        ...seat.returned
          .filter((back) => back.toId !== seat.id && back.cents > 0)
          .map((back) => ({ ...back, state: 'returned' as const })),
      ].map((back) => ({ ...back, fromLabel: labelOf(back.toId) })),
      pending: seat.sent
        ? {
            requestId: seat.sent.requestId as Id<'combinedPaymentRequests'>,
            totalCents: seat.sent.totalCents,
            payerId: seat.sent.payerId,
            payerLabel: labels[seat.sent.payerId] ?? 'друг',
            ...(seat.sent.cash ? { cash: true as const } : {}),
          }
        : null,
    }
  })
  const moneyBackToGive = people
    .map((person) => ({
      toId: person.toId,
      toLabel: labelOf(person.toId),
      cents: person.open.reduce((sum, part) => sum + part.cents, 0),
    }))
    .filter((back) => back.cents > 0)

  const events = useBillActivity({
    items,
    assignments,
    payments,
    activeSeatIds: final
      ? []
      : activeSeats === undefined
        ? undefined
        : activeIds,
    labels,
    quietSeatIds: bill.hostParticipantId ? [bill.hostParticipantId] : [],
  })
  const liveIds = new Set(
    events
      .slice(0, 2)
      .filter((event) => event.kind === 'took')
      .map((event) => event.seatId),
  )

  const joinUrl =
    typeof window !== 'undefined' && bill.shareToken
      ? buildBillJoinUrl(
          billId,
          resolveAppOrigin(window.location.origin),
          bill.shareToken,
        )
      : null
  // An empty receipt has nothing to scan for.
  const canShowQr =
    activePhase === 'table' && joinUrl !== null && items.length > 0
  const qrOpen = canShowQr && tableQr.open

  useEffect(() => {
    if (assembling) preloadJoinQr()
  }, [assembling])

  const paperRef = useRef<HTMLElement>(null)
  // The tapped button goes with what it was on, so the keyboard moves to what
  // came in its place, once it is there to be read out.
  const focusPaperRef = useRef(false)
  useEffect(() => {
    if (!focusPaperRef.current || activePhase !== 'table') return
    focusPaperRef.current = false
    paperRef.current?.focus({ preventScroll: true })
  }, [activePhase, qrOpen])
  /** The Host's own tap: the other side comes up from its top. */
  function showQr(open: boolean) {
    setBrushId(null)
    setOpenKey(null)
    focusPaperRef.current = true
    tableQr.choose(open)
    window.scrollTo({ top: 0 })
  }

  async function paint(group: ClaimGroup) {
    const brush = brushId ? seatOf(brushId) : undefined
    if (!brush) {
      setOpenKey((key) => (key === group.key ? null : group.key))
      return
    }
    if (group.units.every((unit) => membersOf(unit).length > 0)) {
      flashError(
        group.key,
        'Всичко от реда е взето. Задръж реда, за да разделиш бройка.',
      )
      return
    }
    const args = {
      itemIds: group.itemIds as Id<'items'>[],
      participantId: brush.id as Id<'participants'>,
    }
    try {
      const unit = await takeUnit(args)
      fly(brush.id, group.key)
      // Gives back this very Unit, not another one the person had.
      pushUndo(`${brush.label} взе ${group.name}`, () => {
        void leaveUnits({
          billId,
          units: [unit],
          participantId: args.participantId,
        }).catch((error: unknown) => toast.error(getConvexErrorMessage(error)))
      })
    } catch (error) {
      toast.error(getConvexErrorMessage(error))
    }
  }

  const finalizeErrors = validateBillForFinalize(snapshot.calculationInput)

  const lines = assembling ? (
    assemble.body
  ) : (
    <LineList
      groups={receipt.lines}
      membersOf={membersOf}
      participants={receipt.seatOrder}
      phase={activePhase}
      // Picked on „Маса“: past it the seat is one of the holders again.
      brushId={activePhase === 'table' ? brushId : null}
      openKey={openKey}
      setOpenKey={setOpenKey}
      onPaint={(group) => void paint(group)}
      lineError={lineError}
      freeUnits={freeUnits}
      onBackToAssemble={onPhase ? () => onPhase('assemble') : undefined}
    />
  )

  const hostName = bill.hostParticipantId
    ? labels[bill.hostParticipantId]
    : undefined

  // A waiting payment takes the seats' place: on „Бележка“ always (the people
  // are on the page too), on „Маса“ when a short phone has no room for both.
  // A picked person stays in sight, since taps give lines to them. With the QR
  // open there is nothing to give: who came in is under the code.
  const railInDock =
    (activePhase === 'assemble' && !paymentsWait) ||
    (activePhase === 'table' &&
      !qrOpen &&
      !(noRoomForSeats && paymentsWait && !brushId))
  // While the table waits, the dock's red button is „Сподели линка“.
  const dockShares =
    waitingForGuests || (qrOpen && nobodyJoined && freeUnits > 0)
  const qrButton =
    canShowQr && !qrOpen ? (
      <Button
        type="button"
        variant="outline"
        className="shrink-0 px-3"
        onClick={() => showQr(true)}
        aria-label="Покажи QR кода"
      >
        <QrCodeIcon className="size-4" strokeWidth={1.75} aria-hidden />
        QR
      </Button>
    ) : null
  const qrAction =
    qrButton && guidanceFocus && !dockShares ? (
      <GuidanceTarget stepId="share" focus={guidanceFocus} className="shrink-0">
        {qrButton}
      </GuidanceTarget>
    ) : (
      qrButton
    )
  // With adding off, somebody has to be on the bill for a Guest to come in as.
  const canJoin = bill.guestsMayAdd !== false || !waitingForGuests

  const paper = qrOpen ? (
    <TableQr
      restaurantName={shownBillName(bill)}
      joinUrl={joinUrl}
      whatToDo={
        !canJoin
          ? 'Добави хората, после да сканират.'
          : bill.guestsMayAdd === false ||
              guestSeats.some((p) => !p.addedByGuest)
            ? 'Сканирай, избери име, отбележи своето.'
            : 'Сканирай, въведи име, отбележи своето.'
      }
      lineCount={receipt.lines.length}
      totalCents={totals.billTotalCents}
      joinedSeats={railSeats.filter(
        ({ seat, joined }) => !seat.isHost && (joined || seat.addedByGuest),
      )}
      onSeat={setDetailId}
      // On a short phone a payment to confirm needs the room more.
      saysNoWayToPay={!(noRoomForSeats && paymentsWait)}
      onShowLines={() => showQr(false)}
      guidanceFocus={guidanceFocus}
    />
  ) : (
    <div className="relative">
      <div className="paper-shadow">
        <div className="paper paper-top thermal relative px-4 pb-4 sm:px-6">
          <ReceiptHeader
            date={bill.date}
            right={hostName ? `Маса на ${hostName}` : undefined}
            title={
              assembling ? (
                assemble.title
              ) : (
                <div className="flex items-start justify-between gap-3">
                  <RestaurantTitle name={bill.restaurantName} />
                  {/* On phones it sits with the people, while they are there. */}
                  {railInDock || !qrAction ? null : (
                    <div className="md:hidden">{qrAction}</div>
                  )}
                </div>
              )
            }
          >
            {bill.note && !assembling ? (
              <p className="mt-2 text-[12px] text-ink-muted">{bill.note}</p>
            ) : null}
          </ReceiptHeader>
          <Rule />
          {guidanceFocus && activePhase === 'table' ? (
            // Watching people claim, then giving out the leftovers: both on the lines.
            <GuidanceTarget stepId="claims" focus={guidanceFocus}>
              <GuidanceTarget stepId="allocation" focus={guidanceFocus}>
                {lines}
              </GuidanceTarget>
            </GuidanceTarget>
          ) : (
            lines
          )}
          <Rule />
          <ReceiptTotals
            subtotalCents={receipt.subtotalCents}
            extras={receipt.extras}
          >
            {freeUnits > 0 && !assembling ? (
              <div className="flex items-baseline text-ink-muted">
                <span>{freeUnitsWord(freeUnits)}</span>
                <span className="leader" aria-hidden />
                <span>
                  {freeUnits} бр., {formatEur(freeCents)}
                </span>
              </div>
            ) : null}
          </ReceiptTotals>
          {final ? (
            // On its own strip of paper: it must not lie over „Покажи“. It lands
            // bigger than the phone is wide, and a page that grows wider pushes
            // the pinned dock off the screen: hence the clip.
            <div className="overflow-x-clip">
              <motion.div
                initial={{ scale: 1.6, rotate: -18, opacity: 0 }}
                animate={{ scale: 1, rotate: -6, opacity: 0.9 }}
                transition={{ type: 'spring', stiffness: 380, damping: 18 }}
                className="pointer-events-none mt-6 mb-3 flex justify-center"
              >
                <span className="stamp rotate-0! px-4 text-[min(30px,7.6vw)] sm:text-[36px]">
                  Приключена
                </span>
              </motion.div>
            </div>
          ) : null}
        </div>
        {/* Slips continue the paper on phones; wider screens give them a column. */}
        <div className={cn('paper', assembling ? 'hidden' : 'md:hidden')}>
          <SlipStack
            billId={billId}
            slips={slips}
            big={activePhase !== 'table'}
            readOnly={final}
            restaurantName={bill.restaurantName}
            joinUrl={joinUrl}
            onOpen={setDetailId}
          />
        </div>
        <div className="paper-end" aria-hidden />
      </div>
    </div>
  )

  const actions = (
    <PhaseActions
      billId={billId}
      phase={activePhase}
      assemble={assemble}
      onPhase={onPhase}
      undo={undo}
      clearUndo={clearUndo}
      freeUnits={freeUnits}
      freeCents={freeCents}
      shares={dockShares}
      qrOpen={qrOpen}
      onStartQr={() => {
        focusPaperRef.current = true
        tableQr.start()
      }}
      onFoldQr={() => tableQr.choose(false)}
      canJoin={canJoin}
      onAddPeople={onAddPeople}
      onShare={() => {
        if (!joinUrl) return
        void shareJoinLink(
          billId,
          joinUrl,
          joinLinkMessage({
            restaurantName: bill.restaurantName,
            date: bill.date,
            totalCents: totals.billTotalCents,
          }),
        )
      }}
      shareGuidance={guidanceFocus}
      freeWithExtrasCents={receipt.freeWithExtrasCents}
      extrasText={withExtrasText(receipt.extras)}
      freeUnitName={
        freeUnits === 1
          ? (receipt.lines.find((line) =>
              line.units.some((unit) => membersOf(unit).length === 0),
            )?.name ?? '')
          : ''
      }
      hostId={bill.hostParticipantId}
      moneyBack={moneyBackToGive}
      othersOpenOn={Object.fromEntries(
        slips.map((slip) => [
          slip.seat.id,
          slip.othersOnMe.filter((note) => note.state === 'open'),
        ]),
      )}
      split={evenSplitSeats({
        participants: receipt.seatOrder,
        hostParticipantId: bill.hostParticipantId,
        payments,
        owedCents: Object.fromEntries(
          Object.entries(totals.byParticipant).map(([id, seat]) => [
            id,
            seat.owedCents,
          ]),
        ),
        sentRequests: pendingRequests ?? [],
      })}
      labels={labels}
      outstandingCents={receipt.outstandingCents}
      slips={slips}
      finalizeErrors={finalizeErrors}
    />
  )

  const brushable = activePhase === 'table' && !qrOpen
  const toggleBrush = (id: string) =>
    setBrushId((current) => (current === id ? null : id))
  // Over the lines of „Маса“ a seat is the brush; on „Бележка“ and beside the
  // QR tapping it opens the seat (rename, merge, remove). Slips always do.
  const seatTap = brushable
    ? toggleBrush
    : activePhase === 'assemble' || qrOpen
      ? setDetailId
      : undefined
  // There a long-press opens the seat (rename, merge, remove) instead.
  const canHoldSeat = brushable && !final
  const [holdHint, endHoldHint] = useSeatHoldHint(
    canHoldSeat && !waitingForGuests,
  )
  const seatHold = canHoldSeat
    ? (id: string) => {
        endHoldHint()
        setDetailId(id)
      }
    : undefined

  return (
    <>
      <BillHeaderSlot>
        <Timeline
          phase={phase}
          final={final}
          onPhase={final ? undefined : onPhase}
        />
      </BillHeaderSlot>
      {guidance}
      {activePhase === 'table' ? (
        // Under the guidance line, then under the header once it scrolls away.
        <div className="sticky top-[calc(3.5rem+env(safe-area-inset-top)+var(--notice-height,0px))] z-30 h-0 lg:hidden">
          <TransientTicker latest={events[0]} />
        </div>
      ) : null}

      <div
        className={cn(
          'mx-auto grid w-full max-w-[1180px] items-start gap-6 px-3 pt-3 sm:px-6',
          'md:grid-cols-[minmax(0,1fr)_300px] lg:grid-cols-[240px_minmax(0,460px)_300px] lg:justify-center lg:gap-10 lg:pt-8',
          // Clear of the pinned dock however tall it grows, so the last
          // control on the page scrolls into view above it.
          'pb-[calc(var(--dock-height,240px)+24px)] md:pb-24',
          qrOpen && 'short:pt-2',
        )}
      >
        <aside
          aria-label="Хората на масата"
          className="sticky top-[calc(5rem+var(--notice-height,0px))] hidden space-y-6 lg:block"
        >
          <TableColumn
            seats={railSeats}
            hostId={bill.hostParticipantId}
            liveIds={liveIds}
            brushId={brushable ? brushId : null}
            onSeat={seatTap}
            seatAction={brushable ? 'brush' : 'open'}
            onSeatHold={seatHold}
            markSelfAdded={markSelfAdded}
            hint={brushable}
            holdHint={holdHint}
            holdHintFrees={activeIds.length > 0}
            action={qrAction}
          />
          {activePhase !== 'assemble' ? (
            <ActivityFeed events={events} emptyText={feedEmptyText} />
          ) : null}
        </aside>

        <section
          ref={paperRef}
          tabIndex={-1}
          aria-label={qrOpen ? 'QR код' : 'Бележка'}
          className="min-w-0 outline-none"
        >
          {activePhase === 'table' && joinUrl ? (
            <span data-testid="join-url" hidden>
              {joinUrl}
            </span>
          ) : null}
          {paper}
        </section>

        {/*
          One copy of the actions: a dock pinned to the bottom on phones (with
          the seats as the brush picker), a column beside the receipt wider up.
          The dock never takes more than about half a phone: the seats give
          way first, a waiting payment and the main action always show.
          The dock's colour bleeds below its edge: edge-to-edge Android can
          scroll the page behind the gesture bar, under a bottom-0 element.
        */}
        <aside
          aria-label="Действия и дялове"
          className="space-y-5 md:sticky md:top-[calc(5rem+var(--notice-height,0px))]"
        >
          <div className="hidden md:block lg:hidden">
            <TableColumn
              seats={railSeats}
              hostId={bill.hostParticipantId}
              liveIds={liveIds}
              brushId={brushable ? brushId : null}
              onSeat={seatTap}
              seatAction={brushable ? 'brush' : 'open'}
              onSeatHold={seatHold}
              markSelfAdded={markSelfAdded}
              hint={brushable}
              holdHint={holdHint}
              holdHintFrees={activeIds.length > 0}
              action={qrAction}
            />
          </div>
          <div
            ref={dockRef}
            // No margin from the column's spacing: pinned, it would lift off.
            className="fixed inset-x-0 bottom-0 z-40 max-md:mb-0! after:absolute after:inset-x-0 after:top-full after:h-16 after:bg-table-2 md:static md:z-auto md:after:hidden"
          >
            <div className="flex max-h-[55dvh] flex-col gap-2 short:gap-1 rounded-t-[26px] bg-table-2 px-3 pt-3 pb-[max(12px,env(safe-area-inset-bottom))] shadow-[0_-16px_40px_-20px_var(--paper-shadow)] md:max-h-none md:rounded-none md:bg-transparent md:p-0 md:shadow-none">
              {railInDock ? (
                <div className="-mt-1.5 min-h-0 overflow-y-auto overscroll-contain pt-1.5 md:hidden">
                  <div className="flex items-start gap-2">
                    <div className="min-w-0 flex-1">
                      <SeatsRail
                        seats={railSeats}
                        meId={bill.hostParticipantId}
                        liveIds={liveIds}
                        brushId={brushable ? brushId : null}
                        onSeat={seatTap}
                        seatAction={brushable ? 'brush' : 'open'}
                        onSeatHold={seatHold}
                        markSelfAdded={markSelfAdded}
                        onAdd={
                          activePhase === 'assemble'
                            ? () =>
                                document
                                  .getElementById('bill-people')
                                  ?.scrollIntoView({
                                    behavior: 'smooth',
                                    block: 'start',
                                  })
                            : undefined
                        }
                        addNote="(по желание)"
                        label={brushable ? 'Избери човек' : 'Хората на масата'}
                      />
                    </div>
                    {qrAction ? (
                      <div className="mt-2 shrink-0">{qrAction}</div>
                    ) : null}
                  </div>
                  {holdHint && !paymentsWait ? (
                    <SeatHoldHint frees={activeIds.length > 0} />
                  ) : null}
                </div>
              ) : null}
              {final ? null : <CombinedPaymentBanner billId={billId} />}
              <div className="shrink-0">{actions}</div>
            </div>
          </div>
          {!assembling ? (
            <div className="hidden space-y-3 md:block">
              {sortSlips(slips).map((slip) => (
                <div key={slip.seat.id} className="paper-lift">
                  <div className="paper stub px-4">
                    <HostSlip
                      billId={billId}
                      slip={slip}
                      big={activePhase !== 'table'}
                      readOnly={final}
                      restaurantName={bill.restaurantName}
                      joinUrl={joinUrl}
                      onOpen={() => setDetailId(slip.seat.id)}
                    />
                  </div>
                </div>
              ))}
            </div>
          ) : null}
          {activePhase !== 'assemble' ? (
            <div className="hidden md:block lg:hidden">
              <ActivityFeed
                events={events}
                limit={5}
                emptyText={feedEmptyText}
              />
            </div>
          ) : null}
        </aside>
      </div>

      {/* A merged or removed seat closes its sheet. */}
      {detailId && participants.some((p) => p._id === detailId) ? (
        <ParticipantDetailSheet
          open
          onOpenChange={(open) => {
            if (!open) setDetailId(null)
          }}
          billId={billId}
          participantId={detailId as Id<'participants'>}
          label={labels[detailId] ?? 'Участник'}
          breakdownInput={receipt.breakdownInput}
          totals={totals.byParticipant[detailId]}
          payments={payments}
          onOpenPaymentSettings={openPaymentSettings}
          showPaymentActions={detailId !== bill.hostParticipantId}
          paymentActionsReadOnly={final}
          showPayActions={false}
          manageName={
            !final && detailId !== bill.hostParticipantId
              ? participants.find((p) => p._id === detailId)?.name
              : undefined
          }
          heldByPhone={activeIds.includes(detailId)}
        />
      ) : null}
    </>
  )
}

function LineList({
  groups,
  membersOf,
  participants,
  phase,
  brushId,
  openKey,
  setOpenKey,
  onPaint,
  lineError,
  freeUnits,
  onBackToAssemble,
}: {
  groups: ClaimGroup[]
  membersOf: (unit: UnitRef) => string[]
  participants: Array<{ id: string; sortOrder: number }>
  phase: Phase | 'final'
  brushId: string | null
  openKey: string | null
  setOpenKey: (key: string | null) => void
  onPaint: (group: ClaimGroup) => void
  lineError: { key: string; text: string } | null
  freeUnits: number
  onBackToAssemble?: () => void
}) {
  const [expanded, setExpanded] = useState(false)
  const collapsed = (phase === 'settle' || phase === 'final') && !expanded
  const totalUnits = groups.reduce((sum, group) => sum + group.units.length, 0)

  if (groups.length === 0) {
    return (
      <div className="py-6 text-center text-[12px] text-ink-muted">
        <p>Бележката е празна.</p>
        {onBackToAssemble ? (
          <Button
            type="button"
            variant="link"
            className="mt-1"
            onClick={onBackToAssemble}
          >
            Към „Бележка“
          </Button>
        ) : null}
      </div>
    )
  }

  if (collapsed) {
    return (
      <button
        type="button"
        onClick={() => setExpanded(true)}
        className="flex min-h-12 w-full items-center justify-between gap-3 text-left text-[12px]"
      >
        <span>
          {linesCopy(groups.length)},{' '}
          {totalUnits === 1 ? '1 бройка' : `${totalUnits} бройки`}
          {freeUnits > 0 ? `, ${freeUnitsText(freeUnits)}` : ''}
        </span>
        <span className="flex items-center gap-1 font-semibold">
          Покажи
          <ChevronDownIcon className="size-4" strokeWidth={1.75} aria-hidden />
        </span>
      </button>
    )
  }

  const mode = phase === 'table' ? (brushId ? 'paint' : 'inspect') : 'readonly'
  return (
    <ul>
      {groups.map((group) => (
        <ClaimLine
          key={group.key}
          group={group}
          membersOf={membersOf}
          mode={mode}
          highlightIds={brushId ? [brushId] : []}
          open={openKey === group.key}
          error={lineError?.key === group.key ? lineError.text : null}
          onTap={mode === 'readonly' ? undefined : () => onPaint(group)}
          onMore={
            mode === 'readonly'
              ? undefined
              : () => setOpenKey(openKey === group.key ? null : group.key)
          }
          after={
            <AnimatePresence initial={false}>
              {openKey === group.key && mode !== 'readonly' ? (
                <HostUnitDrawer
                  key="drawer"
                  group={group}
                  membersOf={membersOf}
                  participants={participants}
                  onClose={() => setOpenKey(null)}
                />
              ) : null}
            </AnimatePresence>
          }
        />
      ))}
    </ul>
  )
}

/** Desktop and tablet: the table column (seats as the brush picker). */
const SEAT_HOLD_HINT_KEY = 'onova-seat-hold-hint-seen'

/**
 * When the first Guest sits down, until the Host has held a seat once on this
 * phone: a long-press on a seat is how the Host fixes or merges it, and
 * nothing on screen says so. A line under the seats (a toast would cover
 * them). Returns whether to show it, and what holding a seat calls to end it
 * for good.
 */
function useSeatHoldHint(show: boolean): [boolean, () => void] {
  const [seen, setSeen] = useState(true)
  useEffect(() => {
    try {
      setSeen(Boolean(window.localStorage.getItem(SEAT_HOLD_HINT_KEY)))
    } catch {
      // Storage blocked: the hint is a nicety, skip it rather than repeat it.
    }
  }, [])
  const endHint = useCallback(() => {
    setSeen(true)
    try {
      window.localStorage.setItem(SEAT_HOLD_HINT_KEY, '1')
    } catch {
      // Storage blocked: it ends for this visit only.
    }
  }, [])
  return [show && !seen, endHint]
}

/** „освободиш“ only while a phone holds a seat: only then is there one to free. */
function SeatHoldHint({ frees }: { frees: boolean }) {
  return (
    <p className="px-1 pt-0.5 text-[11px] leading-snug text-on-table-muted">
      {frees
        ? 'Задръж име, за да го смениш, слееш, освободиш или махнеш.'
        : 'Задръж име, за да го смениш, слееш или махнеш.'}
    </p>
  )
}

function TableColumn({
  seats,
  hostId,
  liveIds,
  brushId,
  onSeat,
  seatAction,
  onSeatHold,
  markSelfAdded,
  hint,
  holdHint,
  holdHintFrees,
  action,
}: {
  seats: RailSeat[]
  hostId: string | undefined
  liveIds: Set<string>
  brushId: string | null
  onSeat?: (id: string) => void
  seatAction: 'brush' | 'open'
  onSeatHold?: (id: string) => void
  markSelfAdded: boolean
  hint: boolean
  holdHint: boolean
  /** A phone holds some seat: the hint names „освободиш“. */
  holdHintFrees: boolean
  /** „QR“, beside the heading. */
  action?: ReactNode
}) {
  return (
    <section aria-label="Масата" className="space-y-3">
      <div className="flex min-h-11 items-center justify-between gap-2">
        <h2 className="text-[14px] font-bold">Масата</h2>
        {action}
      </div>
      {hint ? (
        <p className="text-[11px] leading-snug text-on-table-muted">
          Избери човек, после докосвай редовете му.
        </p>
      ) : null}
      <SeatsRail
        seats={seats}
        orientation="column"
        meId={hostId}
        liveIds={liveIds}
        brushId={brushId}
        onSeat={onSeat}
        seatAction={seatAction}
        onSeatHold={onSeatHold}
        markSelfAdded={markSelfAdded}
        label={
          onSeat
            ? seatAction === 'brush'
              ? 'Избери човек'
              : 'Хората на масата'
            : undefined
        }
      />
      {holdHint ? <SeatHoldHint frees={holdHintFrees} /> : null}
    </section>
  )
}

function Box({ children, tight }: { children: ReactNode; tight?: boolean }) {
  return (
    <div
      className={cn(
        'rounded-[22px] bg-table md:bg-table-2',
        tight ? 'px-3 py-2' : 'p-3',
      )}
    >
      {children}
    </div>
  )
}

/** Below this the dock has no room for the seats and a waiting payment. */
const SEATS_AND_PAYMENT_MIN_PX = 700

/** Reasons „Приключи“ waits for, as lines in the dock. */
const DOCK_REASONS_MAX = 2

function PhaseActions({
  billId,
  phase,
  assemble,
  onPhase,
  undo,
  clearUndo,
  freeUnits,
  freeCents,
  shares,
  qrOpen,
  onStartQr,
  onFoldQr,
  canJoin,
  onAddPeople,
  onShare,
  shareGuidance,
  freeWithExtrasCents,
  extrasText,
  freeUnitName,
  hostId,
  moneyBack,
  othersOpenOn,
  split,
  labels,
  outstandingCents,
  slips,
  finalizeErrors,
}: {
  billId: Id<'bills'>
  phase: Phase | 'final'
  assemble?: AssembleSlots
  onPhase?: (phase: Phase) => void
  undo: UndoEntry | null
  clearUndo: () => void
  freeUnits: number
  freeCents: number
  /** Nobody has opened the link yet: the next step is to send it. */
  shares: boolean
  qrOpen: boolean
  onStartQr: () => void
  onFoldQr: () => void
  /** There is a name to pick, or Guests may add themselves from the link. */
  canJoin: boolean
  onAddPeople?: () => void
  onShare: () => void
  /** Onboarding: the dock's share button is the share step while waiting. */
  shareGuidance?: GuidanceFocusHandle
  /** Free Units' price with the bill's extras they carry. */
  freeWithExtrasCents: number
  /** „с бакшиша“, „с отстъпката и бакшиша“; empty with no extras. */
  extrasText: string
  /** The one free Unit's line name, when exactly one is free. */
  freeUnitName: string
  hostId: string | undefined
  /** Overpay still to give back, summed per person. */
  moneyBack: Array<{ toId: string; toLabel: string; cents: number }>
  /** Someone else's overpay still on each seat (its Slip's grey note). */
  othersOpenOn: Record<string, HostSlipModel['othersOnMe']>
  /** Who „Раздели поравно“ splits among, and who is left out. */
  split: EvenSplitSeats
  labels: Record<string, string>
  outstandingCents: number
  slips: HostSlipModel[]
  finalizeErrors: ValidationError[]
}) {
  const navigate = useNavigate()
  const giveBack = giveBackOf(
    moneyBack.map((back) => ({
      name: back.toLabel,
      amount: formatEur(back.cents),
    })),
  )
  const moneyBackCents = moneyBack.reduce((sum, back) => sum + back.cents, 0)
  // Nothing left to collect but money to give back: say that instead of 0.
  const owedBack = outstandingCents === 0 && moneyBackCents > 0
  const assignAll = useMutation(api.assignments.assignAll)
  const finalizeBill = useMutation(api.bills.finalize)
  const { confirm, choose } = useConfirmAction()
  const [triedNext, setTriedNext] = useState(false)
  const [busy, setBusy] = useState(false)
  const shareButton = (
    <Button
      type="button"
      // Nobody could come in by the link yet: adding people is the next step.
      variant={canJoin ? 'default' : 'outline'}
      className={canJoin ? (qrOpen ? 'w-full' : 'shrink-0') : 'w-full px-2'}
      onClick={onShare}
    >
      {canJoin ? (
        <Share2Icon className="size-4" strokeWidth={1.75} aria-hidden />
      ) : null}
      Сподели линка
    </Button>
  )

  if (phase === 'final') {
    return (
      <Box>
        <p className="flex items-center gap-2 text-[12px]">
          <LockIcon className="size-4" strokeWidth={1.75} aria-hidden />
          Сметката е приключена и заключена.
        </p>
        <Button
          type="button"
          variant="outline"
          className="mt-2 w-full"
          onClick={() => void navigate({ to: '/' })}
        >
          Към сметките
        </Button>
      </Box>
    )
  }

  if (phase === 'assemble' && assemble) {
    const showBlockers = triedNext && assemble.blockers.length > 0
    return (
      <Box>
        {showBlockers ? (
          <ul
            className="mb-2 space-y-0.5 text-[12px] font-semibold"
            role="alert"
          >
            {assemble.blockers.map((blocker) => (
              <li key={blocker}>{blocker}</li>
            ))}
          </ul>
        ) : null}
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant={
              assemble.primary.ready && !assemble.primary.quiet
                ? 'default'
                : 'outline'
            }
            className={cn(
              'w-full',
              (assemble.popToken ?? 0) > 0 && 'guidance-pop',
            )}
            key={assemble.popToken}
            onAnimationEnd={(event) => {
              if (event.animationName === 'guidance-pop') {
                assemble.onPopEnd?.()
              }
            }}
            onClick={() => {
              setTriedNext(true)
              if (!assemble.primary.ready) return
              onStartQr()
              assemble.primary.onClick()
            }}
          >
            <QrCodeIcon className="size-4" strokeWidth={1.75} aria-hidden />
            {assemble.primary.label}
          </Button>
        </div>
      </Box>
    )
  }

  async function splitRest() {
    const name = (id: string) =>
      id === hostId ? 'теб' : (labels[id] ?? 'Участник')
    const left = (reason: 'paid' | 'sent') =>
      split.excluded
        .filter((seat) => seat.reason === reason)
        .map((seat) => name(seat.id))
    const eachCents = Math.round(
      freeWithExtrasCents / Math.max(1, split.includedIds.length),
    )
    const onlyHostLeft =
      split.excluded.length > 0 &&
      split.includedIds.length === 1 &&
      split.includedIds[0] === hostId
    const confirmed = await confirm(
      getEvenSplitCopy({
        freeUnits,
        foodAmount: formatEur(freeCents),
        withExtrasAmount: formatEur(freeWithExtrasCents),
        extrasText,
        freeUnitName,
        eachAmount: formatEur(eachCents),
        includedNames: split.includedIds.map(name),
        paidNames: left('paid'),
        sentNames: left('sent'),
        // Боби's 3,30 € on Мария's seat pays for what she gets now; she adds
        // roughly the rest of her part.
        alreadyGave: split.includedIds.flatMap((id) => {
          const notes = othersOpenOn[id] ?? []
          if (notes.length === 0) return []
          const given = notes.reduce((sum, note) => sum + note.cents, 0)
          return [
            EVEN_SPLIT_COPY.alreadyGave(
              joinLabels(notes.map((note) => note.fromLabel)),
              formatEur(given),
              name(id),
              eachCents > given ? formatEur(eachCents - given) : null,
            ),
          ]
        }),
        onlyHostLeft,
      }),
    )
    if (!confirmed) return
    setBusy(true)
    try {
      await assignAll({
        billId,
        participantIds: split.includedIds as Id<'participants'>[],
      })
      toast.success(
        onlyHostLeft
          ? EVEN_SPLIT_COPY.hostKept(freeUnits)
          : EVEN_SPLIT_COPY.splitDone(freeUnits),
      )
    } catch (error) {
      toast.error(getConvexErrorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  const blockers = buildCloseBlockers({
    freeUnits,
    validationErrors: finalizeErrors,
    seats: slips.map((slip) => ({
      label: slip.seat.label,
      status: slip.status,
      balanceCents: slip.totals.balanceCents,
      requestId: slip.pending?.requestId,
    })),
  })
  // Money to give back never blocks: closing asks about it once.
  const blocked = blockers !== null
  // Under „Приключи“ only a glimpse: who waits is on the payment above, and
  // the tap lists everything.
  const reasons = blockers?.glimpse ?? []
  const shownReasons =
    reasons.length > DOCK_REASONS_MAX + 1
      ? [
          ...reasons.slice(0, DOCK_REASONS_MAX),
          `и още ${reasons.length - DOCK_REASONS_MAX}`,
        ]
      : reasons

  async function finalize() {
    // Nothing may sit on top of either dialog.
    toast.dismiss()
    if (blockers) {
      const understood = await confirm(blockers.copy)
      if (understood && blockers.leadsToTable) {
        // „Раздели поравно“ is with the lines.
        onFoldQr()
        onPhase?.('table')
        flashSplitRest()
      }
      return
    }
    if (giveBack) {
      // „Покажи“ leads to the first „Върнах ги“; „Приключи все пак“ closes
      // as it is (the Guest left the money), recording nothing.
      const choice = await choose(getCloseWithMoneyBackCopy(giveBack))
      if (choice === 'confirm') scrollToFirstGiveBack()
      if (choice === 'secondary') await closeBill()
      return
    }
    const confirmed = await confirm({
      title: 'Приключване на сметката?',
      description:
        'Всички са платили. След приключване бележката се заключва: редовете и плащанията не могат да се променят.',
      confirmLabel: 'Приключи',
      variant: 'default',
    })
    if (confirmed) await closeBill()
  }

  async function closeBill() {
    setBusy(true)
    try {
      await finalizeBill({ billId })
      toast.success('Сметката е приключена')
      await navigateToFinalBillSummary(navigate, billId)
    } catch (error) {
      toast.error(getConvexErrorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  /** „Отмени“ takes the note's place; the button beside it stays. */
  const undoCell = undo ? (
    <UndoButton
      entry={undo}
      onDone={clearUndo}
      className="flex-1 md:basis-36"
    />
  ) : null

  return (
    <>
      {phase === 'table' ? (
        <Box tight>
          {shares ? (
            <div
              className={cn(
                'flex gap-2',
                // With the QR open the button is all there is to do.
                qrOpen || !canJoin
                  ? 'flex-col'
                  : 'items-center max-[359px]:flex-wrap md:flex-wrap',
              )}
            >
              {undoCell ?? (
                <span
                  className={cn(
                    'min-w-0 flex-1 text-[12px] leading-snug max-[359px]:basis-full md:basis-36',
                    (qrOpen || !canJoin) && 'basis-auto! text-center',
                    // The QR says it; a short phone needs the room.
                    qrOpen && canJoin && 'short:hidden',
                  )}
                >
                  {!canJoin
                    ? 'Гостите не могат да се добавят сами. Добави ги или го позволи от ⋮.'
                    : qrOpen
                      ? 'Чакаме хората на масата.'
                      : 'Чакаме гостите. Ще се появят тук, щом се добавят.'}
                </span>
              )}
              <div
                className={cn(
                  canJoin
                    ? !qrOpen && 'shrink-0'
                    : 'grid grid-cols-2 gap-2 md:grid-cols-1',
                )}
              >
                {shareGuidance ? (
                  <GuidanceTarget stepId="share" focus={shareGuidance}>
                    {shareButton}
                  </GuidanceTarget>
                ) : (
                  shareButton
                )}
                {canJoin ? null : (
                  <Button
                    type="button"
                    className="w-full px-2"
                    onClick={onAddPeople}
                  >
                    Добави хората
                  </Button>
                )}
              </div>
            </div>
          ) : freeUnits > 0 ? (
            // One row in the phone dock; in the narrow side column from md
            // up, the button drops under the count instead of squeezing it.
            <div className="flex items-center gap-2 md:flex-wrap">
              {undoCell ?? (
                <div className="min-w-0 flex-1 leading-tight md:basis-36">
                  <span className="block text-[11px] text-on-table-muted">
                    {freeUnitsWord(freeUnits)}
                  </span>
                  <span className="font-display text-[15px] font-bold">
                    <span className="whitespace-nowrap">{freeUnits} бр.</span>{' '}
                    <span className="text-on-table-muted">/</span>{' '}
                    <span className="whitespace-nowrap">
                      {formatEur(freeCents)}
                    </span>
                  </span>
                </div>
              )}
              <Button
                type="button"
                variant="outline"
                // Outlined for a moment when the close-blocked dialog leads here.
                className="shrink-0 px-3! data-[flash]:ring-2 data-[flash]:ring-stamp motion-safe:transition-shadow min-[360px]:px-4!"
                disabled={busy || split.includedIds.length === 0}
                {...{ [SPLIT_REST_ATTR]: true }}
                onClick={() => void splitRest()}
              >
                <SplitIcon
                  className="size-4 max-[359px]:hidden"
                  strokeWidth={1.75}
                  aria-hidden
                />
                Раздели поравно
              </Button>
            </div>
          ) : (
            <div className="flex items-center gap-2">
              {undoCell ?? (
                <span className="min-w-0 flex-1 text-[12px] leading-snug">
                  Всичко е разпределено.
                </span>
              )}
              <Button type="button" onClick={() => onPhase?.('settle')}>
                Към плащане
                <ArrowRightIcon
                  className="size-4"
                  strokeWidth={2}
                  aria-hidden
                />
              </Button>
            </div>
          )}
          {qrOpen ? null : (
            <p className="mt-1 hidden pb-1 text-[11px] leading-snug text-on-table-muted md:block">
              Гостите отбелязват сами от линка. Ти довършваш с избрания човек.
            </p>
          )}
        </Box>
      ) : null}

      {phase === 'settle' ? (
        <Box tight>
          <div className="flex items-center gap-2">
            <div className="min-w-0 flex-1 leading-tight">
              <span className="block text-[11px] text-on-table-muted">
                {owedBack ? 'Да върнеш' : 'Остават'}
              </span>
              <span
                className="font-display text-[18px] font-bold"
                data-testid="settle-amount"
              >
                {formatEur(owedBack ? moneyBackCents : outstandingCents)}
              </span>
            </div>
            {/* Faded while blocked, still tappable: the tap says why. */}
            <Button
              type="button"
              disabled={busy}
              data-blocked={blocked || undefined}
              // Faded, but the label stays readable in both themes.
              className={cn(
                blocked && 'bg-primary/35 text-foreground hover:bg-primary/45',
              )}
              onClick={() => void finalize()}
            >
              Приключи
            </Button>
          </div>
          {shownReasons.length > 0 || owedBack ? (
            <ul className="mt-1 space-y-0.5 pb-1 text-[11px] leading-snug text-on-table-muted">
              {/* Only once nothing is left to collect, so „Остават“ and
                  the money to give back never show side by side. */}
              {owedBack ? (
                <li
                  className="font-semibold text-on-table"
                  data-testid="settle-money-back"
                >
                  {giveBack?.text}
                </li>
              ) : null}
              {shownReasons.map((reason) => (
                <li key={reason}>{reason}</li>
              ))}
            </ul>
          ) : null}
        </Box>
      ) : null}
    </>
  )
}
