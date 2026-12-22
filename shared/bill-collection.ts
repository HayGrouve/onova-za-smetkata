import { calculateBillTotals } from './bill-calculations'
import type {
  AssignmentInput,
  BillExtras,
  ItemInput,
  ParticipantInput,
  PaymentInput,
} from './bill-calculations'
import {
  hasPricedItems,
  isPreparedBillFromParticipants,
  isRestaurantReady,
} from './bill-readiness'
import { getBillStepCompletion } from './bill-step-completion'
import type { BillStepNumber } from './bill-step-completion'
import { isHostParticipant } from './host-bill-participant'
import { countFreeUnits } from './unit-coverage'

/** What the Host should do next with a bill on the home screen. */
export type BillNextAction = 'finish' | 'collect' | 'close' | 'done'

/** Next action for a draft bill (never `done`). */
export type OpenBillNextAction = Exclude<BillNextAction, 'done'>

/** One Guest's Share and payments on a bill. Host seat is never included. */
export interface GuestBalance {
  participantId: string
  name: string
  owedCents: number
  paidCents: number
  /**
   * What is left to collect, never below 0: the bill's balance, so a
   * shortfall settled per sender (`settleBySender`) reads 0 here too.
   */
  outstandingCents: number
}

export interface CollectionParticipantInput extends ParticipantInput {
  name: string
}

export interface BillCollectionInput extends BillExtras {
  restaurantName: string
  participants: CollectionParticipantInput[]
  items: ItemInput[]
  assignments: AssignmentInput[]
  payments: PaymentInput[]
  hostParticipantId?: string
}

export interface BillCollectionFields {
  outstandingCents: number
  /** Sum over Guests of min(paid, owed). */
  collectedCents: number
  guestBalances: GuestBalance[]
  /** Prepared bill milestone (`shared/bill-readiness.ts`). */
  prepared: boolean
  /** First incomplete editor step among 1–3, else 4. */
  firstIncompleteStep: BillStepNumber
  /** Units nobody has taken, as the bill itself counts them. */
  freeUnitCount: number
  hasPricedItems: boolean
  guestCount: number
  /** Guests with a positive Share who paid it in full. */
  paidGuestCount: number
}

export function toGuestBalance(input: {
  participantId: string
  name: string
  owedCents: number
  paidCents: number
  /**
   * The bill's balance for the seat (`calculateBillTotals`), with settled
   * shortfalls taken out. Stored summaries written before it was kept
   * fall back to owed − paid.
   */
  balanceCents?: number
}): GuestBalance {
  return {
    participantId: input.participantId,
    name: input.name,
    owedCents: input.owedCents,
    paidCents: input.paidCents,
    outstandingCents: Math.max(
      0,
      input.balanceCents ?? input.owedCents - input.paidCents,
    ),
  }
}

function isPaidGuest(balance: GuestBalance): boolean {
  return balance.owedCents > 0 && balance.outstandingCents === 0
}

export function countPaidGuests(balances: GuestBalance[]): number {
  return balances.filter(isPaidGuest).length
}

function sumCents<T>(values: T[], pick: (value: T) => number): number {
  return values.reduce((sum, value) => sum + pick(value), 0)
}

function firstIncompleteEditorStep(input: BillCollectionInput): BillStepNumber {
  const completion = getBillStepCompletion(input)
  for (const step of [1, 2, 3] as const) {
    if (!completion[step]) return step
  }
  return 4
}

export function buildBillCollectionFields(
  input: BillCollectionInput,
): BillCollectionFields {
  const totals = calculateBillTotals(input)

  const guestBalances = input.participants
    .filter(
      (participant) =>
        !isHostParticipant(participant.id, input.hostParticipantId),
    )
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((participant) => {
      const participantTotals = totals.byParticipant[participant.id]
      return toGuestBalance({
        participantId: participant.id,
        name: participant.name,
        owedCents: participantTotals.owedCents,
        paidCents: participantTotals.paidCents,
        balanceCents: participantTotals.balanceCents,
      })
    })

  return {
    outstandingCents: sumCents(guestBalances, (b) => b.outstandingCents),
    collectedCents: sumCents(guestBalances, (b) =>
      Math.max(0, Math.min(b.paidCents, b.owedCents)),
    ),
    guestBalances,
    prepared: isPreparedBillFromParticipants(input),
    firstIncompleteStep: firstIncompleteEditorStep(input),
    freeUnitCount: countFreeUnits(input.items, input.assignments),
    hasPricedItems: hasPricedItems(input.items),
    guestCount: guestBalances.length,
    paidGuestCount: countPaidGuests(guestBalances),
  }
}

interface NextActionInput {
  prepared: boolean
  outstandingCents: number
}

export function deriveBillNextAction(
  input: NextActionInput & { status: 'draft' },
): OpenBillNextAction
export function deriveBillNextAction(
  input: NextActionInput & { status: 'draft' | 'final' },
): BillNextAction
export function deriveBillNextAction(
  input: NextActionInput & { status: 'draft' | 'final' },
): BillNextAction {
  if (input.status === 'final') return 'done'
  if (!input.prepared) return 'finish'
  return input.outstandingCents > 0 ? 'collect' : 'close'
}

/**
 * Short Bulgarian hint for a `finish` bill: the first Prepared bill conjunct
 * that is missing, or null when the bill is prepared.
 */
