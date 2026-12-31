import { PlusIcon, XIcon } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { LostPaymentNotices } from '#/components/guest/guest-money-notes.tsx'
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
import { Button } from '#/components/ui/button.tsx'
import { Input } from '#/components/ui/input.tsx'
import { useGuestJoinFlow } from '#/hooks/use-guest-join-flow.ts'
import { takenSeatLabel } from '#/lib/covered-seat-candidates.ts'
import { DOUBLE_TAP_MS } from '#/lib/double-tap.ts'
import { buildParticipantLabels } from '#/lib/participant-labels.ts'
import { linesCopy } from '#/lib/scan-lines-toast.ts'
import { cn } from '#/lib/utils.ts'
import {
  groupClaimItems,
  indexUnitMembers,
  unitKey,
} from '../../../shared/claim-groups.ts'
import { GUEST_FLOW_MESSAGES } from '../../../shared/guest-flow-messages.ts'
import { joinableParticipants } from '../../../shared/joinable-participants.ts'
import {
  findSeatNamed,
  parseParticipantName,
  participantNameKey,
} from '../../../shared/participant-schema.ts'
import {
  answerSameName,
  checkTypedName,
  letterPrefill,
  nameHint,
  takenElsewhereNote,
} from '../../../shared/self-add-name.ts'
import type { SameNameAnswer } from '../../../shared/self-add-name.ts'
import { PERSON_NAME_MAX } from '../../../shared/validation/constants.ts'
import type { Id } from '../../../convex/_generated/dataModel'

/**
 * The join page once the link checks out: resume this phone's seat, or pick
 * a name, or add your own.
 */
