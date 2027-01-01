import { useNavigate } from '@tanstack/react-router'
import { useMutation, useQuery } from 'convex/react'
import { AnimatePresence, useReducedMotion } from 'motion/react'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { CombinedCoverNotice } from '#/components/bills/combined-cover-notice.tsx'
import {
  OverpaidNote,
  ReturnedNote,
  LostPaymentNotices,
  TransferRejectedNotice,
  UndeliveredNotice,
  useRejectedTransfer,
} from '#/components/guest/guest-money-notes.tsx'
import { moneyBackForPhone } from '#/lib/guest-money-back.ts'
import type { PhoneOverpay } from '#/lib/guest-money-back.ts'
import { CoveredSeatsSheet } from '#/components/bills/covered-seats-sheet.tsx'
import { BillHeaderSlot } from '#/components/layout/bill-header-title.tsx'
import { ClaimLine } from '#/components/receipt/claim-line.tsx'
import { FlightLayer, useFly } from '#/components/receipt/flight.tsx'
import { ClaimLineDrawer } from '#/components/receipt/line-drawer.tsx'
import type { LineActions } from '#/components/receipt/line-drawer.tsx'
import {
  LeaderRow,
  Receipt,
  ReceiptHeader,
  ReceiptTotals,
  RestaurantTitle,
  Rule,
} from '#/components/receipt/paper.tsx'
import {
  SeatAvatar,
  SeatsProvider,
  useSeatLookup,
} from '#/components/receipt/seats.tsx'
import { Stamp } from '#/components/receipt/stamp.tsx'
import {
  ActivityFeed,
  SeatsRail,
  TransientTicker,
  toRailSeats,
} from '#/components/receipt/table.tsx'
import type { RailSeat } from '#/components/receipt/table.tsx'
import { Button } from '#/components/ui/button.tsx'
import { Input } from '#/components/ui/input.tsx'
import { useBillActivity } from '#/hooks/use-bill-activity.ts'
import { useClaimActions } from '#/hooks/use-claim-actions.ts'
import type { SavedTake } from '#/hooks/use-claim-actions.ts'
import { useClaimingFor } from '#/hooks/use-claiming-for.ts'
import { useDockInset } from '#/hooks/use-dock-inset.ts'
import type { GuestTransfers } from '#/hooks/use-guest-transfers.ts'
import { useRepeatTap } from '#/hooks/use-repeat-tap.ts'
import { useHostRenameToast } from '#/hooks/use-host-rename-toast.ts'
import { useGuestLiveReceipt } from '#/hooks/use-guest-live-receipt.ts'
import { useRememberSum } from '#/hooks/use-seen-sum.ts'
import { CLAIM_COPY } from '#/lib/claim-copy.ts'
import { buildCoveredSeatCandidates } from '#/lib/covered-seat-candidates.ts'
import { formatEur } from '#/lib/format-currency.ts'
import { PAY_COPY } from '#/lib/pay-copy.ts'
import { joinLabels } from '#/lib/participant-labels.ts'
import { getConvexErrorMessage } from '#/lib/convex-error.ts'
import { DOUBLE_TAP_MS } from '#/lib/double-tap.ts'
import { takenSeats } from '#/lib/guest-flow-session/guest-flow-session.ts'
import { cn } from '#/lib/utils.ts'
import type { ClaimGroup, UnitRef } from '../../../shared/claim-groups.ts'
import {
  besideFriendPays,
  getCoveredParticipantIds,
  notInRequestCents,
} from '../../../shared/combined-payment.ts'
import type { FriendPays } from '../../../shared/combined-payment.ts'
import { parseParticipantName } from '../../../shared/participant-schema.ts'
import type { LiveReceiptSeat } from '../../../shared/live-receipt.ts'
import type { FunctionReturnType } from 'convex/server'
import { api } from '../../../convex/_generated/api'
import type { Id } from '../../../convex/_generated/dataModel'

type GuestBillData = NonNullable<
  FunctionReturnType<typeof api.bills.getForGuest>
>

type ActiveSeats = FunctionReturnType<
  typeof api.guestSessions.listActiveForBill
>

