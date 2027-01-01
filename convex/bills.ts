import { paginationOptsValidator } from 'convex/server'
import { stream } from 'convex-helpers/server/stream'
import { mutation, query } from './_generated/server'
import type { Doc } from './_generated/dataModel'
import schema from './schema'
import { ConvexError, v } from 'convex/values'
import { assertBillDraft } from './lib/assertBillDraft'
import { requireAuth, requireBillOwner } from './lib/auth'
import { assertBillCanFinalize } from './lib/validateBillForFinalize'
import {
  billMatchesHomeSearch,
  HOME_BILL_SEARCH_MAX_ROWS_READ,
  normalizeHomeBillSearch,
} from './lib/billListSearch'
import {
  buildListSummaryFields,
  loadBillRelations,
  toHostBill,
} from './lib/billListSummary'
import { maySeatCreatorRename } from './lib/seats'
import {
  buildHomeOverview,
  HOME_OVERVIEW_DRAFT_LIMIT,
  homeOverviewValidator,
  readStoredCollectionSummary,
} from './lib/homeOverview'
import type { HomeOverviewDraft } from './lib/homeOverview'
import {
  onBillFinalizing,
  pendingPayRequestOf,
  seatsWaitingElsewhere,
} from './lib/payRequest'
import { endGuestSessionsForBill, findGuest } from './lib/guestSession'
import {
  assertShareToken,
  billIdFromLink,
  toGuestVisibleBill,
} from './lib/guestAccess'
import { firstZodIssueMessage } from '../shared/validation/errors'
import { payerInstead } from '../shared/covering-payment'
import { parseBillMetadataPatch } from '../shared/bill-metadata-schema'
import { defaultBillName } from '../shared/default-bill-name'
import { createShareToken } from './lib/shareToken'
import { calculateBillTotals } from '../shared/bill-calculations'
import { isAwaitingHostConfirmation } from '../shared/combined-payment'
import { sentBySeat } from '../shared/overpay'
import { buildSeatLedger } from '../shared/live-receipt'
import {
  billContextOf,
  toBillCalculationSnapshot,
} from '../shared/bill-calculation-snapshot'
import { markExtrasTyped } from './lib/receiptExtras'
import { touchBill } from './lib/touchBill'
import { loadWaitingSeats } from './lib/waitingSeats'
import { deleteBillWithRelations } from './lib/deleteBill'
import { createBillForOwner, findUntouchedDraft } from './lib/createBill'
import { mergesOfSeats } from './lib/seatHandoff'

export const listWithSummary = query({
  args: {
    paginationOpts: paginationOptsValidator,
    status: v.optional(v.union(v.literal('draft'), v.literal('final'))),
    search: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const userId = await requireAuth(ctx)
    const normalizedSearch = normalizeHomeBillSearch(args.search)

    const status = args.status
    // A stream filters before paginating, so a search page holds matches
    // rather than whichever twenty bills happened to be newest.
    const bills = stream(ctx.db, schema).query('bills')
    const ordered =
      status === undefined
        ? bills
            .withIndex('by_ownerId_updatedAt', (q) => q.eq('ownerId', userId))
            .order('desc')
        : bills
            .withIndex('by_ownerId_status_updatedAt', (q) =>
              q.eq('ownerId', userId).eq('status', status),
            )
            .order('desc')

    const result = normalizedSearch
      ? await ordered
          .filterWith(async (bill) =>
            billMatchesHomeSearch(bill, normalizedSearch),
          )
          .paginate({
            ...args.paginationOpts,
            maximumRowsRead: HOME_BILL_SEARCH_MAX_ROWS_READ,
          })
      : await ordered.paginate(args.paginationOpts)

    return {
      ...result,
      page: result.page.map((bill) => ({
        bill: toHostBill(bill),
        participantNames: bill.listParticipantNames ?? [],
        billTotalCents: bill.listBillTotalCents ?? 0,
        totalOutstandingCents:
          bill.status === 'draft' ? null : (bill.listOutstandingCents ?? 0),
      })),
    }
  },
})

/**
 * Collection-first home: what Guests still owe across open (draft) bills,
 * who owes it, and each draft's next action. Host-only; nothing beyond `get`.
 */
export const homeOverview = query({
  args: {},
  returns: homeOverviewValidator,
  handler: async (ctx) => {
    const userId = await requireAuth(ctx)
    const recent = await ctx.db
      .query('bills')
      .withIndex('by_ownerId_status_updatedAt', (q) =>
        q.eq('ownerId', userId).eq('status', 'draft'),
      )
      .order('desc')
      .take(HOME_OVERVIEW_DRAFT_LIMIT + 1)

    const drafts: HomeOverviewDraft[] = []
    for (const bill of recent.slice(0, HOME_OVERVIEW_DRAFT_LIMIT)) {
      const summary =
        readStoredCollectionSummary(bill) ??
        buildListSummaryFields(bill, await loadBillRelations(ctx, bill._id))
      drafts.push({
        bill,
        summary,
        // Only a bill nobody touched since the field exists needs the read.
        waitingSeats:
          bill.listWaitingSeats ??
          (summary.listOutstandingCents > 0
            ? await loadWaitingSeats(ctx, bill._id)
            : []),
      })
    }

    return buildHomeOverview(drafts, recent.length > HOME_OVERVIEW_DRAFT_LIMIT)
  },
})

