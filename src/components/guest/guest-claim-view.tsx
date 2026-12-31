import { useNavigate } from '@tanstack/react-router'
import { useMutation } from 'convex/react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ScissorsIcon, UserPlusIcon } from 'lucide-react'
import type { FormEvent, ReactNode, Ref } from 'react'
import { CombinedCoverNotice } from '#/components/bills/combined-cover-notice.tsx'
import {
  OverpaidNote,
  ReturnedNote,
  LostPaymentNotices,
  TransferRejectedNotice,
  UndeliveredNotice,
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
  UndoButton,
  toRailSeats,
  useUndo,
} from '#/components/receipt/table.tsx'
import type { RailSeat, UndoEntry } from '#/components/receipt/table.tsx'
import { Timeline } from '#/components/receipt/timeline.tsx'
import { Button } from '#/components/ui/button.tsx'
import { Input } from '#/components/ui/input.tsx'
import { useBillActivity } from '#/hooks/use-bill-activity.ts'
import { useClaimActions } from '#/hooks/use-claim-actions.ts'
import { useDockInset } from '#/hooks/use-dock-inset.ts'
import { useFlashError } from '#/hooks/use-flash-error.ts'
import type { GuestTransfers } from '#/hooks/use-guest-transfers.ts'
import { useHostRenameToast } from '#/hooks/use-host-rename-toast.ts'
import { useGuestLiveReceipt } from '#/hooks/use-guest-live-receipt.ts'
import { buildCoveredSeatCandidates } from '#/lib/covered-seat-candidates.ts'
import { formatEur } from '#/lib/format-currency.ts'
import { joinLabels } from '#/lib/participant-labels.ts'
import { getConvexErrorMessage } from '#/lib/convex-error.ts'
import { DOUBLE_TAP_MS } from '#/lib/double-tap.ts'
import { takenSeats } from '#/lib/guest-flow-session/guest-flow-session.ts'
import { cn } from '#/lib/utils.ts'
import type { ClaimGroup, UnitRef } from '../../../shared/claim-groups.ts'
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
  pendingCover: { payerName: string; coveredAmountCents: number } | null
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
  const [activeId, setActiveId] = useState<string>(participantId)
  const actorId = (
    mySeatIds.includes(activeId as Id<'participants'>)
      ? activeId
      : participantId
  ) as Id<'participants'>
  const [openKey, setOpenKey] = useState<string | null>(null)
  const { lineError, flashError } = useFlashError()
  const [undo, pushUndo, clearUndo] = useUndo()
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
  /** The line last taken from: a fast double tap on it is no complaint. */
  const lastTake = useRef({ key: '', at: 0 })
  const activeIds = useMemo(
    () => (activeSeats ?? []).map((seat) => seat.participantId as string),
    [activeSeats],
  )
  const receipt = useGuestLiveReceipt(data, activeSeats)
  const { lines: groups, membersOf, freeUnits, freeCents } = receipt
  const viewFor = receipt.lineFor
  const railSeats: RailSeat[] = toRailSeats(receipt.seats, seatOf)
  const transferSent =
    mySeatIds.some((id) => receipt.seat(id)?.sent) ||
    transfers.intent?.delivered === true
  // Then what stopped a payment is over, and the slip says „Платено“.
  const nothingLeft =
    mySeatIds.some((id) => (receipt.seat(id)?.owedCents ?? 0) > 0) &&
    mySeatIds.every((id) => (receipt.seat(id)?.remainingCents ?? 0) <= 0)
  // The server shows this phone only the overpay that goes back to it.
  const { overpaidCents, returnedCents, overpaid } = moneyBackForPhone(
    receipt.seats,
    participantId,
  )
  const hostName = data.hostParticipantId
    ? (labels[data.hostParticipantId] ?? 'Домакинът')
    : 'Домакинът'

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

  async function take(group: ClaimGroup) {
    if (readOnly) return
    const view = viewFor(group, actorId)
    if (view.freeUnits.length === 0) {
      // The second tap of a double tap finds the line taken by the first.
      const { key, at } = lastTake.current
      if (key === group.key && Date.now() - at < DOUBLE_TAP_MS) return
      flashError(
        group.key,
        'Всичко от реда е взето. Дели ли с някого? Задръж реда.',
      )
      return
    }
    lastTake.current = { key: group.key, at: Date.now() }
    // Shown right away; a refused tap is taken back and says so.
    const saved = actions.take(group.itemIds)
    fly(actorId, group.key)
    const who =
      actorId === participantId ? 'Взе' : `За ${labels[actorId] ?? 'друг'}:`
    const undoId = pushUndo(`${who} ${group.name}`, () => {
      void actions.undoTake(saved)
    })
    // The toast has the server's reason; here only the undo goes.
    if (!(await saved)) clearUndo(undoId)
  }

  function lineActions(group: ClaimGroup): LineActions {
    // „Отмени“ is for the last tap only: any other change ends it.
    const ending =
      <TArgs extends unknown[], TResult>(act: (...args: TArgs) => TResult) =>
      (...args: TArgs): TResult => {
        clearUndo()
        return act(...args)
      }
    return {
      take: ending(() => actions.take(group.itemIds)),
      takeAll: async () => {
        const free = viewFor(group, actorId).freeUnits.length
        const saved = actions.takeAll(group.itemIds)
        const undoId = pushUndo(`Взе ${free} × ${group.name}`, () => {
          void actions.undoTake(saved)
        })
        if (!(await saved)) clearUndo(undoId)
      },
      release: ending(() => actions.release(group.itemIds)),
      share: ending((withIds, unit) =>
        actions.share(group.itemIds, withIds, unit),
      ),
      join: ending(actions.join),
      leave: ending((unit: UnitRef) => actions.leave(unit)),
    }
  }

  const coveredIds = mySeatIds.filter((id) => id !== participantId)
  const coveredCandidates = buildCoveredSeatCandidates({
    participants: data.participants,
    hostParticipantId: data.hostParticipantId,
    ownParticipantId: participantId,
    takenSeats: takenSeats(activeSeats, participantId),
    labels,
  })

  const meLabel = labels[participantId] ?? 'Участник'

  const slip = (
    <MySlip
      participantId={participantId}
      mySeatIds={mySeatIds}
      activeId={actorId}
      setActiveId={setActiveId}
      seatOf={receipt.seat}
      pending={transferSent}
      marked={transfers.intent !== null}
      overpaidCents={overpaidCents}
      overpaid={overpaid}
      returnedCents={returnedCents}
      hostName={hostName}
      readOnly={readOnly}
      canCover={!readOnly && coveredCandidates.length > 0}
      hasCovered={coveredIds.length > 0}
      onCover={() => setCoveredOpen(true)}
      onTear={() =>
        void navigate({
          to: '/bills/$billId/pay',
          params: { billId },
          search: { t: shareToken },
          state: (prev) => ({ ...prev, fromReceipt: true }),
        })
      }
      undo={undo}
      clearUndo={clearUndo}
      slow={actions.slow}
    />
  )

  return (
    <>
      <BillHeaderSlot>
        <div className="relative">
          <Timeline phase="table" final={readOnly} />
          {!readOnly ? (
            <TransientTicker latest={events[0]} className="lg:hidden" />
          ) : null}
        </div>
      </BillHeaderSlot>

      <div
        className={cn(
          'mx-auto grid w-full max-w-[1180px] items-start gap-6 px-3 pt-2 sm:px-6 md:grid-cols-[minmax(0,1fr)_320px] md:pb-24 lg:grid-cols-[240px_minmax(0,460px)_320px] lg:justify-center lg:gap-10 lg:pt-8',
          // Clear of the pinned slip however tall it is.
          'pb-[calc(var(--dock-height,240px)+24px)]',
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
          {/* On a short phone the lines come first, the table after them. */}
          <div className="mb-2 short:order-last short:mt-3 short:mb-0 lg:hidden">
            <SeatsRail
              seats={railSeats}
              label="Хората на масата"
              meId={participantId}
              liveIds={liveIds}
            />
          </div>
          <div className="mb-3 space-y-2 empty:hidden">
            {transferSent || nothingLeft ? null : (
              <UndeliveredNotice transfers={transfers} hostName={hostName} />
            )}
            <LostPaymentNotices
              payments={transfers}
              closed={readOnly}
              hostName={hostName}
            />
          </div>
          {!readOnly ? (
            <div className="mb-3 empty:hidden">
              <TransferRejectedNotice
                billId={billId}
                sessionToken={sessionToken}
                hostName={hostName}
              />
            </div>
          ) : null}
          {pendingCover ? (
            <div className="mb-3">
              <CombinedCoverNotice
                payerName={pendingCover.payerName}
                coveredAmountCents={pendingCover.coveredAmountCents}
              />
            </div>
          ) : null}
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
                <WhoAmILine
                  meLabel={meLabel}
                  canRename={canRename}
                  onRename={() => setRenaming(true)}
                  onSwitchIdentity={onSwitchIdentity}
                />
              )}
              <p className="text-[12px] leading-relaxed">
                {readOnly
                  ? 'Сметката е приключена. Само преглед.'
                  : 'Докосни ред, за да вземеш бройка. Задръж го за делене и брой.'}
              </p>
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
                    open={openKey === group.key}
                    error={lineError?.key === group.key ? lineError.text : null}
                    tapLabel="Мое"
                    onTap={() => void take(group)}
                    onMore={() =>
                      setOpenKey(openKey === group.key ? null : group.key)
                    }
                    onReleaseUnit={(unit, seatId) => {
                      clearUndo()
                      void actions.leave(unit, seatId)
                    }}
                    after={
                      <AnimatePresence initial={false}>
                        {openKey === group.key && !readOnly ? (
                          <ClaimLineDrawer
                            key={`drawer-${actorId}`}
                            group={group}
                            view={viewFor(group, actorId)}
                            actorId={actorId}
                            title={
                              actorId === participantId
                                ? group.name
                                : `${group.name}, за ${labels[actorId] ?? 'друг'}`
                            }
                            participants={receipt.seatOrder}
                            labels={labels}
                            actions={lineActions(group)}
                            onClose={() => setOpenKey(null)}
                          />
                        ) : null}
                      </AnimatePresence>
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
                  label="Неотбелязани от никого"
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
            className="fixed inset-x-0 bottom-0 z-40 bg-gradient-to-t from-background from-60% to-transparent pt-2 after:absolute after:inset-x-0 after:top-full after:h-16 after:bg-background md:static md:z-auto md:bg-none md:pt-0 md:after:hidden"
          >
            {slip}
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
      />
    </>
  )
}