export interface GuestClaimViewProps {
  billId: Id<'bills'>
  shareToken: string
  sessionToken: string
  data: GuestBillData
  participantId: Id<'participants'>
  mySeatIds: Id<'participants'>[]
  labels: Record<string, string>
  readOnly: boolean
  pendingCover: FriendPays | null
  activeSeats: ActiveSeats | undefined
  onSwitchIdentity: () => void
  transfers: GuestTransfers
}

/**
 * The guest's phone: the same receipt the host sees, with guest permissions.
 * Tap a line to take a Unit; your slip is pinned at the bottom.
 */
export function GuestClaimView(props: GuestClaimViewProps) {
  return (
    <SeatsProvider
      participants={props.data.participants}
      hostParticipantId={props.data.hostParticipantId}
    >
      <FlightLayer>
        <GuestClaimTable {...props} />
      </FlightLayer>
    </SeatsProvider>
  )
}

/** The line tapped last: what the tap did, and how to take it back. */
interface LastTap {
  key: string
  seatId: string
  /** Units this tap took; none when the line had no free one. */
  units: number
  saved: SavedTake | null
}

function GuestClaimTable({
  billId,
  shareToken,
  sessionToken,
  data,
  participantId,
  mySeatIds,
  labels,
  readOnly,
  pendingCover,
  activeSeats,
  onSwitchIdentity,
  transfers,
}: GuestClaimViewProps) {
  const navigate = useNavigate()
  const fly = useFly()
  const seatOf = useSeatLookup()
  const [actorId, setActorId] = useClaimingFor(billId, participantId, mySeatIds)
  const [openKey, setOpenKey] = useState<string | null>(null)
  const [lastTap, setLastTap] = useState<LastTap | null>(null)
  const [coveredOpen, setCoveredOpen] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const ownSeat = data.participants.find((p) => p._id === participantId)
  const meName = ownSeat?.name ?? ''
  // Only a seat this phone made, before it holds anything and before the
  // Host renamed or merged it; the server decides.
  const canRename = !readOnly && data.mayRenameSelf
  // The Host renamed or merged the seat meanwhile: the form has nothing to do.
  useEffect(() => {
    if (!canRename) setRenaming(false)
  }, [canRename])
  const ownRename = useHostRenameToast(meName)
  const dockRef = useDockInset<HTMLDivElement>()
  const actions = useClaimActions({ billId, seatId: actorId, sessionToken })
  /** The line last taken from: a fast double tap on it is no question. */
  const lastTake = useRef({ key: '', at: 0 })
  const activeIds = useMemo(
    () => (activeSeats ?? []).map((seat) => seat.participantId as string),
    [activeSeats],
  )
  const receipt = useGuestLiveReceipt(data, activeSeats)
  const { lines: groups, membersOf, freeUnits, freeCents } = receipt
  const viewFor = receipt.lineFor
  const railSeats: RailSeat[] = toRailSeats(receipt.seats, seatOf)
  const mine = mySeatIds.flatMap((id) => receipt.seat(id) ?? [])
  const owedCents = mine.reduce((sum, seat) => sum + seat.owedCents, 0)
  const transferSent =
    mine.some((seat) => seat.sent) || transfers.intent?.delivered === true
  const ownRequest = useQuery(api.combinedPayments.getPendingForGuest, {
    billId,
    sessionToken,
  })
  const sentRequest =
    ownRequest?.transferInitiatedAt != null ? ownRequest : null
  const rejected = useRejectedTransfer({
    billId,
    sessionToken,
    closed: readOnly,
  })
  // Then what stopped a payment is over, and the slip says „Платено“.
  const nothingLeft =
    owedCents > 0 && mine.every((seat) => seat.remainingCents <= 0)
  // The server shows this phone only the overpay that goes back to it.
  const moneyBack = moneyBackForPhone(receipt.seats, participantId)
  const hostName = data.hostParticipantId
    ? (labels[data.hostParticipantId] ?? 'Домакинът')
    : 'Домакинът'

  useRememberSum({
    billId,
    assignments: data.assignments,
    seatIds: mySeatIds,
    cents: owedCents,
    saving: actions.saving,
  })

  const events = useBillActivity({
    items: data.items,
    assignments: data.assignments,
    payments: data.myPayments,
    activeSeatIds: activeSeats === undefined ? undefined : activeIds,
    labels,
    quietSeatIds: mySeatIds,
  })
  const liveIds = new Set(
    events
      .slice(0, 2)
      .filter((event) => event.kind === 'took')
      .map((event) => event.seatId),
  )
  /** Null while the Guest marks for themselves. */
  const claimingFor =
    actorId === participantId ? null : (labels[actorId] ?? 'друг')

  function remember(tap: LastTap) {
    setLastTap(tap)
    // The server's reason is a toast; here only the way back goes.
    void tap.saved?.then((units) => {
      if (units) return
      setLastTap((now) => (now?.saved === tap.saved ? null : now))
    })
  }

  const repeatTap = useRepeatTap((key) => {
    const group = groups.find((one) => one.key === key)
    if (group) take(group)
  })

  function take(group: ClaimGroup) {
    if (readOnly) return
    repeatTap.arm(group.key)
    const view = viewFor(group, actorId)
    if (view.freeUnits.length === 0) {
      // The second tap of a double tap finds the line taken by the first.
      const { key, at } = lastTake.current
      if (key === group.key && Date.now() - at < DOUBLE_TAP_MS) return
      setLastTap({ key: group.key, seatId: actorId, units: 0, saved: null })
      return
    }
    lastTake.current = { key: group.key, at: Date.now() }
    // Shown right away; a refused tap is taken back and says so.
    const saved = actions.take(group.itemIds)
    fly(actorId, group.key)
    remember({ key: group.key, seatId: actorId, units: 1, saved })
  }

  /** „Махни“: what the last tap took, else one Unit this seat has here. */
  function giveBack(group: ClaimGroup, tap: LastTap) {
    setLastTap(null)
    // The button goes away under the focus: back to the line it was on.
    focusLine(group, 'button')
    if (tap.saved) {
      void actions.undoTake(tap.saved)
      return
    }
    const { mySoloUnits, mySharedUnits } = viewFor(group, actorId)
    if (mySoloUnits.length > 0) void actions.release(group.itemIds)
    else if (mySharedUnits.length > 0) void actions.leave(mySharedUnits[0].unit)
  }

  /** „Делим“ goes away too: on to what closes the panel it opened. */
  function openPanel(group: ClaimGroup) {
    setOpenKey(group.key)
    focusLine(group, '[aria-expanded]')
  }

  function lineActions(group: ClaimGroup): LineActions {
    // „Махни“ is for the last tap only: any other change ends it.
    const ending =
      <TArgs extends unknown[], TResult>(act: (...args: TArgs) => TResult) =>
      (...args: TArgs): TResult => {
        setLastTap(null)
        return act(...args)
      }
    return {
      take: ending(() => actions.take(group.itemIds)),
      takeAll: () => {
        const units = viewFor(group, actorId).freeUnits.length
        const saved = actions.takeAll(group.itemIds)
        remember({ key: group.key, seatId: actorId, units, saved })
        return saved
      },
      release: ending(() => actions.release(group.itemIds)),
      share: ending((withIds, unit) =>
        actions.share(group.itemIds, withIds, unit),
      ),
      join: ending(actions.join),
      leave: ending((unit: UnitRef) => actions.leave(unit)),
    }
  }

  const friend =
    pendingCover &&
    besideFriendPays(
      pendingCover,
      participantId,
      mySeatIds,
      data.waitingTransferSeatIds,
      (id) => receipt.seat(id)?.remainingCents ?? 0,
    )
  const friendNote =
    friend && friend.leftCents > 0
      ? PAY_COPY.notInFriends(formatEur(friend.leftCents), hostName)
      : undefined
  const coveredIds = mySeatIds.filter((id) => id !== participantId)
  const coveredCandidates = buildCoveredSeatCandidates({
    participants: data.participants,
    hostParticipantId: data.hostParticipantId,
    ownParticipantId: participantId,
    takenSeats: takenSeats(activeSeats, participantId),
    labels,
  })
  const marked = transferSent || transfers.intent !== null
  const canCover =
    !readOnly &&
    !marked &&
    pendingCover === null &&
    (coveredIds.length > 0 ||
      coveredCandidates.some((candidate) => !candidate.unavailableLabel))

  return (
    <>
      <BillHeaderSlot>
        <div className="relative">
          <WhoAmI
            seatId={participantId}
            label={labels[participantId] ?? 'Участник'}
            onSwitchIdentity={onSwitchIdentity}
          />
          {!readOnly ? (
            <TransientTicker latest={events[0]} className="lg:hidden" />
          ) : null}
        </div>
      </BillHeaderSlot>

      <div
        {...repeatTap.watch}
        className={cn(
          'mx-auto grid w-full max-w-[1180px] items-start gap-6 px-3 pt-2 sm:px-6 md:grid-cols-[minmax(0,1fr)_320px] md:pb-24 lg:grid-cols-[240px_minmax(0,460px)_320px] lg:justify-center lg:gap-10 lg:pt-8',
          // Clear of the pinned slip however tall it is.
          'pb-[calc(var(--dock-height,160px)+24px)]',
        )}
      >
        <aside
          aria-label="Хората на масата"
          className="sticky top-20 hidden space-y-6 lg:block"
        >
          <section className="space-y-3" aria-label="Масата">
            <h2 className="text-[14px] font-bold">Масата</h2>
            <SeatsRail
              seats={railSeats}
              orientation="column"
              meId={participantId}
              liveIds={liveIds}
            />
          </section>
          <ActivityFeed events={events} />
        </aside>

        <div className="flex min-w-0 flex-col">
          <div className="mb-3 space-y-2 empty:hidden">
            {transferSent || nothingLeft ? null : (
              <UndeliveredNotice transfers={transfers} hostName={hostName} />
            )}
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
                note={friendNote}
              />
            ) : null}
          </div>
          <Receipt>
            <ReceiptHeader
              date={data.bill.date}
              title={<RestaurantTitle name={data.bill.restaurantName} />}
            >
              {renaming && canRename ? (
                <RenameSelfForm
                  billId={billId}
                  sessionToken={sessionToken}
                  currentName={meName}
                  ownRename={ownRename}
                  onDone={() => setRenaming(false)}
                />
              ) : (
                <p className="mt-1.5 flex flex-wrap items-center justify-between gap-x-3 text-[12px] leading-relaxed">
                  <span>
                    {readOnly
                      ? 'Сметката е приключена. Само преглед.'
                      : CLAIM_COPY.hint(claimingFor)}
                  </span>
                  {canRename ? (
                    <button
                      type="button"
                      className="-my-2 min-h-11 text-ink-muted underline decoration-dotted decoration-2 underline-offset-4"
                      onClick={() => setRenaming(true)}
                    >
                      Поправи името
                    </button>
                  ) : null}
                </p>
              )}
            </ReceiptHeader>
            <Rule />
            {groups.length === 0 ? (
              <p className="py-6 text-center text-[12px] text-ink-muted">
                Още няма редове. Бележката ще се напечата тук.
              </p>
            ) : (
              <ul>
                {groups.map((group) => (
                  <ClaimLine
                    key={group.key}
                    group={group}
                    membersOf={membersOf}
                    mode={readOnly ? 'readonly' : 'claim'}
                    highlightIds={mySeatIds}
                    countIds={[actorId]}
                    countFor={claimingFor ?? undefined}
                    open={openKey === group.key}
                    tapLabel={claimingFor ? `За ${claimingFor}` : 'Мое'}
                    onTap={() => take(group)}
                    onMore={() =>
                      setOpenKey(openKey === group.key ? null : group.key)
                    }
                    after={
                      readOnly ? null : (
                        <>
                          {lastTap?.key === group.key &&
                          lastTap.seatId === actorId &&
                          openKey !== group.key ? (
                            <LastTapRow
                              group={group}
                              tap={lastTap}
                              hasUnits={viewFor(group, actorId).myUnitCount > 0}
                              heldBy={[
                                ...new Set(group.units.flatMap(membersOf)),
                              ].map((id) =>
                                id === participantId
                                  ? 'теб'
                                  : (labels[id] ?? 'друг'),
                              )}
                              claimingFor={claimingFor}
                              onGiveBack={() => giveBack(group, lastTap)}
                              onShare={() => openPanel(group)}
                            />
                          ) : null}
                          <AnimatePresence initial={false}>
                            {openKey === group.key ? (
                              <ClaimLineDrawer
                                key={`drawer-${actorId}`}
                                group={group}
                                view={viewFor(group, actorId)}
                                actorId={actorId}
                                title={
                                  claimingFor
                                    ? `${group.name}, за ${claimingFor}`
                                    : group.name
                                }
                                forName={claimingFor ?? undefined}
                                participants={receipt.seatOrder}
                                labels={labels}
                                actions={lineActions(group)}
                                onClose={() => setOpenKey(null)}
                              />
                            ) : null}
                          </AnimatePresence>
                        </>
                      )
                    }
                  />
                ))}
              </ul>
            )}
            <Rule />
            <ReceiptTotals
              subtotalCents={receipt.subtotalCents}
              extras={receipt.extras}
            >
              {freeUnits > 0 ? (
                <LeaderRow
                  className="text-ink-muted"
                  label={CLAIM_COPY.notTaken}
                  value={`${freeUnits} бр., ${formatEur(freeCents)}`}
                />
              ) : null}
            </ReceiptTotals>
          </Receipt>
        </div>

        {/* One slip: pinned to the bottom on phones, a column beside the receipt wider up. */}
        <aside
          aria-label="Моята сметка"
          className="space-y-5 md:sticky md:top-20"
        >
          <div
            ref={dockRef}
            className="fixed inset-x-0 bottom-0 z-40 mb-0 md:static md:z-auto md:mb-5"
          >
            <MySlip
              participantId={participantId}
              mySeatIds={mySeatIds}
              seats={mine}
              activeId={actorId}
              onActive={setActorId}
              waits={transferSent}
              waitingCents={
                sentRequest?.totalCents ?? transfers.intent?.amountCents ?? null
              }
              notInTransferCents={notInRequestCents(
                sentRequest,
                mySeatIds,
                (id) => receipt.seat(id)?.remainingCents ?? 0,
              )}
              cash={(sentRequest ?? transfers.intent)?.method === 'cash'}
              paidForIds={
                sentRequest
                  ? [participantId, ...getCoveredParticipantIds(sentRequest)]
                  : [
                      participantId,
                      ...coveredIds.filter(
                        (id) => (receipt.seat(id)?.remainingCents ?? 0) > 0,
                      ),
                      ...(transfers.intent?.otherIds ?? []),
                    ]
              }
              friendNote={friendNote}
              // Red asks for money: not while it is marked, somebody else
              // pays, or a notice above says it may have been sent already.
              quiet={
                marked ||
                pendingCover !== null ||
                mySeatIds.some((id) => data.waitingTransferSeatIds.includes(id))
              }
              doubtful={transfers.lost.length > 0 || rejected !== null}
              {...moneyBack}
              hostName={hostName}
              readOnly={readOnly}
              coverLabel={
                canCover ? CLAIM_COPY.cover(coveredIds.length > 0) : null
              }
              onCover={() => setCoveredOpen(true)}
              onPay={() =>
                void navigate({
                  to: '/bills/$billId/pay',
                  params: { billId },
                  search: { t: shareToken },
                  state: (prev) => ({ ...prev, fromReceipt: true }),
                })
              }
              slow={actions.slow}
            />
          </div>
          <div className="hidden md:block lg:hidden">
            <ActivityFeed events={events} limit={5} />
          </div>
        </aside>
      </div>

      <CoveredSeatsSheet
        open={coveredOpen}
        onOpenChange={setCoveredOpen}
        billId={billId}
        sessionToken={sessionToken}
        candidates={coveredCandidates}
        coveredIds={coveredIds}
        onSaved={(saved) => {
          // Whoever was just added is who the next taps are for.
          const added = saved.find(
            (id) => !coveredIds.some((covered) => covered === id),
          )
          if (added) setActorId(added)
        }}
      />
    </>
  )
}