export const get = query({
  args: { billId: v.id('bills') },
  handler: async (ctx, args) => {
    const bill = await requireBillOwner(ctx, args.billId)
    const relations = await loadBillRelations(ctx, args.billId)
    return { bill: toHostBill(bill), ...relations }
  },
})

export const getForGuest = query({
  args: {
    // A string: a mangled link must still answer „invalid link“.
    billId: v.string(),
    shareToken: v.string(),
    sessionToken: v.optional(v.string()),
    /**
     * The seats this phone remembers (own seat, then Covered seats): only
     * Host merges of these come back, never the rest of the table's.
     */
    seatIds: v.optional(v.array(v.string())),
  },
  handler: async (ctx, args) => {
    const billId = billIdFromLink(ctx, args.billId)
    const bill = await assertShareToken(ctx, billId, args.shareToken)

    const { participants, items, assignments, payments } =
      await loadBillRelations(ctx, billId)

    const guest = args.sessionToken
      ? await findGuest(ctx, {
          billId,
          sessionToken: args.sessionToken,
        })
      : null
    const mySeatIds = guest?.seatIds ?? []
    // „Поправи името“: the server decides, so a Host rename or merge takes it
    // away on this phone at once.
    const ownSeat = guest ? await ctx.db.get(guest.session.participantId) : null
    const mayRenameSelf =
      bill.status === 'draft' &&
      ownSeat !== null &&
      args.sessionToken !== undefined &&
      (await maySeatCreatorRename(ctx, ownSeat, args.sessionToken))
    const myPayments = payments.filter((payment) =>
      mySeatIds.includes(payment.participantId),
    )

    const { calculationInput } = toBillCalculationSnapshot(
      { participants, items, assignments, payments },
      billContextOf(bill),
    )
    const totals = calculateBillTotals(calculationInput)
    // A Guest phone sees its own Sent transfer, never another phone's.
    const ownRequest = guest
      ? await pendingPayRequestOf(ctx, guest.session)
      : null
    const ledger = buildSeatLedger({
      totals,
      sentRequests:
        ownRequest && isAwaitingHostConfirmation(ownRequest)
          ? [ownRequest]
          : [],
      // Overpay shows only on the phone it goes back to, and a seat's
      // payments only on its own phone.
      payments,
      phoneSeatIds: mySeatIds,
      hostParticipantId: bill.hostParticipantId,
    })
    const seatMerges = mergesOfSeats(bill.seatMerges ?? [], args.seatIds ?? [])
    const remembered = [
      ...(args.seatIds ?? []),
      ...seatMerges.map((merge) => merge.intoId as string),
    ]
    const nameOf = (id: string | undefined) =>
      participants.find((p) => p._id === id)?.name
    const participantBalances = participants.map((p) => ({
      participantId: p._id,
      name: p.name,
      ...ledger[p._id],
    }))

    return {
      bill: toGuestVisibleBill(bill),
      hostParticipantId: bill.hostParticipantId,
      participants,
      /** Host merges of this phone's remembered seats (`seatIds`). */
      seatMerges,
      /**
       * On a closed bill, which takes no more taps: the remembered seats
       * someone else paid for. A phone that marked a payment it never heard of
       * tells the Guest (`getTransferArrival` does that while it is open). Who
       * paid is named only to the phone that holds the seat.
       */
      coveredSeats:
        bill.status === 'final'
          ? participants.flatMap((p) => {
              if (!remembered.includes(p._id)) return []
              const payerId = payerInstead(payments, p._id, [])
              return payerId
                ? [
                    {
                      participantId: p._id,
                      payerName:
                        (mySeatIds.includes(p._id)
                          ? nameOf(payerId)
                          : undefined) ?? 'Друг гост',
                    },
                  ]
                : []
            })
          : [],
      mayRenameSelf,
      items,
      assignments,
      myPayments,
      mySeatIds,
      participantBalances,
      /** Seats another phone's transfer pays for, until the Host settles it. */
      waitingTransferSeatIds: guest
        ? await seatsWaitingElsewhere(ctx, guest.session)
        : [],
      /** What this phone sent, for itself and for others. */
      sentByMeCents: guest
        ? sentBySeat(payments, guest.session.participantId)
        : 0,
    }
  },
})

export const create = mutation({
  args: {},
  handler: async (ctx) => {
    const ownerId = await requireAuth(ctx)
    const owner = await ctx.db.get(ownerId)
    if (!owner) {
      throw new ConvexError('Потребителят не е намерен.')
    }
    const untouched = await findUntouchedDraft(ctx, owner)
    if (untouched) {
      const now = Date.now()
      // It starts now, whenever it was first opened.
      await ctx.db.patch(untouched, { date: now, updatedAt: now })
      return untouched
    }
    return await createBillForOwner(ctx, owner)
  },
})

