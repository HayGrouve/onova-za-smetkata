import { useMutation } from 'convex/react'
import { useState } from 'react'
import { toast } from 'sonner'
import { useConfirmAction } from '#/components/confirm-action-provider.tsx'
import { getConvexErrorMessage } from '#/lib/convex-error.ts'
import {
  EVEN_SPLIT_COPY,
  getEvenSplitCopy,
} from '#/lib/destructive-action-copy.ts'
import { formatEur } from '#/lib/format-currency.ts'
import { joinLabels } from '#/lib/participant-labels.ts'
import { api } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import type { EvenSplitSeats } from '../../shared/even-split.ts'

/** „Раздели поравно“, as the row with the free Units offers it. */
export function useSplitRest({
  billId,
  hostId,
  split,
  labels,
  freeUnits,
  freeCents,
  freeWithExtrasCents,
  extrasText,
  freeUnitName,
  othersOpenOn,
}: {
  billId: Id<'bills'>
  hostId: string | undefined
  /** Who it splits among, and who is left out. */
  split: EvenSplitSeats
  labels: Record<string, string>
  freeUnits: number
  freeCents: number
  /** Free Units' price with the bill's extras they carry. */
  freeWithExtrasCents: number
  /** „с бакшиша“, „с отстъпката и бакшиша“; empty with no extras. */
  extrasText: string
  /** The one free Unit's line name, when exactly one is free. */
  freeUnitName: string
  /** Someone else's overpay still on each seat (its Slip's grey note). */
  othersOpenOn: Record<string, Array<{ fromLabel: string; cents: number }>>
}) {
  const assignAll = useMutation(api.assignments.assignAll)
  const { confirm } = useConfirmAction()
  const [busy, setBusy] = useState(false)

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

  return {
    splitRest: () => void splitRest(),
    disabled: busy || split.includedIds.length === 0,
  }
}
