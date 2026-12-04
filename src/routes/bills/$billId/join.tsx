import { createFileRoute } from '@tanstack/react-router'
import { PlusIcon, XIcon } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { withReducedMotion } from '#/components/motion-root.tsx'
import { BillHeaderSlot } from '#/components/layout/bill-header-title.tsx'
import { ClaimLine } from '#/components/receipt/claim-line.tsx'
import {
  Receipt,
  ReceiptHeader,
  RestaurantTitle,
  Rule,
} from '#/components/receipt/paper.tsx'
import { ReceiptLoading } from '#/components/receipt/receipt-states.tsx'
import {
  SeatAvatar,
  SeatsProvider,
  useSeatLookup,
} from '#/components/receipt/seats.tsx'
import { Timeline } from '#/components/receipt/timeline.tsx'
import { InvalidLinkMessage } from '#/components/guest/invalid-link-message.tsx'
import { Button } from '#/components/ui/button.tsx'
import { Input } from '#/components/ui/input.tsx'
import { QueryErrorBoundary } from '#/components/ui/query-error-boundary.tsx'
import { looksLikeConvexId } from '#/lib/convex-id.ts'
import { useGuestJoinFlow } from '#/hooks/use-guest-join-flow.ts'
import { takenSeatLabel } from '#/lib/covered-seat-candidates.ts'
import { buildParticipantLabels } from '#/lib/participant-labels.ts'
import { cn } from '#/lib/utils.ts'
import {
  groupClaimItems,
  indexUnitMembers,
  unitKey,
} from '../../../../shared/claim-groups.ts'
import { GUEST_FLOW_MESSAGES } from '../../../../shared/guest-flow-messages.ts'
import { buildJoinShareHead } from '#/lib/site-meta.ts'
import { joinableParticipants } from '../../../../shared/joinable-participants.ts'
import {
  findSeatNamed,
  parseParticipantName,
} from '../../../../shared/participant-schema.ts'
import { PERSON_NAME_MAX } from '../../../../shared/validation/constants.ts'
import type { Id } from '../../../../convex/_generated/dataModel'

export const Route = createFileRoute('/bills/$billId/join')({
  head: ({ params }) => buildJoinShareHead(params.billId),
  validateSearch: (search: Record<string, unknown>) => ({
    t: typeof search.t === 'string' ? search.t : '',
  }),
  component: withReducedMotion(BillJoinPage),
})

function BillJoinPage() {
  const { billId: billIdParam } = Route.useParams()
  const { t: shareToken } = Route.useSearch()
  const billId = billIdParam as Id<'bills'>

  if (!shareToken) {
    return <InvalidLinkMessage message={GUEST_FLOW_MESSAGES.invalidJoinLink} />
  }
  // A mangled link: answer here rather than send it to every query.
  if (!looksLikeConvexId(billIdParam)) return <InvalidLinkMessage />

  return (
    <QueryErrorBoundary resetKey={`${billId}:${shareToken}`}>
      <BillJoinContent billId={billId} shareToken={shareToken} />
    </QueryErrorBoundary>
  )
}

