import { useNavigate } from '@tanstack/react-router'
import { useMutation, useQuery } from 'convex/react'
import { AnimatePresence, useReducedMotion } from 'motion/react'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { formatCoveredGuestBanner } from '#/components/bills/combined-cover-notice.tsx'
import {
  LostPaymentNotices,
  TransferRejectedNotice,
  UndeliveredNotice,
  moneyBackText,
  useRejectedTransfer,
  useUndelivered,
} from '#/components/guest/guest-money-notes.tsx'
import {
  moneyBackForPhone,
  paysForOthersStill,
} from '#/lib/guest-money-back.ts'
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
import { useHostRenameToast } from '#/hooks/use-host-rename-toast.ts'
import { useGuestLiveReceipt } from '#/hooks/use-guest-live-receipt.ts'
import { useRememberSum } from '#/hooks/use-seen-sum.ts'
import { CLAIM_COPY } from '#/lib/claim-copy.ts'
import { buildCoveredSeatCandidates } from '#/lib/covered-seat-candidates.ts'
import { formatEur } from '#/lib/format-currency.ts'
import { PAY_COPY } from '#/lib/pay-copy.ts'
import { joinLabels } from '#/lib/participant-labels.ts'
import { getConvexErrorMessage } from '#/lib/convex-error.ts'
import { takenSeats } from '#/lib/guest-flow-session/guest-flow-session.ts'
import { cn } from '#/lib/utils.ts'
import type { ClaimGroup, UnitRef } from '../../../shared/claim-groups.ts'
import {
  besideFriendPays,
  getCoveredParticipantIds,
  notInRequestCents,
} from '../../../shared/combined-payment.ts'
import type { FriendPays } from '../../../shared/combined-payment.ts'
import { COMBINED_PAYMENT_MESSAGES } from '../../../shared/combined-payment-messages.ts'
import { parseParticipantName } from '../../../shared/participant-schema.ts'
import type { LiveReceiptSeat } from '../../../shared/live-receipt.ts'
import { freeUnitsWord } from '../../../shared/unit-coverage.ts'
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

const isOneOf = (group: ClaimGroup, itemIds: string[]) =>
  group.itemIds.some((id) => itemIds.includes(id))

/** A long name would push the slip up over the receipt. */
const onSlip = (name: string) =>
  name.length > 20 ? `${name.slice(0, 19).trimEnd()}…` : name