/** The focus to one of a line's own buttons, without moving the page. */
function focusLine(group: ClaimGroup, button: string) {
  document
    .querySelector<HTMLElement>(
      `[data-line="${CSS.escape(group.key)}"] ${button}`,
    )
    ?.focus({ preventScroll: true })
}

/** In the header: whose phone this is, and the way out when it is not. */
function WhoAmI({
  seatId,
  label,
  onSwitchIdentity,
}: {
  seatId: string
  label: string
  onSwitchIdentity: () => void
}) {
  const seat = useSeatLookup()(seatId)
  return (
    <div className="flex min-h-11 items-center gap-2 pl-1 text-[13px]">
      {seat ? (
        <span data-seat-src={seatId} className="inline-flex">
          <SeatAvatar seat={seat} size="sm" />
        </span>
      ) : null}
      <span className="min-w-0 truncate">
        Ти си <b>{label}</b>
      </span>
      <button
        type="button"
        className="min-h-11 shrink-0 px-1 underline decoration-dotted decoration-2 underline-offset-4"
        onClick={onSwitchIdentity}
      >
        Не съм аз
      </button>
    </div>
  )
}

/**
 * Under the line tapped last, and only there: what to do if the tap was a
 * mistake, or the Unit is shared. A tap that found nothing free says why.
 */