function BillJoinContent({
  billId,
  shareToken,
}: {
  billId: Id<'bills'>
  shareToken: string
}) {
  const { gate, data, takenSeats, joining, join, addSelf, isOwnPendingName } =
    useGuestJoinFlow(billId, shareToken)
  /** „Няма ме“ is open. Stays open once shown, whatever the list does. */
  const [addOpen, setAddOpen] = useState(false)
  const joinableCount = data
    ? joinableParticipants(data.participants, data.hostParticipantId).length
    : 0
  // Nobody to pick yet: ask for the name straight away. Latched, so the first
  // Guest's seat appearing never takes the field from someone mid-name.
  const nameFirst =
    data !== undefined &&
    data.bill.status !== 'final' &&
    data.bill.guestsMayAdd &&
    joinableCount === 0
  useEffect(() => {
    if (nameFirst) setAddOpen(true)
  }, [nameFirst])

  if (gate === 'loading' || !data) {
    return <ReceiptLoading />
  }

  const { bill, participants, hostParticipantId } = data
  const labels = buildParticipantLabels(participants)
  const joinable = [
    ...joinableParticipants(participants, hostParticipantId),
  ].sort((a, b) => a.sortOrder - b.sortOrder)
  const hostName = hostParticipantId
    ? (labels[hostParticipantId] ?? 'Домакинът')
    : 'Домакинът'
  const isFinal = bill.status === 'final'
  const canAddSelf = !isFinal && bill.guestsMayAdd
  // One field, mounted in one place: seats arriving or adding being switched
  // off keep the Guest's half-typed name.
  const formOpen = !isFinal && (addOpen || nameFirst)
  const groups = groupClaimItems(
    data.items.map((item) => ({
      id: item._id,
      name: item.name,
      unitPriceCents: item.unitPriceCents,
      quantity: item.quantity,
      sortOrder: item.sortOrder,
    })),
  )
  const membersByUnit = indexUnitMembers(data.assignments)

  return (
    <SeatsProvider
      participants={participants}
      hostParticipantId={hostParticipantId}
    >
      <BillHeaderSlot>
        <Timeline phase={isFinal ? 'settle' : 'table'} final={isFinal} />
      </BillHeaderSlot>
      <div className="mx-auto w-full max-w-[480px] px-3 pt-4 pb-24 sm:pt-10">
        <Receipt>
          <ReceiptHeader
            date={bill.date}
            right={`Маса на ${hostName}`}
            title={<RestaurantTitle name={bill.restaurantName} />}
          >
            {isFinal ? (
              <p className="mt-2 text-[12px] leading-relaxed text-ink-muted">
                Сметката е приключена. Избери името си, за да видиш разбивката.
              </p>
            ) : null}
          </ReceiptHeader>
          <Rule />
          <section aria-labelledby="join-who">
            <h2 id="join-who" className="font-display text-[20px] font-bold">
              {formOpen && joinable.length === 0
                ? 'Как се казваш?'
                : 'Кой си ти?'}
            </h2>
            {joinable.length > 0 ? (
              <ul className="mt-4 grid grid-cols-3 gap-2">
                {joinable.map((participant) => (
                  <JoinSeatTile
                    key={participant._id}
                    participantId={participant._id}
                    takenLabel={
                      takenSeats.has(participant._id)
                        ? takenSeatLabel(
                            takenSeats.get(participant._id) ?? null,
                            labels,
                          )
                        : null
                    }
                    disabled={joining}
                    onPick={() => void join(participant._id)}
                  />
                ))}
                {formOpen ? null : canAddSelf ? (
                  <li>
                    <NotListedButton onClick={() => setAddOpen(true)} />
                  </li>
                ) : !isFinal ? (
                  <NotListedTile hostName={hostName} />
                ) : null}
              </ul>
            ) : !formOpen && !isFinal ? (
              <p className="mt-3 text-[12px] leading-relaxed">
                {hostName} още не е добавил хората на масата. Страницата ще се
                обнови сама.
              </p>
            ) : null}
            {formOpen ? (
              <div
                className={cn(
                  joinable.length > 0
                    ? 'mt-2 border-l-[3px] border-ink bg-paper-2 p-3'
                    : 'mt-3',
                )}
              >
                <div className="flex items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <AddSelfForm
                      participants={participants}
                      hostParticipantId={hostParticipantId}
                      labels={labels}
                      takenSeats={takenSeats}
                      joining={joining}
                      addingOff={!bill.guestsMayAdd}
                      isOwnPendingName={isOwnPendingName}
                      onAdd={addSelf}
                      onPick={(participantId) => void join(participantId)}
                    />
                  </div>
                  {joinable.length > 0 ? (
                    <button
                      type="button"
                      aria-label="Затвори"
                      className="grid size-11 shrink-0 place-items-center rounded-full text-ink-muted hover:bg-paper"
                      onClick={() => setAddOpen(false)}
                    >
                      <XIcon className="size-4" aria-hidden />
                    </button>
                  ) : null}
                </div>
              </div>
            ) : null}
          </section>
          {groups.length > 0 ? (
            <>
              <Rule />
              <div
                aria-hidden
                className="pointer-events-none opacity-45 select-none"
              >
                <ul>
                  {groups.slice(0, 5).map((group) => (
                    <ClaimLine
                      key={group.key}
                      group={group}
                      mode="readonly"
                      membersOf={(unit) =>
                        membersByUnit.get(unitKey(unit)) ?? []
                      }
                    />
                  ))}
                </ul>
                {groups.length > 5 ? (
                  <p className="pt-1 text-center text-[11px]">
                    и още {groups.length - 5} реда
                  </p>
                ) : null}
              </div>
            </>
          ) : null}
        </Receipt>
      </div>
    </SeatsProvider>
  )
}