/** The guest's own tear-off slip: running total, covered seats, tear to pay. */
function MySlip({
  participantId,
  mySeatIds,
  activeId,
  setActiveId,
  seatOf: moneyOf,
  pending,
  marked,
  overpaidCents,
  overpaid,
  returnedCents,
  hostName,
  readOnly,
  canCover,
  hasCovered,
  onCover,
  onTear,
  undo,
  clearUndo,
  slow,
}: {
  participantId: string
  mySeatIds: string[]
  activeId: string
  setActiveId: (id: string) => void
  /** Each of this phone's seats on the receipt: Share, what is left, Units. */
  seatOf: (id: string) => LiveReceiptSeat | undefined
  /** The payment waits for the Host. */
  pending: boolean
  /** The Guest marked a payment; the Host may not know of it yet. */
  marked: boolean
  /** Paid above the Share; the Host owes it back to this phone. */
  overpaidCents: number
  /** The same, per seat it was paid on. */
  overpaid: readonly PhoneOverpay[]
  /** Overpay the Host already gave back to this phone. */
  returnedCents: number
  hostName: string
  readOnly: boolean
  canCover: boolean
  hasCovered: boolean
  onCover: () => void
  onTear: () => void
  undo: UndoEntry | null
  clearUndo: () => void
  /** A tap is still on its way to the server. */
  slow: boolean
}) {
  const reduce = useReducedMotion()
  const seatOf = useSeatLookup()
  const [tearing, setTearing] = useState(false)
  const sum = (pick: (seat: LiveReceiptSeat) => number) =>
    mySeatIds.reduce((total, id) => {
      const seat = moneyOf(id)
      return seat ? total + pick(seat) : total
    }, 0)
  const owed = sum((seat) => seat.owedCents)
  const remaining = sum((seat) => seat.remainingCents)
  const units = sum((seat) => seat.unitCount)
  const moneyMoved = overpaidCents > 0 || returnedCents > 0
  const settled = remaining === 0 && (owed > 0 || moneyMoved)
  const nothingYet = owed === 0 && !moneyMoved
  const anyPaid = remaining < owed && remaining > 0
  const activeSeat = seatOf(activeId)
  const amount = anyPaid ? remaining : owed
  // Before the first tap there is nothing to tear off: the slip stays one
  // row high and leaves the lines in view.
  const compact = nothingYet && !readOnly
  const coverButton = canCover ? (
    <Button
      type="button"
      variant="outline"
      className="size-12 shrink-0 px-0"
      onClick={onCover}
      aria-label={hasCovered ? 'Промени за кого плащаш' : 'Плащам и за някого'}
    >
      <UserPlusIcon className="size-4" strokeWidth={1.75} aria-hidden />
    </Button>
  ) : null

  function tear() {
    if (reduce) {
      onTear()
      return
    }
    setTearing(true)
  }

  return (
    <div className="space-y-2 px-3 pb-[max(10px,env(safe-area-inset-bottom))] md:px-0 md:pb-0">
      <motion.div
        animate={
          tearing
            ? { y: -40, x: 24, rotate: -6, opacity: 0 }
            : { y: 0, x: 0, rotate: 0, opacity: 1 }
        }
        transition={
          tearing
            ? { duration: 0.45, ease: [0.5, 0, 0.7, 0.4] }
            : { duration: 0 }
        }
        onAnimationComplete={() => {
          if (tearing) {
            setTearing(false)
            onTear()
          }
        }}
        className="paper-shadow origin-top-left"
      >
        <div className="paper slip px-4 pb-4 md:pb-5">
          <div
            className="perf -mx-4 mb-1 flex items-center justify-center"
            aria-hidden
          >
            <ScissorsIcon
              className="relative z-10 size-3.5 -translate-y-px bg-paper px-0.5 text-ink-muted"
              strokeWidth={1.75}
            />
          </div>
          {mySeatIds.length > 1 ? (
            <div
              className="mb-2 flex flex-wrap items-center gap-1.5"
              role="group"
              aria-label="Отбелязваш за"
            >
              <span className="text-[11px] text-ink-muted">Отбелязвам за</span>
              {mySeatIds.map((id) => {
                const seat = seatOf(id)
                if (!seat) return null
                return (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={activeId === id}
                    onClick={() => setActiveId(id)}
                    className={cn(
                      'flex min-h-11 items-center gap-1 rounded-full py-1 pr-2.5 pl-1 text-[12px]',
                      activeId === id
                        ? 'bg-ink font-semibold text-paper'
                        : 'hover:bg-paper-2',
                    )}
                  >
                    <SeatAvatar seat={seat} size="xs" />
                    {id === participantId ? 'мен' : seat.label}
                  </button>
                )
              })}
            </div>
          ) : null}
          {/* A long amount keeps its €: what stands beside it wraps under. */}
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 min-[360px]:gap-x-3">
            {activeSeat ? (
              <span data-seat-src={activeId} className="inline-flex">
                <SeatAvatar seat={activeSeat} size="md" />
              </span>
            ) : null}
            <div className="min-w-min flex-1 leading-tight">
              <span className="block text-[11px] text-ink-muted">
                {mySeatIds.length > 1
                  ? `Общо за ${joinLabels(mySeatIds.map((id) => seatOf(id)?.label ?? 'друг'))}`
                  : anyPaid
                    ? 'Остатък'
                    : 'Твоят дял'}
                , {units} бр.
              </span>
              <motion.span
                key={amount}
                initial={{ y: -6, opacity: 0.4 }}
                animate={{ y: 0, opacity: 1 }}
                className="block font-display text-[26px] font-bold"
                data-testid="claim-pay-bar-amount"
              >
                {formatEur(amount)}
              </motion.span>
            </div>
            {undo ? (
              <UndoButton
                entry={undo}
                onDone={clearUndo}
                className="ml-auto max-w-fit grow basis-24"
              />
            ) : settled || pending ? (
              <div className="relative ml-auto">
                <AnimatePresence initial={false}>
                  {settled ? (
                    <Stamp key="paid" className="text-[14px]">
                      Платено
                    </Stamp>
                  ) : (
                    <Stamp key="wait" kind="wait" className="text-[13px]">
                      Чака
                    </Stamp>
                  )}
                </AnimatePresence>
              </div>
            ) : null}
            {compact ? coverButton : null}
          </div>
          {slow ? (
            <p role="status" className="mt-1.5 text-[11px] text-ink-muted">
              Още се записва. Не затваряй страницата.
            </p>
          ) : null}
          {overpaidCents > 0 ? (
            <OverpaidNote items={overpaid} hostName={hostName} />
          ) : null}
          {returnedCents > 0 ? (
            <ReturnedNote cents={returnedCents} hostName={hostName} />
          ) : null}
          {compact ? null : (
            <div className="mt-3 flex items-center gap-2">
              {coverButton}
              <Button
                type="button"
                size="lg"
                // Red asks for money: not when it is paid or marked.
                variant={settled || pending || marked ? 'outline' : 'default'}
                className="min-w-0 flex-1"
                onClick={tear}
              >
                <ScissorsIcon
                  className="size-4"
                  strokeWidth={1.75}
                  aria-hidden
                />
                {readOnly
                  ? 'Разбивка'
                  : settled || pending || marked
                    ? 'Виж плащането'
                    : 'Откъсни и плати'}
              </Button>
            </div>
          )}
        </div>
      </motion.div>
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

/**
 * „Ти си Ани · Поправи името · Не съм Ани“. Every part carries a „·“ before
 * it; the one starting a line sits in the clipped margin, so a wrap never
 * leaves a „·“ dangling. When „Не съм …“ would start a line of its own (a long
 * name), it says „Това не съм аз“ instead.
 */
function WhoAmILine({
  meLabel,
  canRename,
  onRename,
  onSwitchIdentity,
}: {
  meLabel: string
  canRename: boolean
  onRename: () => void
  onSwitchIdentity: () => void
}) {
  const wrapRef = useRef<HTMLDivElement>(null)
  const firstRef = useRef<HTMLSpanElement>(null)
  const lastRef = useRef<HTMLSpanElement>(null)
  const [short, setShort] = useState(false)
  const [width, setWidth] = useState(0)

  useEffect(() => {
    const wrap = wrapRef.current
    if (!wrap || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(([entry]) => {
      setWidth(Math.round(entry.contentRect.width))
    })
    observer.observe(wrap)
    return () => observer.disconnect()
  }, [])
  // A new name or width: measure the long wording again.
  useLayoutEffect(() => {
    setShort(false)
  }, [meLabel, canRename, width])
  useLayoutEffect(() => {
    if (short || !firstRef.current || !lastRef.current) return
    if (lastRef.current.offsetTop > firstRef.current.offsetTop) setShort(true)
  })

  return (
    <div
      ref={wrapRef}
      className="mt-2 overflow-hidden text-[12px] text-ink-muted"
    >
      <p className="-ml-4 flex flex-wrap items-center">
        <HeaderPart ref={firstRef} text>
          Ти си <b className="text-ink">{meLabel}</b>
        </HeaderPart>
        {canRename ? (
          <HeaderPart>
            <button
              type="button"
              className="min-h-11 underline decoration-dotted decoration-2 underline-offset-4"
              onClick={onRename}
            >
              Поправи името
            </button>
          </HeaderPart>
        ) : null}
        <HeaderPart ref={lastRef}>
          <button
            type="button"
            className="min-h-11 underline decoration-dotted decoration-2 underline-offset-4"
            onClick={onSwitchIdentity}
          >
            {short ? 'Това не съм аз' : `Не съм ${meLabel}`}
          </button>
        </HeaderPart>
      </p>
    </div>
  )
}

/**
 * One part of the „Ти си …“ line, with the „·“ that separates it. Buttons get
 * a full tap height; plain `text` does not, so a long name on a line of its
 * own sits right above the buttons, without an empty line between.
 */
function HeaderPart({
  children,
  ref,
  text = false,
}: {
  children: ReactNode
  ref?: Ref<HTMLSpanElement>
  text?: boolean
}) {
  return (
    <span
      ref={ref}
      className={cn('relative flex items-center pl-4', !text && 'min-h-11')}
    >
      <span aria-hidden className="absolute left-[5px]">
        ·
      </span>
      <span>{children}</span>
    </span>
  )
}
