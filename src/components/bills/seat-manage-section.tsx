import { useMutation } from 'convex/react'
import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { LinkIcon, SmartphoneIcon, Trash2Icon } from 'lucide-react'
import { toast } from 'sonner'
import { useConfirmAction } from '#/components/confirm-action-provider.tsx'
import {
  SeatAvatar,
  useSeatLookup,
  useSeats,
} from '#/components/receipt/seats.tsx'
import { Button } from '#/components/ui/button.tsx'
import { Input } from '#/components/ui/input.tsx'
import { useAskSeatRemoval, useSeatRemoval } from '#/hooks/use-seat-removal.ts'
import { getConvexErrorMessage } from '#/lib/convex-error.ts'
import {
  getSeatFreeCopy,
  getSeatMergeCopy,
} from '#/lib/destructive-action-copy.ts'
import { findSeatNamed } from '../../../shared/participant-schema.ts'
import { api } from '../../../convex/_generated/api'
import type { Id } from '../../../convex/_generated/dataModel'

/**
 * The Host fixes a seat: rename it, merge it into another seat when one person
 * ended up with two (e.g. the Host wrote „Иван“ and he added „Ванката“), or
 * remove it. Leaving calls `onGone` so the sheet can close.
 */
export function SeatManageSection({
  billId,
  participantId,
  name,
  heldByPhone,
  onGone,
}: {
  billId: Id<'bills'>
  participantId: Id<'participants'>
  name: string
  /** A Guest's phone holds or covers this seat right now. */
  heldByPhone: boolean
  onGone: () => void
}) {
  const seatOf = useSeatLookup()
  const seats = useSeats()
  const seat = seatOf(participantId)
  const merge = useMutation(api.participants.merge)
  const askRemoval = useAskSeatRemoval(billId)
  const removeSeat = useSeatRemoval()
  const freeSeat = useMutation(api.guestSessions.freeSeat)
  const { confirm } = useConfirmAction()
  const [busy, setBusy] = useState(false)
  const [merging, setMerging] = useState(false)
  /** The rename form offers „Слей ги“: one way to merge on screen, not two. */
  const [sameAsOffered, setSameAsOffered] = useState(false)
  const label = seat?.label ?? name
  const others = seats.filter((other) => other.id !== participantId)

  async function run(action: () => Promise<unknown>): Promise<boolean> {
    setBusy(true)
    try {
      await action()
      return true
    } catch (caught) {
      toast.error(getConvexErrorMessage(caught))
      return false
    } finally {
      setBusy(false)
    }
  }

  async function mergeInto(intoId: string) {
    const into = seatOf(intoId)
    if (!into) return
    if (!(await confirm(getSeatMergeCopy(label, into.label)))) return
    const merged = await run(() =>
      merge({ fromId: participantId, intoId: intoId as Id<'participants'> }),
    )
    if (merged) {
      toast.success(`${label} и ${into.label} вече са едно.`)
      onGone()
    }
  }

  // „помоли домакина да освободи мястото“ leads here: the person is
  // on another phone (a new browser, a dead battery) and wants the seat back.
  async function freeFromPhone() {
    if (!(await confirm(getSeatFreeCopy(label)))) return
    if (await run(() => freeSeat({ participantId }))) {
      toast.success(`Мястото на ${label} е свободно.`)
    }
  }

  async function handleRemove() {
    if (!(await askRemoval(participantId, label))) return
    if (await run(() => removeSeat(participantId, label))) onGone()
  }

  return (
    <section aria-label="Промени мястото" className="mb-4 space-y-3">
      {seat?.addedByGuest ? (
        <p className="flex items-center gap-1.5 text-[12px] text-ink-muted">
          <LinkIcon className="size-3.5" aria-hidden />
          Влезе от линка.
        </p>
      ) : null}
      {/* Keyed on the name: a Guest fixing it meanwhile resets the draft
          instead of being overwritten by the old one. */}
      <SeatRenameForm
        key={name}
        participantId={participantId}
        name={name}
        others={others}
        onSameAs={() => setMerging(true)}
        onOfferChange={setSameAsOffered}
      />
      {others.length > 0 && (merging || !sameAsOffered) ? (
        <div className="flex flex-col gap-2">
          {merging ? (
            <>
              <p className="text-[12px] font-semibold">{label} е всъщност…</p>
              <div className="flex flex-wrap gap-1.5">
                {others.map((other) => (
                  <Button
                    key={other.id}
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    className="max-w-full"
                    onClick={() => void mergeInto(other.id)}
                  >
                    <SeatAvatar seat={other} size="xs" />
                    <span className="truncate">{other.label}</span>
                  </Button>
                ))}
              </div>
            </>
          ) : (
            <Button
              type="button"
              variant="outline"
              className="self-start"
              onClick={() => setMerging(true)}
            >
              Слей с друг човек
            </Button>
          )}
        </div>
      ) : null}
      {heldByPhone ? (
        <div className="flex flex-col items-start gap-1">
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={() => void freeFromPhone()}
          >
            <SmartphoneIcon className="size-4" aria-hidden />
            Освободи мястото
          </Button>
          <p className="text-[11px] text-muted-foreground">
            {label} е на един телефон. Освободи, ако ще влиза от друг.
          </p>
        </div>
      ) : null}
      <Button
        type="button"
        variant="ghost"
        className="self-start text-muted-foreground hover:text-destructive"
        disabled={busy}
        onClick={() => void handleRemove()}
      >
        <Trash2Icon className="size-4" aria-hidden />
        Премахни {label}
      </Button>
    </section>
  )
}