function JoinSeatTile({
  participantId,
  takenLabel,
  disabled,
  onPick,
}: {
  participantId: string
  takenLabel: string | null
  disabled: boolean
  onPick: () => void
}) {
  const seat = useSeatLookup()(participantId)
  if (!seat) return null
  const taken = takenLabel !== null
  return (
    <li>
      <button
        type="button"
        disabled={taken || disabled}
        onClick={onPick}
        className={cn(
          'flex min-h-[104px] w-full flex-col items-center justify-center gap-1.5 rounded-2xl border-2 px-1 py-2 transition-colors',
          taken
            ? 'border-transparent'
            : 'border-ink hover:bg-paper-2 active:scale-[0.98]',
        )}
        aria-label={taken ? `${seat.label}, ${takenLabel}` : seat.label}
      >
        <SeatAvatar
          seat={seat}
          size="lg"
          className={cn(taken && 'opacity-40 grayscale')}
        />
        <span
          className={cn(
            'max-w-full truncate px-1 text-[13px] font-semibold',
            taken && 'text-ink-muted',
          )}
        >
          {seat.label}
        </span>
        {takenLabel ? (
          <span className="max-w-full truncate px-1 text-[10px] tracking-wide text-ink-muted uppercase">
            {takenLabel}
          </span>
        ) : null}
      </button>
    </li>
  )
}

function NotListedButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex min-h-[104px] w-full flex-col items-center justify-center gap-1.5 rounded-2xl border-2 border-dashed border-ink-muted px-1 py-2 hover:border-solid hover:border-ink"
    >
      <span className="grid size-14 place-items-center rounded-full border-2 border-dashed border-current">
        <PlusIcon className="size-6" strokeWidth={1.75} aria-hidden />
      </span>
      <span className="text-[13px] font-semibold">Няма ме</span>
    </button>
  )
}

/**
 * The Guest types their name and goes straight to claiming. A name already on
 * the bill asks „Ти ли си Иван?“ when that seat is free; otherwise it asks for
 * a letter to tell them apart. Every tap ends in a page change or a message.
 */