function LastTapRow({
  group,
  tap,
  hasUnits,
  heldBy,
  claimingFor,
  onGiveBack,
  onShare,
}: {
  group: ClaimGroup
  tap: LastTap
  hasUnits: boolean
  /** Everyone on this line, „теб“ for the Guest. */
  heldBy: string[]
  claimingFor: string | null
  onGiveBack: () => void
  onShare: () => void
}) {
  const note =
    tap.units > 0
      ? claimingFor && CLAIM_COPY.tookFor(claimingFor)
      : hasUnits
        ? CLAIM_COPY.alreadyTaken(group.units.length, claimingFor)
        : CLAIM_COPY.takenBy(joinLabels(heldBy))
  const row = useRef<HTMLDivElement>(null)
  const reduceMotion = useReducedMotion()
  useEffect(() => {
    // Under the slip at the bottom of a phone the way back would go unseen.
    // The slip itself grows with the first take, so once it has.
    const timer = setTimeout(() => {
      row.current?.closest('[data-line]')?.scrollIntoView({
        block: 'nearest',
        behavior: reduceMotion ? 'auto' : 'smooth',
      })
    }, 100)
    return () => clearTimeout(timer)
  }, [tap, reduceMotion])

  return (
    <div
      ref={row}
      className="flex flex-wrap items-center gap-x-2 gap-y-1.5 px-2 pb-3"
    >
      <p
        role="status"
        className={cn('w-full text-[12px]', note ? null : 'sr-only')}
      >
        {note || CLAIM_COPY.took(group.name)}
      </p>
      {hasUnits ? (
        <Button
          type="button"
          variant="outline"
          aria-label={`${CLAIM_COPY.giveBack(tap.units)}: ${group.name}`}
          onClick={onGiveBack}
        >
          {CLAIM_COPY.giveBack(tap.units)}
        </Button>
      ) : null}
      <Button
        type="button"
        variant="outline"
        aria-label={`${CLAIM_COPY.share}: ${group.name}`}
        onClick={onShare}
      >
        {CLAIM_COPY.share}
      </Button>
    </div>
  )
}