export function describeMissingForBill(input: {
  restaurantName: string
  hasPricedItems: boolean
  freeUnitCount: number
}): string | null {
  if (!isRestaurantReady(input.restaurantName)) return 'Липсва ресторант'
  if (!input.hasPricedItems) return 'Няма редове с цена'
  if (input.freeUnitCount > 0) {
    return input.freeUnitCount === 1
      ? '1 неразпределена'
      : `${input.freeUnitCount} неразпределени`
  }
  return null
}

function collapseName(name: string): string {
  return name.normalize('NFC').trim().replace(/\s+/g, ' ')
}

/** Key for merging the same person across bills by name. */
export function normalizeDebtorKey(name: string): string {
  return collapseName(name).toLowerCase()
}

/** Money for a seat that is on its way: only the Host's confirm is missing. */
export interface WaitingSeat<TSeatId extends string = string> {
  participantId: TSeatId
  cents: number
}

export interface DebtorBill<TBillId extends string = string> {
  billId: TBillId
  restaurantName: string
  date: number
  outstandingCents: number
  /** Part of `outstandingCents` that waits for the Host; absent when none. */
  waitingCents?: number
  shareToken?: string
}

export interface Debtor<TBillId extends string = string> {
  key: string
  /** First-seen display name. */
  name: string
  outstandingCents: number
  /** Sum of the bills' `waitingCents`; absent when none. */
  waitingCents?: number
  /** Sorted by outstanding desc. */
  bills: DebtorBill<TBillId>[]
}

export interface DebtorBillInput<TBillId extends string = string> {
  billId: TBillId
  restaurantName: string
  date: number
  shareToken?: string
  guestBalances: GuestBalance[]
  waitingSeats?: readonly WaitingSeat[]
}

/** What of a seat's debt waits for the Host; a Share may have shrunk since. */
function waitingOf(
  balance: GuestBalance,
  waitingSeats: readonly WaitingSeat[],
): number {
  return Math.min(
    balance.outstandingCents,
    sumCents(
      waitingSeats.filter(
        (seat) => seat.participantId === balance.participantId,
      ),
      (seat) => seat.cents,
    ),
  )
}

/**
 * The balances of a bill that is still being put together, cut to the money
 * that waits for the Host: the Shares may still move, sent money is there.
 */
export function onlyWaitingBalances(
  balances: GuestBalance[],
  waitingSeats: readonly WaitingSeat[],
): GuestBalance[] {
  return balances
    .map((balance) => ({
      ...balance,
      outstandingCents: waitingOf(balance, waitingSeats),
    }))
    .filter((balance) => balance.outstandingCents > 0)
}

function addWaiting(to: { waitingCents?: number }, cents: number) {
  if (cents > 0) to.waitingCents = (to.waitingCents ?? 0) + cents
}

/**
 * People who still owe the Host, merged by name across bills
 * (`normalizeDebtorKey`), sorted by outstanding desc then name.
 */
export function aggregateDebtors<TBillId extends string = string>(
  bills: DebtorBillInput<TBillId>[],
): Debtor<TBillId>[] {
  const byKey = new Map<string, Debtor<TBillId>>()

  for (const bill of bills) {
    for (const balance of bill.guestBalances) {
      if (balance.outstandingCents <= 0) continue

      const key = normalizeDebtorKey(balance.name)
      let debtor = byKey.get(key)
      if (!debtor) {
        debtor = {
          key,
          name: collapseName(balance.name),
          outstandingCents: 0,
          bills: [],
        }
        byKey.set(key, debtor)
      }
      debtor.outstandingCents += balance.outstandingCents
      const waitingCents = waitingOf(balance, bill.waitingSeats ?? [])
      addWaiting(debtor, waitingCents)

      const existing = debtor.bills.find((b) => b.billId === bill.billId)
      if (existing) {
        existing.outstandingCents += balance.outstandingCents
        addWaiting(existing, waitingCents)
        continue
      }
      debtor.bills.push({
        billId: bill.billId,
        restaurantName: bill.restaurantName,
        date: bill.date,
        outstandingCents: balance.outstandingCents,
        ...(waitingCents > 0 ? { waitingCents } : {}),
        ...(bill.shareToken !== undefined
          ? { shareToken: bill.shareToken }
          : {}),
      })
    }
  }

  const debtors = [...byKey.values()]
  for (const debtor of debtors) {
    debtor.bills.sort(
      (a, b) => b.outstandingCents - a.outstandingCents || b.date - a.date,
    )
  }
  return debtors.sort(
    (a, b) =>
      b.outstandingCents - a.outstandingCents ||
      a.name.localeCompare(b.name, 'bg'),
  )
}

/**
 * The part of a debtor's debt to remind them of: without the money that
 * already waits for the Host. Null when all of it waits.
 */
export function debtToRemind<TBillId extends string>(
  debtor: Debtor<TBillId>,
): Debtor<TBillId> | null {
  const left = <T extends { outstandingCents: number; waitingCents?: number }>({
    waitingCents = 0,
    ...rest
  }: T) => ({ ...rest, outstandingCents: rest.outstandingCents - waitingCents })
  const bills = debtor.bills
    .map(left)
    .filter((bill) => bill.outstandingCents > 0)
  return bills.length > 0 ? { ...left(debtor), bills } : null
}
