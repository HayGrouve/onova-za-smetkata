import { useMutation } from 'convex/react'
import { useState } from 'react'
import type { FormEvent } from 'react'
import { LinkIcon, Trash2Icon } from 'lucide-react'
import { toast } from 'sonner'
import { useConfirmAction } from '#/components/confirm-action-provider.tsx'
import {
  SeatAvatar,
  useSeatLookup,
  useSeats,
} from '#/components/receipt/seats.tsx'
import { Button } from '#/components/ui/button.tsx'
import { Input } from '#/components/ui/input.tsx'
import { getConvexErrorMessage } from '#/lib/convex-error.ts'
import {
  getParticipantRemoveCopy,
  getSeatMergeCopy,
} from '#/lib/destructive-action-copy.ts'
import { api } from '../../../convex/_generated/api'
import type { Id } from '../../../convex/_generated/dataModel'

/**
 * The Host fixes a seat: rename it, merge it into another seat when one person
 * ended up with two (e.g. the Host wrote „Иван“ and he added „Ванката“), or
 * remove it. Leaving calls `onGone` so the sheet can close.
 */
export function SeatManageSection({
  participantId,
  name,
  onGone,
}: {
  participantId: Id<'participants'>
  name: string
  onGone: () => void
}) {
  const seatOf = useSeatLookup()
  const seats = useSeats()
  const seat = seatOf(participantId)
  const rename = useMutation(api.participants.rename)
  const merge = useMutation(api.participants.merge)
  const remove = useMutation(api.participants.remove)
  const { confirm } = useConfirmAction()
  const [draft, setDraft] = useState(name)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [merging, setMerging] = useState(false)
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

  async function submitRename(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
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

  async function mergeInto(intoId: string) {
    const into = seatOf(intoId)
    if (!into) return
    if (!(await confirm(getSeatMergeCopy(label, into.label)))) return
    const merged = await run(() =>
      merge({ fromId: participantId, intoId: intoId as Id<'participants'> }),
    )
    if (merged) {
      toast.success(`${label} е слят с ${into.label}`)
      onGone()
    }
  }

  async function removeSeat() {
    if (!(await confirm(getParticipantRemoveCopy(label)))) return
    if (await run(() => remove({ participantId }))) {
      toast('Участникът е премахнат')
      onGone()
    }
  }

  return (
    <section aria-label="Промени мястото" className="mb-4 space-y-3">
      {seat?.addedByGuest ? (
        <p className="flex items-center gap-1.5 text-[12px] text-ink-muted">
          <LinkIcon className="size-3.5" aria-hidden />
          Добави се сам от линка.
        </p>
      ) : null}
      <form
        className="flex flex-col gap-1.5"
        onSubmit={(e) => void submitRename(e)}
      >
        <label
          htmlFor="seat-name"
          className="text-[11px] text-muted-foreground"
        >
          Име
        </label>
        <div className="flex gap-2">
          <Input
            id="seat-name"
            value={draft}
            onChange={(event) => {
              setDraft(event.target.value)
              if (error) setError(null)
            }}
            autoComplete="off"
            aria-invalid={Boolean(error)}
            className="flex-1"
          />
          <Button
            type="submit"
            variant="secondary"
            disabled={busy || !draft.trim() || draft.trim() === name}
          >
            Запази
          </Button>
        </div>
        {error ? (
          <p
            role="alert"
            className="text-[11px] font-semibold text-destructive"
          >
            {error}
          </p>
        ) : null}
      </form>
      {others.length > 0 ? (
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
      <Button
        type="button"
        variant="ghost"
        className="self-start text-muted-foreground hover:text-destructive"
        disabled={busy}
        onClick={() => void removeSeat()}
      >
        <Trash2Icon className="size-4" aria-hidden />
        Премахни {label}
      </Button>
    </section>
  )
}