/** The Guest's own slip: what they have, and one button on to the Pay step. */
function MySlip({
  participantId,
  mySeatIds,
  seats,
  activeId,
  onActive,
  waits,
  waitingCents,
  notInTransferCents,
  cash,
  paidForIds,
  friendNote,
  quiet,
  doubtful,
  overpaidCents,
  overpaid,
  returnedCents,
  hostName,
  readOnly,
  coverLabel,
  onCover,
  onPay,
  slow,
}: {
  participantId: string
  mySeatIds: string[]
  /** This phone's seats on the receipt: Share, what is left, Units. */
  seats: LiveReceiptSeat[]
  activeId: string
  onActive: (id: string) => void
  /** The payment waits for the Host. */
  waits: boolean
  /** The payment this phone marked, once it has marked one. */
  waitingCents: number | null
  /** Taken after it was sent. */
  notInTransferCents: number
  cash: boolean
  /** Whom the marked payment is for, this phone's Guest first. */
  paidForIds: string[]
  /** What a friend's payment leaves to pay. */
  friendNote: string | undefined
  /** There is a payment to look at, and none to make. */
  quiet: boolean
  /** A notice above says the money may have gone already: no red button. */
  doubtful: boolean
  /** Paid above the Share; the Host owes it back to this phone. */
  overpaidCents: number
  /** The same, per seat it was paid on. */
  overpaid: readonly PhoneOverpay[]
  /** Overpay the Host already gave back to this phone. */
  returnedCents: number
  hostName: string
  readOnly: boolean
  /** Null when this phone cannot pay for anybody else now. */
  coverLabel: string | null
  onCover: () => void
  onPay: () => void
  /** A tap is still on its way to the server. */
  slow: boolean
}) {
  const seatOf = useSeatLookup()
  const sum = (pick: (seat: LiveReceiptSeat) => number) =>
    seats.reduce((total, seat) => total + pick(seat), 0)
  const owed = sum((seat) => seat.owedCents)
  const remaining = sum((seat) => seat.remainingCents)
  const nameOf = (id: string) =>
    id === participantId ? 'теб' : (seatOf(id)?.label ?? 'друг')
  const moneyMoved = overpaidCents > 0 || returnedCents > 0
  const settled = remaining === 0 && (owed > 0 || moneyMoved)
  const look = settled || quiet || readOnly
  const nothingYet = owed === 0 && !look
  const cents =
    (!settled && waitingCents) || (settled || readOnly ? owed : remaining)
  const amount = (
    <span data-testid="claim-pay-bar-amount">{formatEur(cents)}</span>
  )
  const units = sum((seat) => seat.unitCount)
  const count = CLAIM_COPY.units(units)
  let status: ReactNode
  if (nothingYet) status = CLAIM_COPY.empty
  else if (look) {
    status = (
      <>
        <b className="text-[16px] text-ink">{amount}</b>
        {/* The sum stays as it was sent, whatever is taken since: with it
            go the people it is for, not a count of Units. */}
        {waitingCents === null || settled
          ? `, ${count}`
          : paidForIds.length > 1
            ? `, за ${joinLabels(paidForIds.map(nameOf))}`
            : null}
      </>
    )
  } else if (remaining < owed) {
    status = CLAIM_COPY.partlyPaid(formatEur(owed - remaining), formatEur(owed))
  } else {
    status = mySeatIds.length > 1 ? CLAIM_COPY.unitsTogether(units) : count
  }

  return (
    <div
      data-testid="claim-dock"
      className="paper relative rounded-t-[22px] bg-paper px-4 pt-2 pb-[max(12px,env(safe-area-inset-bottom))] shadow-[0_-10px_24px_-14px_var(--paper-shadow)] after:absolute after:inset-x-0 after:top-full after:h-16 after:bg-paper md:rounded-[22px] md:pb-4 md:after:hidden"
    >
      {/* As long as a line can be tapped, it says for whom. */}
      {mySeatIds.length > 1 && !readOnly ? (
        <div
          className="flex flex-wrap items-center gap-x-1 border-b border-rule pb-1.5"
          role="group"
          aria-label="Отбелязваш за"
        >
          <span className="mr-1 text-[12px]">Отбелязваш за</span>
          {mySeatIds.map((id) => {
            const seat = seatOf(id)
            if (!seat) return null
            return (
              <button
                key={id}
                type="button"
                aria-pressed={activeId === id}
                onClick={() => onActive(id)}
                className={cn(
                  'flex min-h-11 max-w-[8.5rem] min-w-0 items-center gap-1.5 rounded-full py-1 pr-3 pl-1.5 text-[13px]',
                  activeId === id
                    ? 'bg-ink font-semibold text-paper'
                    : 'hover:bg-paper-2',
                )}
              >
                <span data-seat-src={id} className="inline-flex">
                  <SeatAvatar seat={seat} size="xs" />
                </span>
                <span className="min-w-0 truncate">{nameOf(id)}</span>
              </button>
            )
          })}
        </div>
      ) : null}
      <div
        className={cn(
          'flex min-h-11 items-center justify-between gap-x-3',
          nothingYet && 'flex-wrap pt-1.5',
        )}
      >
        <p className="min-w-0 text-[12px] leading-snug text-ink-muted">
          {status}
        </p>
        {settled ? (
          <Stamp key="paid" className="shrink-0 text-[13px]">
            Платено
          </Stamp>
        ) : waits ? (
          <Stamp key="wait" kind="wait" className="shrink-0 text-[13px]">
            Чака
          </Stamp>
        ) : null}
        {coverLabel && !settled ? (
          <button
            type="button"
            onClick={onCover}
            className="min-h-11 shrink-0 text-right text-[12px] font-semibold underline decoration-dotted decoration-2 underline-offset-4"
          >
            {coverLabel}
          </button>
        ) : null}
      </div>
      {slow ? (
        <p role="status" className="pb-1.5 text-[11px] text-ink-muted">
          Още се записва. Не затваряй страницата.
        </p>
      ) : null}
      {waits && !settled && notInTransferCents > 0 ? (
        <p className="pb-2 text-[12px] leading-snug">
          {PAY_COPY.notInIt(formatEur(notInTransferCents), cash)}
        </p>
      ) : null}
      {friendNote && !settled ? (
        <p className="pb-2 text-[12px] leading-snug">{friendNote}</p>
      ) : null}
      {moneyMoved ? (
        <div className="pb-2">
          {overpaidCents > 0 ? (
            <OverpaidNote items={overpaid} hostName={hostName} />
          ) : null}
          {returnedCents > 0 ? (
            <ReturnedNote cents={returnedCents} hostName={hostName} />
          ) : null}
        </div>
      ) : null}
      {nothingYet ? null : (
        <Button
          type="button"
          size="lg"
          variant={look || doubtful ? 'outline' : 'default'}
          className="w-full text-[15px]"
          onClick={onPay}
        >
          {readOnly ? (
            CLAIM_COPY.breakdown
          ) : look ? (
            CLAIM_COPY.seePayment
          ) : (
            <span>
              {CLAIM_COPY.toPay} · {amount}
            </span>
          )}
        </Button>
      )}
    </div>
  )
}

