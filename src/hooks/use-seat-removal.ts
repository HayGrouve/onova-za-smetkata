import { useMutation, useQuery } from 'convex/react'
import { useCallback } from 'react'
import { toast } from 'sonner'
import type { Action } from 'sonner'
import { api } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import { useMoneyMoveGuard } from '#/hooks/use-money-move-guard.ts'
import { getConvexErrorData } from '#/lib/convex-error.ts'
import { getParticipantRemoveCopy } from '#/lib/destructive-action-copy.ts'
import { removeSeat } from '../../shared/money-moves.ts'

/**
 * How long „Отмени“ stays on screen (named in `getParticipantRemoveCopy`).
 * The server takes the undo for longer (`SEAT_UNDO_MS`), so a tap made in
 * time still counts when the connection is slow.
 */
const UNDO_SHOWN_MS = 30_000

/** A refusal says why and what to do instead: give it time to be read. */
const REFUSAL_SHOWN_MS = 12_000

/**
 * „Премахване на участник?“, with what becomes of their Units and of the sums
 * of people who already paid. True when the Host says yes.
 */
export function useAskSeatRemoval(billId: Id<'bills'>) {
  const assignments = useQuery(api.bills.get, { billId })?.assignments
  const { allows } = useMoneyMoveGuard(billId)

  return useCallback(
    (participantId: Id<'participants'>, label: string) => {
      const rows = assignments ?? []
      const held = rows.filter((row) => row.participantId === participantId)
      const isShared = (unit: (typeof held)[number]) =>
        rows.some(
          (row) =>
            row.itemId === unit.itemId &&
            row.unitIndex === unit.unitIndex &&
            row.participantId !== participantId,
        )
      return allows(
        removeSeat(participantId),
        getParticipantRemoveCopy(label, {
          alone: held.some((unit) => !isShared(unit)),
          shared: held.some(isShared),
        }),
      )
    },
    [assignments, allows],
  )
}

/**
 * Remove a person from the bill and offer „Отмени“, which brings them back
 * with everything they had. Rejects when the removal itself is refused.
 */
export function useSeatRemoval() {
  const remove = useMutation(api.participants.remove)
  const restore = useMutation(api.participants.restore)

  return useCallback(
    async (participantId: Id<'participants'>, label: string) => {
      const { undoId } = await remove({ participantId })
      const id = `seat-undo-${undoId}`
      let undoing = false

      async function undo() {
        if (undoing) return
        undoing = true
        toast.loading(`Връщаме ${label}…`, {
          id,
          duration: Infinity,
          description: undefined,
          action: undefined,
        })
        try {
          await restore({ undoId })
          toast.success(`${label} е отново на масата.`, { id, duration: 4_000 })
        } catch (error) {
          undoing = false
          const refusal = getConvexErrorData(error)
          if (refusal !== null) {
            toast.error(refusal, { id, duration: REFUSAL_SHOWN_MS })
            return
          }
          // Not the server's answer (the network, a hiccup): ask again.
          toast.error(`Не успяхме да върнем ${label}.`, {
            id,
            duration: UNDO_SHOWN_MS,
            action: undoButton('Опитай пак'),
          })
        }
      }

      const undoButton = (text: string): Action => ({
        label: text,
        onClick: (event) => {
          // The same ticket goes on to say how it went.
          event.preventDefault()
          void undo()
        },
      })

      toast('Участникът е премахнат', {
        id,
        description: label,
        duration: UNDO_SHOWN_MS,
        action: undoButton('Отмени'),
      })
    },
    [remove, restore],
  )
}
