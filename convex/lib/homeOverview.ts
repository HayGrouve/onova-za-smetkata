import { v } from 'convex/values'
import type { Infer } from 'convex/values'
import type { Doc, Id } from '../_generated/dataModel'
import {
  aggregateDebtors,
  countPaidGuests,
  deriveBillNextAction,
  describeMissingForBill,
  onlyWaitingBalances,
  toGuestBalance,
} from '../../shared/bill-collection'
import type { DebtorBillInput, WaitingSeat } from '../../shared/bill-collection'
import type { BillStepNumber } from '../../shared/bill-step-completion'
import type { BillListSummaryFields } from './billListSummary'

/** Most recent drafts considered by `bills.homeOverview`. */
export const HOME_OVERVIEW_DRAFT_LIMIT = 50

const debtorBillValidator = v.object({
  billId: v.id('bills'),
  restaurantName: v.string(),
  date: v.number(),
  outstandingCents: v.number(),
  waitingCents: v.optional(v.number()),
  shareToken: v.optional(v.string()),
})

const stepValidator = v.union(
  v.literal(1),
  v.literal(2),
  v.literal(3),
  v.literal(4),
)

export const homeOverviewValidator = v.object({
  owedCents: v.number(),
  collectedCents: v.number(),
  owingBillCount: v.number(),
  debtors: v.array(
    v.object({
      key: v.string(),
      name: v.string(),
      outstandingCents: v.number(),
      waitingCents: v.optional(v.number()),
      bills: v.array(debtorBillValidator),
    }),
  ),
  openBills: v.array(
    v.object({
      billId: v.id('bills'),
      restaurantName: v.string(),
      date: v.number(),
      updatedAt: v.number(),
      billTotalCents: v.number(),
      outstandingCents: v.number(),
      collectedCents: v.number(),
      guestCount: v.number(),
      /** Guests with a positive Share — the denominator for „N от M платили“. */
      owingGuestCount: v.number(),
      paidGuestCount: v.number(),
      nextAction: v.union(
        v.literal('finish'),
        v.literal('collect'),
        v.literal('close'),
      ),
      firstIncompleteStep: stepValidator,
      missing: v.union(v.string(), v.null()),
      shareToken: v.optional(v.string()),
      /** Money that waits for the Host's confirmation; absent when none. */
      waitingCents: v.optional(v.number()),
    }),
  ),
  truncated: v.boolean(),
})

export type HomeOverview = Infer<typeof homeOverviewValidator>

type StoredCollectionSummary = Pick<
  BillListSummaryFields,
  | 'listBillTotalCents'
  | 'listOutstandingCents'
  | 'listCollectedCents'
  | 'listGuestBalances'
  | 'listPrepared'
  | 'listFirstIncompleteStep'
  | 'listFreeUnitCount'
  | 'listHasPricedItems'
>

/**
 * Stored collection fields, or null when they need counting again: the bill
 * predates them, or an older rule wrote them.
 */
export function readStoredCollectionSummary(
  bill: Doc<'bills'>,
): StoredCollectionSummary | null {
  // A bill from before Units were counted: none free either way, or count now.
  const freeUnitCount =
    bill.listFreeUnitCount ??
    (bill.listUnassignedItemCount === 0 ? 0 : undefined)
  if (
    bill.listPrepared === undefined ||
    bill.listOutstandingCents === undefined ||
    bill.listCollectedCents === undefined ||
    bill.listGuestBalances === undefined ||
    bill.listFirstIncompleteStep === undefined ||
    freeUnitCount === undefined ||
    bill.listHasPricedItems === undefined
  ) {
    return null
  }
  // A bill without a name once counted as unfinished, whatever was on it.
  const fromOlderRule =
    bill.listHasPricedItems &&
    (bill.listFirstIncompleteStep === 1 ||
      (freeUnitCount === 0 && !bill.listPrepared))
  if (fromOlderRule) return null
  return {
    listBillTotalCents: bill.listBillTotalCents ?? 0,
    listOutstandingCents: bill.listOutstandingCents,
    listCollectedCents: bill.listCollectedCents,
    listGuestBalances: bill.listGuestBalances,
    listPrepared: bill.listPrepared,
    listFirstIncompleteStep: bill.listFirstIncompleteStep,
    listFreeUnitCount: freeUnitCount,
    listHasPricedItems: bill.listHasPricedItems,
  }
}

function toStepNumber(step: number): BillStepNumber {
  return step === 1 || step === 2 || step === 3 ? step : 4
}

export interface HomeOverviewDraft {
  bill: Pick<
    Doc<'bills'>,
    '_id' | 'restaurantName' | 'date' | 'updatedAt' | 'shareToken'
  >
  summary: StoredCollectionSummary
  /** Money that waits for the Host's confirmation, per seat. */
  waitingSeats: readonly WaitingSeat[]
}

/** Drafts must be ordered most recently updated first. */
export function buildHomeOverview(
  drafts: HomeOverviewDraft[],
  truncated: boolean,
): HomeOverview {
  let owedCents = 0
  let collectedCents = 0
  let owingBillCount = 0
  const owingBills: DebtorBillInput<Id<'bills'>>[] = []

  const openBills = drafts.map(({ bill, summary, waitingSeats }) => {
    const guestBalances = summary.listGuestBalances.map(toGuestBalance)
    const nextAction = deriveBillNextAction({
      status: 'draft',
      prepared: summary.listPrepared,
      outstandingCents: summary.listOutstandingCents,
    })

    // While Units are free the Shares may still move, but money already sent
    // waits for the Host all the same.
    const owing =
      nextAction === 'finish'
        ? onlyWaitingBalances(guestBalances, waitingSeats)
        : guestBalances.filter((balance) => balance.outstandingCents > 0)
    if (owing.length > 0) {
      for (const balance of owing) owedCents += balance.outstandingCents
      owingBillCount++
      owingBills.push({
        billId: bill._id,
        restaurantName: bill.restaurantName,
        date: bill.date,
        shareToken: bill.shareToken,
        guestBalances: owing,
        waitingSeats,
      })
    }
    const waitingCents = waitingSeats.reduce((sum, seat) => sum + seat.cents, 0)
    // Beside what a bill still owes stands what it already brought in.
    if (owing.length > 0 || nextAction !== 'finish') {
      collectedCents += summary.listCollectedCents
    }

    return {
      billId: bill._id,
      restaurantName: bill.restaurantName,
      date: bill.date,
      updatedAt: bill.updatedAt,
      billTotalCents: summary.listBillTotalCents,
      outstandingCents: summary.listOutstandingCents,
      collectedCents: summary.listCollectedCents,
      guestCount: guestBalances.length,
      owingGuestCount: guestBalances.filter((b) => b.owedCents > 0).length,
      paidGuestCount: countPaidGuests(guestBalances),
      nextAction,
      firstIncompleteStep: toStepNumber(summary.listFirstIncompleteStep),
      missing:
        nextAction === 'finish'
          ? describeMissingForBill({
              hasPricedItems: summary.listHasPricedItems,
              freeUnitCount: summary.listFreeUnitCount,
            })
          : null,
      ...(bill.shareToken !== undefined ? { shareToken: bill.shareToken } : {}),
      ...(waitingCents > 0 ? { waitingCents } : {}),
    }
  })

  return {
    owedCents,
    collectedCents,
    owingBillCount,
    debtors: aggregateDebtors(owingBills),
    openBills,
    truncated,
  }
}
