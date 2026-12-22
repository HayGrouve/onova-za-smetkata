import type { OptimisticLocalStore } from 'convex/browser'
import type { FunctionReturnType } from 'convex/server'
import { calculateBillTotals } from '../../shared/bill-calculations.ts'
import {
  billContextOf,
  toBillCalculationSnapshot,
} from '../../shared/bill-calculation-snapshot.ts'
import { groupClaimItems, unitKey } from '../../shared/claim-groups.ts'
import type { UnitRef } from '../../shared/claim-groups.ts'
import {
  planReleaseUnit,
  planShareUnit,
  planTakeFreeUnits,
  planTakeUnit,
} from '../../shared/unit-claim-plan.ts'
import { api } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'

export type GuestBillData = FunctionReturnType<typeof api.bills.getForGuest>

/** One tap on the claim page, as its mutation gets it. */
export type ClaimChange =
  | { kind: 'take'; itemIds: string[]; participantId: string }
  | { kind: 'takeAll'; itemIds: string[]; participantId: string }
  | { kind: 'release'; itemIds: string[]; participantId: string }
  | {
      kind: 'share'
      itemIds: string[]
      participantId: string
      withParticipantIds: string[]
      unit?: UnitRef
    }
  | { kind: 'join'; unit: UnitRef; participantId: string }
  | { kind: 'leave'; units: UnitRef[]; participantId: string }

interface Edit {
  unit: UnitRef
  add: string[]
  remove: string[]
}

/** What the server will do with the change; nothing when it would refuse it. */
function planEdits(data: GuestBillData, change: ClaimChange): Edit[] {
  const { participantId } = change
  if (change.kind === 'join') {
    return [{ unit: change.unit, add: [participantId], remove: [] }]
  }
  if (change.kind === 'leave') {
    return change.units.map((unit) => ({
      unit,
      add: [],
      remove: [participantId],
    }))
  }
  const units = groupClaimItems(
    data.items.map((item) => ({ ...item, id: item._id })),
  )
    .flatMap((group) => group.units)
    .filter((unit) => change.itemIds.includes(unit.itemId))
  const { assignments } = data
  if (change.kind === 'take') {
    const plan = planTakeUnit({ units, assignments })
    return plan.ok
      ? [{ unit: plan.unit, add: [participantId], remove: [] }]
      : []
  }
  if (change.kind === 'takeAll') {
    const plan = planTakeFreeUnits({ units, assignments })
    return plan.ok
      ? plan.units.map((unit) => ({ unit, add: [participantId], remove: [] }))
      : []
  }
  if (change.kind === 'release') {
    const plan = planReleaseUnit({ units, assignments, participantId })
    return plan.ok
      ? [{ unit: plan.unit, add: [], remove: [participantId] }]
      : []
  }
  const plan = planShareUnit({
    units,
    assignments,
    actorId: participantId,
    withParticipantIds: change.withParticipantIds,
    unit: change.unit,
  })
  return plan.ok ? [plan] : []
}

/** Each seat's Share; payments never change it. */
function sharesOf(data: GuestBillData): Record<string, number> {
  const { byParticipant } = calculateBillTotals(
    toBillCalculationSnapshot(
      { ...data, payments: [] },
      billContextOf({
        ...data.bill,
        hostParticipantId: data.hostParticipantId,
      }),
    ).calculationInput,
  )
  return Object.fromEntries(
    Object.entries(byParticipant).map(([id, totals]) => [id, totals.owedCents]),
  )
}

/**
 * The bill as it will read once the server has the tap: the same plans pick
 * the Unit, and every seat's Share moves with it. The server's answer
 * replaces it, so it only has to be right while the tap is on its way.
 */
export function applyClaim(
  data: GuestBillData,
  change: ClaimChange,
): GuestBillData {
  const edits = planEdits(data, change)
  if (edits.length === 0) return data
  const editOf = new Map(edits.map((edit) => [unitKey(edit.unit), edit]))
  const kept = data.assignments.filter(
    (row) => !editOf.get(unitKey(row))?.remove.includes(row.participantId),
  )
  const rowKey = (key: string, participantId: string) =>
    `${key}:${participantId}`
  const present = new Set(
    kept.map((row) => rowKey(unitKey(row), row.participantId)),
  )
  const added = [...editOf].flatMap(([key, { unit, add }]) =>
    (add as Id<'participants'>[])
      .filter((id) => !present.has(rowKey(key, id)))
      .map((participantId) => ({
        _id: `optimistic:${rowKey(key, participantId)}` as Id<'itemAssignments'>,
        _creationTime: 0,
        billId: data.bill._id,
        itemId: unit.itemId as Id<'items'>,
        participantId,
        unitIndex: unit.unitIndex,
      })),
  )
  const next = { ...data, assignments: [...kept, ...added] }
  const before = sharesOf(data)
  const after = sharesOf(next)
  return {
    ...next,
    participantBalances: data.participantBalances.map((row) => {
      const moved = after[row.participantId] - before[row.participantId]
      return {
        ...row,
        owedCents: row.owedCents + moved,
        remainingCents: Math.max(0, row.remainingCents + moved),
      }
    }),
  }
}

/** Shows a tap at once; Convex takes it back by itself if the server refuses. */
export function claimOptimistically(
  store: OptimisticLocalStore,
  change: ClaimChange,
): void {
  for (const { args, value } of store.getAllQueries(api.bills.getForGuest)) {
    if (value) {
      store.setQuery(api.bills.getForGuest, args, applyClaim(value, change))
    }
  }
}