export function GuestJoinView({
  billId,
  shareToken,
}: {
  billId: Id<'bills'>
  shareToken: string
}) {
  const {
    gate,
    data,
    takenSeats,
    notice,
    lostPayments,
    joining,
    join,
    addSelf,
    isOwnPendingName,
  } = useGuestJoinFlow(billId, shareToken)
  /** „Няма ме“ is open. Stays open once shown, whatever the list does. */
  const [addOpen, setAddOpen] = useState(false)
  /** A taken seat was tapped: say whose it is and what to do. */
  const [takenTapped, setTakenTapped] = useState<Id<'participants'> | null>(
    null,
  )
  const [picked, setPicked] = useState<Id<'participants'> | null>(null)
  const joinableIds = data
    ? joinableParticipants(data.participants, data.hostParticipantId).map(
        (participant) => participant._id,
      )
    : []
  // Nobody to pick yet, or every name is on another phone: ask for the name
  // straight away. Latched, so the first Guest's seat appearing never takes
  // the field from someone mid-name.
  const nameFirst =
    data !== undefined &&
    gate === 'ready' &&
    data.bill.status !== 'final' &&
    data.bill.guestsMayAdd &&
    joinableIds.every((id) => takenSeats.has(id))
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
            ) : (
              <p className="mt-2 text-[12px] leading-relaxed text-ink-muted">
                {hostName} плати. Отбележи своето.
              </p>
            )}
          </ReceiptHeader>
          <Rule />
          <section aria-labelledby="join-who">
            <h2 id="join-who" className="font-display text-[20px] font-bold">
              {formOpen && joinable.length === 0
                ? 'Как се казваш?'
                : 'Кой си ти?'}
            </h2>
            <div className="mt-3 space-y-2 empty:hidden">
              <LostPaymentNotices
                payments={lostPayments}
                closed={isFinal}
                hostName={hostName}
              />
            </div>
            {notice ? (
              <p
                role="status"
                className="mt-2 border-l-[3px] border-ink bg-paper-2 p-3 text-[12px] leading-relaxed"
              >
                {notice}
              </p>
            ) : null}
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
                    entering={joining && picked === participant._id}
                    onPick={() => {
                      if (takenSeats.has(participant._id)) {
                        setTakenTapped(participant._id)
                        return
                      }
                      setTakenTapped(null)
                      setPicked(participant._id)
                      void join(participant._id)
                    }}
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
                Хората на масата още не са добавени. Страницата ще се обнови
                сама.
              </p>
            ) : null}
            {takenTapped && takenSeats.has(takenTapped) ? (
              <p
                role="status"
                className="mt-2 border-l-[3px] border-ink bg-paper-2 p-3 text-[12px] leading-relaxed"
              >
                {takenElsewhereNote(labels[takenTapped] ?? '')}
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
                      onTyping={() => setTakenTapped(null)}
                    />
                  </div>
                  {/* Every name on another phone: the field is the only way
                      in, so there is nothing to close it back to. */}
                  {joinable.length > 0 && !nameFirst ? (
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
                    и още {linesCopy(groups.length - 5)}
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
  entering,
  onPick,
}: {
  participantId: string
  takenLabel: string | null
  disabled: boolean
  /** This seat was picked and the claim page is on its way. */
  entering: boolean
  /** A taken seat still answers a tap: it says whose phone has it. */
  onPick: () => void
}) {
  const seat = useSeatLookup()(participantId)
  if (!seat) return null
  const taken = takenLabel !== null
  return (
    <li>
      <button
        type="button"
        disabled={disabled}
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
        {takenLabel || entering ? (
          <span className="max-w-full truncate px-1 text-[10px] tracking-wide text-ink-muted uppercase">
            {entering ? 'Влизаме…' : takenLabel}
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
 * a letter to tell them apart (`shared/self-add-name.ts`). Every tap ends in a
 * page change or a message.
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
  onTyping,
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
  /** The form speaks for itself now: the page drops its own note. */
  onTyping: () => void
}) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [name, setName] = useState('')
  /** A hint (what to do next) or an error (the name cannot go in). */
  const [message, setMessage] = useState<{
    text: string
    tone: 'hint' | 'error'
  } | null>(null)
  /** „Влез“ waits until the name differs from the one that clashed. */
  const [clashKey, setClashKey] = useState<string | null>(null)
  /** Why it clashed: a seat on another phone may come free meanwhile. */
  const [clashOnPhone, setClashOnPhone] = useState(false)
  const [offer, setOffer] = useState<Id<'participants'> | null>(null)
  /** Names the Guest said „Не“ to: never „Ти ли си…?“ for them again. */
  const declined = useRef(new Set<string>())

  /**
   * Back to the field with a hint. `prefill` replaces the name (with the
   * caret after it, ready for a letter); without it the typed name stays.
   */
  function backToField(text: string, prefill?: string) {
    setOffer(null)
    setMessage({ text, tone: 'hint' })
    if (prefill !== undefined) setName(prefill)
    window.requestAnimationFrame(() => {
      const input = inputRef.current
      if (!input) return
      input.focus()
      input.setSelectionRange(input.value.length, input.value.length)
    })
  }

  function answer(result: SameNameAnswer, typed: string) {
    onTyping()
    if (result.kind === 'offer') {
      setMessage(null)
      setClashKey(null)
      setOffer(result.seatId as Id<'participants'>)
      return
    }
    setClashKey(result.clashKey)
    setClashOnPhone(result.reason === 'other-phone')
    backToField(nameHint(result.reason, typed), letterPrefill(typed))
  }

  const checkInput = {
    participants,
    hostParticipantId,
    takenSeatIds: takenSeats,
    declinedKeys: declined.current,
  }

  // The offered seat went to another phone, or off the bill, while the Guest
  // looked.
  const offerTaken = offer !== null && takenSeats.has(offer)
  const offerRemoved =
    offer !== null && !participants.some((p) => p._id === offer)
  useEffect(() => {
    if (!offer) return
    if (offerRemoved) {
      // The name is free now: the typed one goes in as it is.
      setClashKey(null)
      backToField(nameHint('removed', name))
    } else if (offerTaken) {
      const label = labels[offer] ?? name
      setClashKey(participantNameKey(label))
      setClashOnPhone(true)
      backToField(nameHint('just-taken', label), letterPrefill(label))
    }
  }, [offer, offerTaken, offerRemoved])

  const sameAsClash = clashKey !== null && participantNameKey(name) === clashKey
  // The typed name is a free seat now — the Host freed the one on another
  // phone, or adding is off and the name is on the list: „Влез“ asks „Ти ли
  // си…?“ as for any free seat (never while typing: the field stays). Never
  // for a name the Guest said „Не“ to.
  const typedSeat = findSeatNamed(participants, name)
  const freeTypedSeat =
    typedSeat &&
    typedSeat._id !== hostParticipantId &&
    !takenSeats.has(typedSeat._id) &&
    !declined.current.has(participantNameKey(name)) &&
    (addingOff || (sameAsClash && clashOnPhone))
      ? typedSeat._id
      : null

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    onTyping()
    if (freeTypedSeat) {
      setMessage(null)
      setClashKey(null)
      setOffer(freeTypedSeat)
      return
    }
    if (addingOff) {
      setMessage({ text: GUEST_FLOW_MESSAGES.guestsMayNotAdd, tone: 'hint' })
      return
    }
    const parsed = parseParticipantName(name)
    if (!parsed.success) {
      setMessage({
        text: parsed.error.issues[0]?.message ?? 'Невалидно име',
        tone: 'error',
      })
      inputRef.current?.focus()
      return
    }
    // The list is live, so most clashes are caught before asking the server.
    const clash = checkTypedName(parsed.data, {
      ...checkInput,
      ownPending: isOwnPendingName(parsed.data),
    })
    if (clash) {
      answer(clash, parsed.data)
      return
    }
    const result = await onAdd(parsed.data)
    if (result)
      answer(
        answerSameName(result.sameName, parsed.data, checkInput),
        parsed.data,
      )
  }

  const promptSeat = offer && !offerTaken && !offerRemoved ? offer : null

  if (promptSeat) {
    const label = labels[promptSeat] ?? ''
    return (
      <div>
        <p id="same-name-question" className="text-[15px] font-semibold">
          Ти ли си {label}?
        </p>
        <div className="mt-2 flex flex-wrap gap-2">
          <YesItsMeButton
            describedBy="same-name-question"
            joining={joining}
            onYes={() => onPick(promptSeat)}
          />
          <Button
            type="button"
            variant="outline"
            disabled={joining}
            onClick={() => {
              const key = participantNameKey(name)
              declined.current.add(key)
              setClashKey(key)
              setClashOnPhone(false)
              backToField(nameHint('on-bill', name), letterPrefill(name))
            }}
          >
            Не
          </Button>
        </div>
      </div>
    )
  }

  // Adding switched off is news from the Host, not a mistake: a hint. A
  // „taken“ hint goes once that seat is free.
  const shown = addingOff
    ? { text: GUEST_FLOW_MESSAGES.guestsMayNotAdd, tone: 'hint' as const }
    : freeTypedSeat
      ? null
      : message
  const isError = shown?.tone === 'error'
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
            onTyping()
            // A hint stays while the Guest adds the letter; an error goes.
            if (message?.tone === 'error') setMessage(null)
          }}
          placeholder="Твоето име"
          aria-label="Твоето име"
          autoComplete="given-name"
          enterKeyHint="go"
          maxLength={PERSON_NAME_MAX}
          aria-invalid={isError}
          aria-describedby={shown ? 'add-self-message' : undefined}
          className="flex-1"
        />
        <Button
          type="submit"
          disabled={
            joining ||
            !name.trim() ||
            (!freeTypedSeat && (addingOff || sameAsClash))
          }
        >
          {joining ? 'Влизаме…' : 'Влез'}
        </Button>
      </div>
      {shown ? (
        <p
          id="add-self-message"
          role={isError ? 'alert' : 'status'}
          className={cn(
            'text-[12px] leading-relaxed',
            isError ? 'font-semibold text-destructive' : 'text-ink',
          )}
        >
          {shown.text}
        </p>
      ) : null}
    </form>
  )
}

/**
 * „Да, аз съм“ takes the focus from the field it replaces, so a screen reader
 * reads it with the question. The Enter that sent the name must not answer
 * too: held down or pressed twice, it would put the phone on someone's seat.
 */
function YesItsMeButton({
  describedBy,
  joining,
  onYes,
}: {
  describedBy: string
  joining: boolean
  onYes: () => void
}) {
  const [askedAt] = useState(() => performance.now())
  return (
    <Button
      type="button"
      autoFocus
      aria-describedby={describedBy}
      disabled={joining}
      onKeyDown={(event) => {
        if (event.repeat && event.key === 'Enter') event.preventDefault()
      }}
      onClick={() => {
        if (performance.now() - askedAt >= DOUBLE_TAP_MS) onYes()
      }}
    >
      {joining ? 'Влизаме…' : 'Да, аз съм'}
    </Button>
  )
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