/** The line tapped last: what the tap did, and how to take it back. */
interface LastTap {
  /** Not the group's key: the Host may fix its name or price meanwhile. */
  itemIds: string[]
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
  /** The lines of the group whose ⋯ panel is open. */
  const [openIds, setOpenIds] = useState<string[]>([])
  const [lastTap, setLastTap] = useState<LastTap | null>(null)
  const [coveredOpen, setCoveredOpen] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const ownSeat = data.participants.find((p) => p._id === participantId)
  const meName = ownSeat?.name ?? ''
  // Only a seat this phone made, before it holds anything and before the
  // Host renamed or merged it; the server decides. The first take ends it, and
  // its button then leaves its place: the lines under it stay where they are.
  const canRename = !readOnly && data.mayRenameSelf
  const [couldRename, setCouldRename] = useState(canRename)
  if (canRename && !couldRename) setCouldRename(true)
  // The Host renamed or merged the seat meanwhile: the form has nothing to do.
  useEffect(() => {
    if (!canRename) setRenaming(false)
  }, [canRename])
  const ownRename = useHostRenameToast(meName)
  const dockRef = useDockInset<HTMLDivElement>()
  const actions = useClaimActions({ billId, seatId: actorId, sessionToken })
  const activeIds = useMemo(
    () => (activeSeats ?? []).map((seat) => seat.participantId as string),
    [activeSeats],
  )
  const receipt = useGuestLiveReceipt(data, activeSeats)
  const { lines: groups, membersOf, freeUnits, freeCents } = receipt
  const viewFor = receipt.lineFor
  const openGroup = groups.find((group) => isOneOf(group, openIds))
  const railSeats: RailSeat[] = toRailSeats(receipt.seats, seatOf)
  const mine = mySeatIds.flatMap((id) => receipt.seat(id) ?? [])
  const owedCents = mine.reduce((sum, seat) => sum + seat.owedCents, 0)
  const transferSent =
    mine.some((seat) => seat.sent) || transfers.intent?.delivered === true
  const forOthersStill = paysForOthersStill(
    receipt.seats,
    mySeatIds,
    transfers.intent,
  )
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
    !forOthersStill &&
    owedCents > 0 &&
    mine.every((seat) => seat.remainingCents <= 0)
  const undelivered = useUndelivered(transfers.intent)
  const unknown = transferSent || nothingLeft ? null : undelivered
  const notices = useRef<HTMLDivElement>(null)
  const reduceMotion = useReducedMotion()
  // The server shows this phone only the overpay that goes back to it.
  const moneyBack = moneyBackForPhone(receipt.seats, participantId)
  const hostName = data.hostParticipantId
    ? (labels[data.hostParticipantId] ?? 'Домакинът')
    : 'Домакинът'
  const slipHost = onSlip(hostName)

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
      setLastTap((now) => {
        if (now?.saved !== tap.saved) return now
        return units && { ...now, itemIds: units.map((unit) => unit.itemId) }
      })
    })
  }

  function take(group: ClaimGroup) {
    if (readOnly) return
    if (viewFor(group, actorId).freeUnits.length === 0) {
      setLastTap({
        itemIds: group.itemIds,
        seatId: actorId,
        units: 0,
        saved: null,
      })
      return
    }
    // Shown right away; a refused tap is taken back and says so.
    const saved = actions.take(group.itemIds)
    fly(actorId, group.key)
    remember({ itemIds: group.itemIds, seatId: actorId, units: 1, saved })
  }

  /** „Махни“: what the last tap took, else one Unit this seat has here. */
  function giveBack(group: ClaimGroup, tap: LastTap) {
    setLastTap(null)
    if (tap.saved) {
      void actions.undoTake(tap.saved)
      return
    }
    const { mySoloUnits, mySharedUnits } = viewFor(group, actorId)
    if (mySoloUnits.length > 0) void actions.release(group.itemIds)
    else if (mySharedUnits.length > 0) void actions.leave(mySharedUnits[0].unit)
  }

  /** „Делим“ on the slip: the line's own panel, which scrolls into view. */
  function openPanel(group: ClaimGroup) {
    setOpenIds(group.itemIds)
    const line = `[data-line="${CSS.escape(group.key)}"]`
    document
      .querySelector<HTMLElement>(`${line} [aria-expanded]`)
      ?.focus({ preventScroll: true })
    // Open already: nothing grows, so nothing else brings it back in view.
    if (openGroup === group) {
      document.querySelector(line)?.scrollIntoView({ block: 'nearest' })
    }
  }

  /** To what the slip's one line about the payment is about. */
  function showNotices() {
    notices.current?.focus({ preventScroll: true })
    notices.current?.scrollIntoView({
      block: 'start',
      behavior: reduceMotion ? 'auto' : 'smooth',
    })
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
        remember({ itemIds: group.itemIds, seatId: actorId, units, saved })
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
  const friendText =
    pendingCover && friend
      ? `${formatCoveredGuestBanner(onSlip(pendingCover.payerName), friend.paysCents)}. ${
          friend.leftCents > 0
            ? PAY_COPY.notInFriends(formatEur(friend.leftCents), slipHost)
            : COMBINED_PAYMENT_MESSAGES.coveredGuestHint
        }`
      : null
  let news: string | null = null
  if (rejected) news = CLAIM_COPY.notSeen(slipHost)
  else if (unknown) news = CLAIM_COPY.notKnown(slipHost)
  else if (transfers.lost.length > 0) news = CLAIM_COPY.paymentNews
  /** What the slip says about the line tapped last. */
  const lastGroup =
    lastTap && !readOnly && lastTap.seatId === actorId
      ? groups.find((group) => {
          if (!isOneOf(group, lastTap.itemIds)) return false
          // Gone since, by another phone: then it says nothing.
          const view = viewFor(group, actorId)
          return (
            view.myUnitCount > 0 ||
            (lastTap.units === 0 && view.freeUnits.length === 0)
          )
        })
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
          <div
            ref={notices}
            tabIndex={-1}
            role="group"
            aria-label="За плащането ти"
            className="mb-3 space-y-2 outline-none empty:hidden"
          >
            {unknown ? (
              <UndeliveredNotice
                intent={unknown}
                retry={transfers.retry}
                hostName={hostName}
              />
            ) : null}
            <LostPaymentNotices
              payments={transfers}
              closed={readOnly}
              hostName={hostName}
            />
            {rejected ? (
              <TransferRejectedNotice rejected={rejected} hostName={hostName} />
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
                  {couldRename && !readOnly ? (
                    <button
                      type="button"
                      className={cn(
                        '-my-2 min-h-11 text-ink-muted underline decoration-dotted decoration-2 underline-offset-4',
                        !canRename && 'invisible',
                      )}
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
                    key={group.itemIds[0]}
                    group={group}
                    membersOf={membersOf}
                    mode={readOnly ? 'readonly' : 'claim'}
                    highlightIds={mySeatIds}
                    countIds={[actorId]}
                    countFor={claimingFor ?? undefined}
                    open={openGroup === group}
                    tapLabel={claimingFor ? `За ${claimingFor}` : 'Мое'}
                    onTap={() => take(group)}
                    onMore={() =>
                      setOpenIds(openGroup === group ? [] : group.itemIds)
                    }
                    after={
                      readOnly ? null : (
                        <>
                          <AnimatePresence initial={false}>
                            {openGroup === group ? (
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
                                onClose={() => setOpenIds([])}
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
              {/* Always a row: the page must not get shorter under a tap. */}
              {readOnly || groups.length === 0 ? null : (
                <LeaderRow
                  className="text-ink-muted"
                  label={
                    // On one row, whatever the sum beside it.
                    <span className="block truncate">
                      {freeUnits > 0
                        ? freeUnitsWord(freeUnits)
                        : CLAIM_COPY.allTaken}
                    </span>
                  }
                  value={
                    freeUnits > 0
                      ? `${freeUnits} бр., ${formatEur(freeCents)}`
                      : null
                  }
                />
              )}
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
              forOthersStill={forOthersStill}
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
              friendText={friendText}
              besideFriendCents={friend ? friend.leftCents : null}
              news={news}
              onNews={showNotices}
              last={
                lastTap && lastGroup ? (
                  <LastTaken
                    group={lastGroup}
                    tap={lastTap}
                    unitCount={viewFor(lastGroup, actorId).myUnitCount}
                    heldBy={[
                      ...new Set(lastGroup.units.flatMap(membersOf)),
                    ].map((id) =>
                      id === participantId ? 'теб' : (labels[id] ?? 'друг'),
                    )}
                    claimingFor={claimingFor}
                    onGiveBack={() => giveBack(lastGroup, lastTap)}
                    onShare={() => openPanel(lastGroup)}
                  />
                ) : null
              }
              // Red asks for money: not while it is marked, somebody else
              // pays, or a notice above says it may have been sent already.
              quiet={
                marked ||
                friend !== null ||
                mySeatIds.some((id) => data.waitingTransferSeatIds.includes(id))
              }
              doubtful={transfers.lost.length > 0 || rejected !== null}
              moneyBack={moneyBackText(
                moneyBack.overpaid,
                moneyBack.returnedCents,
                slipHost,
              )}
              hostName={slipHost}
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
 * On the slip: the dish tapped last, the way back if the tap was a mistake and
 * „Делим“. A tap that found nothing free says why. Never on the receipt: what
 * opens there would move the next line from under the finger.
 */
function LastTaken({
  group,
  tap,
  unitCount,
  heldBy,
  claimingFor,
  onGiveBack,
  onShare,
}: {
  group: ClaimGroup
  tap: LastTap
  /** Units of this dish the seat marked for has now. */
  unitCount: number
  /** Everyone on this line, „теб“ for the Guest. */
  heldBy: string[]
  claimingFor: string | null
  onGiveBack: () => void
  onShare: () => void
}) {
  const says =
    unitCount === 0
      ? CLAIM_COPY.takenBy(joinLabels(heldBy))
      : tap.units > 0
        ? CLAIM_COPY.took(tap.units, unitCount, claimingFor)
        : CLAIM_COPY.alreadyTaken(group.units.length, claimingFor)
  return (
    <>
      <p role="status" className="min-w-0 flex-1 leading-tight">
        <span className="block truncate text-[13px] font-semibold text-ink">
          {group.name}
        </span>
        <span className="line-clamp-2 text-[11px] text-ink-muted">{says}</span>
      </p>
      {unitCount > 0 ? (
        <Button
          type="button"
          variant="outline"
          className="shrink-0 px-3.5"
          aria-label={`${CLAIM_COPY.giveBack(tap.units)}: ${group.name}`}
          onClick={onGiveBack}
        >
          {CLAIM_COPY.giveBack(tap.units)}
        </Button>
      ) : null}
      <Button
        type="button"
        variant="outline"
        className="shrink-0 px-3.5"
        aria-label={`${CLAIM_COPY.share}: ${group.name}`}
        onClick={onShare}
      >
        {CLAIM_COPY.share}
      </Button>
    </>
  )
}

/**
 * The Guest's own slip: the dish tapped last, one place for words, and one
 * button on to the Pay step. Every row has its place from the start, so the
 * slip is as tall before the first take as after it and never covers a line
 * the Guest is about to tap.
 */
function MySlip({
  participantId,
  mySeatIds,
  seats,
  activeId,
  onActive,
  last,
  waits,
  forOthersStill,
  waitingCents,
  notInTransferCents,
  cash,
  paidForIds,
  friendText,
  besideFriendCents,
  news,
  onNews,
  quiet,
  doubtful,
  moneyBack,
  hostName,
  readOnly,
  coverLabel,
  onCover,
  onPay,
  slow,
}: {
  participantId: string
  mySeatIds: string[]
  /** This phone's seats on the receipt: Share and what is left. */
  seats: LiveReceiptSeat[]
  activeId: string
  onActive: (id: string) => void
  /** The dish tapped last (`LastTaken`). */
  last: ReactNode
  /** The payment waits for the Host. */
  waits: boolean
  /** It is for somebody else too, and the Host does not have it yet. */
  forOthersStill: boolean
  /** The payment this phone marked, once it has marked one. */
  waitingCents: number | null
  /** Taken after it was sent. */
  notInTransferCents: number
  cash: boolean
  /** Whom the marked payment is for, this phone's Guest first. */
  paidForIds: string[]
  /** A friend pays for this Guest, and what that leaves. */
  friendText: string | null
  /** What is left for this phone to pay beside it; null without a friend. */
  besideFriendCents: number | null
  /** A notice at the top of the page, which may be off the screen. */
  news: string | null
  onNews: () => void
  /** There is a payment to look at, and none to make. */
  quiet: boolean
  /** A notice above says the money may have gone already: no red button. */
  doubtful: boolean
  /** Money paid above the Share, or given back; empty when none. */
  moneyBack: string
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
  const lastRow = useRef<HTMLDivElement>(null)
  // „Махни“ takes itself away: the focus stays where it was.
  const hadLast = useRef(false)
  useEffect(() => {
    if (hadLast.current && !last && document.activeElement === document.body) {
      lastRow.current?.focus({ preventScroll: true })
    }
    hadLast.current = last !== null
  }, [last])
  const owed = seats.reduce((sum, seat) => sum + seat.owedCents, 0)
  const remaining = seats.reduce((sum, seat) => sum + seat.remainingCents, 0)
  const nameOf = (id: string) =>
    id === participantId ? 'теб' : (seatOf(id)?.label ?? 'друг')
  const settled =
    remaining === 0 && (owed > 0 || moneyBack !== '') && !forOthersStill
  const look = settled || quiet || readOnly
  const nothingYet = owed === 0 && !look
  const cents =
    (!settled && waitingCents) ||
    (settled || readOnly ? owed : (besideFriendCents ?? remaining))

  /** One place, so only what matters most now. */
  let words: string | null = null
  if (slow) words = 'Още се записва. Не затваряй страницата.'
  else if (moneyBack) words = moneyBack
  else if (settled || readOnly) words = null
  else if (friendText) words = friendText
  else if (waits && notInTransferCents > 0) {
    words = PAY_COPY.notInIt(formatEur(notInTransferCents), cash)
  } else if (waitingCents !== null && paidForIds.length > 1) {
    words = `За ${joinLabels(paidForIds.map(nameOf))}.`
  } else if (waits) {
    words = (cash ? PAY_COPY.cashWaiting : PAY_COPY.waiting)(hostName)
  } else if (remaining < owed) {
    words = CLAIM_COPY.partlyPaid(formatEur(owed - remaining), formatEur(owed))
  }
  const moreHint =
    owed > 0 && !settled && !readOnly ? CLAIM_COPY.giveBackHow : null
  /** No button yet: what there is stands in the middle of the slip. */
  const empty = nothingYet && !last && !news && !words
  const stamp = settled ? 'Платено' : waits ? 'Чака' : null

  return (
    <div
      data-testid="claim-dock"
      className="paper relative rounded-t-[22px] bg-paper px-4 pt-1.5 pb-[max(12px,env(safe-area-inset-bottom))] shadow-[0_-10px_24px_-14px_var(--paper-shadow)] after:absolute after:inset-x-0 after:top-full after:h-16 after:bg-paper md:rounded-[22px] md:pb-4 md:after:hidden"
    >
      {/* As long as a line can be tapped, it says for whom. */}
      {mySeatIds.length > 1 && !readOnly ? (
        <div
          className="flex flex-wrap items-center gap-x-1 border-b border-rule pb-1"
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
      {readOnly ? null : (
        <div
          ref={lastRow}
          tabIndex={-1}
          className={cn(
            'flex h-12 items-center gap-1.5 outline-none',
            empty && 'translate-y-5',
          )}
          data-testid="last-taken"
        >
          {last ?? (
            <p className="text-[12px] text-ink-muted">
              {nothingYet ? CLAIM_COPY.empty : CLAIM_COPY.more}
            </p>
          )}
        </div>
      )}
      <div
        className={cn(
          'flex min-h-11 items-center justify-between gap-x-3',
          empty && 'translate-y-5',
        )}
      >
        {news ? (
          <button
            type="button"
            onClick={onNews}
            className="min-h-11 min-w-0 flex-1 text-left text-[12px] leading-[14px] font-semibold"
          >
            <span className="line-clamp-3 pb-1">
              {news}{' '}
              <span className="underline decoration-dotted decoration-2 underline-offset-2">
                {CLAIM_COPY.see}
              </span>
            </span>
          </button>
        ) : (
          <p
            role="status"
            className="line-clamp-3 min-w-0 flex-1 text-[11px] leading-[14px] text-ink"
          >
            {words ?? moreHint}
          </p>
        )}
        {stamp ? (
          <Stamp
            key={stamp}
            kind={settled ? undefined : 'wait'}
            className="shrink-0 text-[13px]"
          >
            {stamp}
          </Stamp>
        ) : coverLabel ? (
          <button
            type="button"
            onClick={onCover}
            className={cn(
              'min-h-11 text-right text-[12px] leading-tight font-semibold underline decoration-dotted decoration-2 underline-offset-4',
              news || words ? 'max-w-28 shrink-0' : 'shrink-0',
            )}
          >
            {coverLabel}
          </button>
        ) : null}
      </div>
      <div className="mt-1 min-h-12">
        {nothingYet ? null : (
          <Button
            type="button"
            size="lg"
            variant={look || doubtful ? 'outline' : 'default'}
            className="w-full text-[15px]"
            onClick={onPay}
          >
            <span>
              {readOnly
                ? CLAIM_COPY.breakdown
                : look
                  ? CLAIM_COPY.seePayment
                  : CLAIM_COPY.toPay}
              {/* A friend pays for all of it: no sum is mine. */}
              {cents === 0 && besideFriendCents === 0 ? null : (
                <>
                  {' · '}
                  <span data-testid="claim-pay-bar-amount">
                    {formatEur(cents)}
                  </span>
                </>
              )}
            </span>
          </Button>
        )}
      </div>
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