/**
 * The Host renames a seat. A name another seat has already asks whether they
 * are the same person, and „Слей ги“ opens the merge picker.
 */
function SeatRenameForm({
  participantId,
  name,
  others,
  onSameAs,
  onOfferChange,
}: {
  participantId: Id<'participants'>
  name: string
  others: Array<{ id: string; label: string; name: string }>
  onSameAs: () => void
  /** „Слей ги“ shown or gone, so the sheet can hide its own merge button. */
  onOfferChange: (offered: boolean) => void
}) {
  const rename = useMutation(api.participants.rename)
  const [draft, setDraft] = useState(name)
  const [error, setError] = useState<string | null>(null)
  const [sameAs, setSameAs] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const offered = sameAs !== null
  useEffect(() => {
    onOfferChange(offered)
    return () => onOfferChange(false)
  }, [offered, onOfferChange])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const clash = findSeatNamed(
      others.map((other) => ({ _id: other.id, name: other.name })),
      draft,
    )
    if (clash) {
      setSameAs(others.find((other) => other.id === clash._id)?.label ?? draft)
      return
    }
    setBusy(true)
    try {
      await rename({ participantId, name: draft })
      setError(null)
      toast.success('Името е сменено')
    } catch (caught) {
      setError(getConvexErrorMessage(caught))
    } finally {
      setBusy(false)
    }
  }

  return (
    <form className="flex flex-col gap-1.5" onSubmit={(e) => void submit(e)}>
      <label htmlFor="seat-name" className="text-[11px] text-muted-foreground">
        Име
      </label>
      <div className="flex gap-2">
        <Input
          id="seat-name"
          value={draft}
          onChange={(event) => {
            setDraft(event.target.value)
            setError(null)
            setSameAs(null)
          }}
          autoComplete="off"
          aria-invalid={Boolean(error)}
          className="flex-1"
        />
        <Button
          type="submit"
          // „Слей ги“ is the way forward then; saving would be refused.
          variant={sameAs ? 'outline' : 'secondary'}
          disabled={busy || !draft.trim() || draft.trim() === name}
        >
          Запази
        </Button>
      </div>
      {sameAs ? (
        <div role="alert" className="flex flex-wrap items-center gap-2">
          <p className="text-[12px] font-semibold">
            {sameAs} вече е на масата. Същият човек ли е?
          </p>
          <Button
            type="button"
            size="sm"
            onClick={() => {
              setSameAs(null)
              setDraft(name)
              onSameAs()
            }}
          >
            Слей ги
          </Button>
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="text-[11px] font-semibold text-destructive">
          {error}
        </p>
      ) : null}
    </form>
  )
}