function AddSelfForm({
  participants,
  hostParticipantId,
  labels,
  takenSeats,
  joining,
  addingOff,
  isOwnPendingName,
  onAdd,
  onPick,
}: {
  participants: Array<{ _id: Id<'participants'>; name: string }>
  hostParticipantId: Id<'participants'> | undefined
  labels: Record<string, string>
  takenSeats: Map<string, string | null>
  joining: boolean
  /** The Host switched adding off: keep the name, say why it cannot go in. */
  addingOff: boolean
  isOwnPendingName: (name: string) => boolean
  onAdd: (
    name: string,
  ) => Promise<{ sameName: Id<'participants'> | null } | null>
  onPick: (participantId: Id<'participants'>) => void
}) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [name, setName] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [offer, setOffer] = useState<Id<'participants'> | null>(null)

  function askForLetter(message: string) {
    setOffer(null)
    setError(message)
    window.requestAnimationFrame(() => inputRef.current?.focus())
  }

  // The offered seat went to another phone (or away) while the Guest looked.
  const offerGone =
    offer !== null &&
    (takenSeats.has(offer) || !participants.some((p) => p._id === offer))
  useEffect(() => {
    if (!offer || !offerGone) return
    askForLetter(justTakenHint(labels[offer] ?? displayName(name)))
  }, [offer, offerGone])

  function sameName(seatId: Id<'participants'> | null, typed: string) {
    const free =
      seatId !== null && seatId !== hostParticipantId && !takenSeats.has(seatId)
    if (free) {
      setError(null)
      setOffer(seatId)
      return
    }
    askForLetter(addLetterHint(typed))
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (addingOff) {
      setError(GUEST_FLOW_MESSAGES.guestsMayNotAdd)
      return
    }
    const parsed = parseParticipantName(name)
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? 'Невалидно име')
      inputRef.current?.focus()
      return
    }
    // The list is live, so most clashes are caught before asking the server —
    // except a seat this phone may have made already (its answer got lost).
    const onBill = findSeatNamed(participants, parsed.data)
    if (onBill && !isOwnPendingName(parsed.data)) {
      sameName(onBill._id, parsed.data)
      return
    }
    const result = await onAdd(parsed.data)
    if (result) sameName(result.sameName, parsed.data)
  }

  if (offer && !offerGone) {
    const label = labels[offer] ?? ''
    return (
      <div aria-live="polite">
        <p className="text-[15px] font-semibold">Ти ли си {label}?</p>
        <div className="mt-2 flex flex-wrap gap-2">
          <Button
            type="button"
            disabled={joining}
            onClick={() => onPick(offer)}
          >
            Да, аз съм
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={() => askForLetter(addLetterHint(name.trim()))}
          >
            Не
          </Button>
        </div>
      </div>
    )
  }

  const shownError = addingOff ? GUEST_FLOW_MESSAGES.guestsMayNotAdd : error
  return (
    <form className="flex flex-col gap-1.5" onSubmit={(e) => void submit(e)}>
      <div className="flex gap-2">
        <Input
          ref={inputRef}
          // The field only appears after a tap (or as the whole page), so the
          // keyboard opening straight away is what the Guest asked for.
          autoFocus
          value={name}
          onChange={(event) => {
            setName(event.target.value)
            if (error) setError(null)
          }}
          placeholder="Твоето име"
          aria-label="Твоето име"
          autoComplete="given-name"
          enterKeyHint="go"
          maxLength={PERSON_NAME_MAX}
          aria-invalid={Boolean(shownError)}
          aria-describedby={shownError ? 'add-self-error' : undefined}
          className="flex-1"
        />
        <Button type="submit" disabled={joining || addingOff || !name.trim()}>
          Влез
        </Button>
      </div>
      {shownError ? (
        <p
          id="add-self-error"
          role="alert"
          className="text-[12px] font-semibold text-destructive"
        >
          {shownError}
        </p>
      ) : null}
    </form>
  )
}

/** A typed name echoed back starts with a capital: „ива“ → „Ива“. */
function displayName(name: string): string {
  const trimmed = name.trim()
  return trimmed.charAt(0).toLocaleUpperCase('bg') + trimmed.slice(1)
}

function addLetterHint(name: string): string {
  const shown = displayName(name)
  return `${shown} вече е на масата. Добави буква: „${shown} К.“`
}

function justTakenHint(label: string): string {
  return `${label} току-що влезе от друг телефон. Добави буква: „${label} К.“`
}

/** Guests cannot add themselves; the list updates live once the host does. */
function NotListedTile({ hostName }: { hostName: string }) {
  const [open, setOpen] = useState(false)
  return (
    <li className={cn(open && 'col-span-3')}>
      {open ? (
        <div className="border-l-[3px] border-ink bg-paper-2 p-3 text-[12px] leading-relaxed">
          <p className="font-semibold">Няма те в списъка?</p>
          <p className="mt-1">
            Помоли {hostName} да те добави. Името ти ще се появи тук само, без
            да презареждаш.
          </p>
          <button
            type="button"
            className="mt-1 min-h-11 underline decoration-dotted decoration-2 underline-offset-4"
            onClick={() => setOpen(false)}
          >
            Разбрах
          </button>
        </div>
      ) : (
        <NotListedButton onClick={() => setOpen(true)} />
      )}
    </li>
  )
}