/** The Guest fixes the name of the seat they added themselves. */
function RenameSelfForm({
  billId,
  sessionToken,
  currentName,
  ownRename,
  onDone,
}: {
  billId: Id<'bills'>
  sessionToken: string
  currentName: string
  /** Marks this phone's own rename, so it is not taken for the Host's. */
  ownRename: ReturnType<typeof useHostRenameToast>
  onDone: () => void
}) {
  const renameSelf = useMutation(api.guestSessions.renameSelf)
  const [name, setName] = useState(currentName)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setBusy(true)
    const parsed = parseParticipantName(name)
    if (parsed.success) ownRename.saving(parsed.data)
    try {
      await renameSelf({ billId, sessionToken, name })
      ownRename.settled(true)
      onDone()
    } catch (caught) {
      ownRename.settled(false)
      setError(getConvexErrorMessage(caught))
    } finally {
      setBusy(false)
    }
  }

  return (
    <form
      className="mt-2 flex flex-col gap-1.5"
      onSubmit={(e) => void submit(e)}
    >
      <div className="flex gap-2">
        <Input
          // Opened by „Поправи името“: the keyboard is what was asked for.
          autoFocus
          value={name}
          onChange={(event) => {
            setName(event.target.value)
            if (error) setError(null)
          }}
          aria-label="Твоето име"
          autoComplete="given-name"
          aria-invalid={Boolean(error)}
          className="flex-1"
        />
        <Button type="submit" disabled={busy || !name.trim()}>
          Запази
        </Button>
        <Button type="button" variant="ghost" onClick={onDone}>
          Отказ
        </Button>
      </div>
      {error ? (
        <p role="alert" className="text-[12px] font-semibold text-destructive">
          {error}
        </p>
      ) : null}
    </form>
  )
}