export const update = mutation({
  args: {
    billId: v.id('bills'),
    restaurantName: v.optional(v.string()),
    date: v.optional(v.number()),
    note: v.optional(v.string()),
    tipCents: v.optional(v.number()),
    discountCents: v.optional(v.number()),
    serviceCents: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const { billId, restaurantName, date, note, ...amounts } = args

    const bill = await requireBillOwner(ctx, billId)
    assertBillDraft(bill)

    const rawPatch = {
      ...(restaurantName !== undefined ? { restaurantName } : {}),
      ...(date !== undefined ? { date } : {}),
      ...(note !== undefined ? { note } : {}),
      ...amounts,
    }

    const parsed = parseBillMetadataPatch(rawPatch)
    if (!parsed.success) {
      throw new ConvexError(
        firstZodIssueMessage(parsed.error, 'Невалидни данни за сметката'),
      )
    }

    const normalized = parsed.data

    await ctx.db.patch(billId, {
      updatedAt: Date.now(),
      ...(normalized.restaurantName !== undefined
        ? {
            restaurantName: normalized.restaurantName,
            restaurantNameIsDefault: undefined,
          }
        : normalized.date !== undefined && bill.restaurantNameIsDefault
          ? { restaurantName: defaultBillName(normalized.date) }
          : {}),
      ...(normalized.date !== undefined ? { date: normalized.date } : {}),
      ...(note !== undefined ? { note: normalized.note } : {}),
      ...(normalized.tipCents !== undefined
        ? { tipCents: normalized.tipCents }
        : {}),
      ...(normalized.discountCents !== undefined
        ? { discountCents: normalized.discountCents }
        : {}),
      ...(normalized.serviceCents !== undefined
        ? { serviceCents: normalized.serviceCents }
        : {}),
    })
    await markExtrasTyped(ctx, bill, normalized)

    await touchBill(ctx, billId)
  },
})

/** What to write on a bill that still has no name; nothing when it has one. */
function defaultNameFor(bill: Doc<'bills'>) {
  return bill.restaurantName.trim()
    ? {}
    : {
        restaurantName: defaultBillName(bill.date),
        restaurantNameIsDefault: true,
      }
}

/**
 * The bill goes to the table without a name: it gets „Сметка 31.12“, so
 * neither that step nor closing waits for one. Never touches a name it has.
 */
export const fillDefaultName = mutation({
  args: { billId: v.id('bills') },
  handler: async (ctx, args) => {
    const bill = await requireBillOwner(ctx, args.billId)
    if (bill.status === 'final' || bill.restaurantName.trim()) return
    await ctx.db.patch(args.billId, defaultNameFor(bill))
    await touchBill(ctx, args.billId)
  },
})

export const finalize = mutation({
  args: { billId: v.id('bills') },
  handler: async (ctx, args) => {
    const bill = await requireBillOwner(ctx, args.billId)
    // Already closed (a double tap, a second tab): its place in the history
    // and the phones reading it stay as they are.
    if (bill.status === 'final') return

    const { participants, items, assignments, payments } =
      await loadBillRelations(ctx, args.billId)

    const { calculationInput } = toBillCalculationSnapshot(
      { participants, items, assignments, payments },
      billContextOf(bill),
    )

    assertBillCanFinalize(calculationInput)
    // Money still to give back does not block: the Host was asked once and
    // chose to close (the Guest left it, or keeps the change).
    await onBillFinalizing(ctx, args.billId)

    await ctx.db.patch(args.billId, {
      status: 'final',
      updatedAt: Date.now(),
      ...defaultNameFor(bill),
    })
    await touchBill(ctx, args.billId)
    await endGuestSessionsForBill(ctx, args.billId)
  },
})

/**
 * „Обнови линка“: a new link, and the old one stops at once. Works on a
 * closed bill too, where it is the way to withdraw a link from everyone who
 * still has it; nothing else on a closed bill changes, its place in the
 * history included.
 */
export const rotateShareToken = mutation({
  args: { billId: v.id('bills') },
  handler: async (ctx, args) => {
    const bill = await requireBillOwner(ctx, args.billId)
    const shareToken = createShareToken()
    await ctx.db.patch(args.billId, {
      shareToken,
      ...(bill.status === 'draft' ? { updatedAt: Date.now() } : {}),
    })
    // The old link is revoked now, not when the phones' heartbeats lapse.
    await endGuestSessionsForBill(ctx, args.billId)
    return { shareToken }
  },
})

/** The Host lets Guests add their own seat from the link, or stops it. */
export const setGuestsMayAdd = mutation({
  args: { billId: v.id('bills'), allowed: v.boolean() },
  handler: async (ctx, args) => {
    const bill = await requireBillOwner(ctx, args.billId)
    assertBillDraft(bill)
    // Absent means allowed, so turning it back on clears the field.
    await ctx.db.patch(args.billId, {
      guestsMayAdd: args.allowed ? undefined : false,
    })
  },
})

export const remove = mutation({
  args: { billId: v.id('bills') },
  handler: async (ctx, args) => {
    const bill = await requireBillOwner(ctx, args.billId)
    await deleteBillWithRelations(ctx, bill)
  },
})
