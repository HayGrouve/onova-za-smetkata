import { defineSchema, defineTable } from 'convex/server'
import { v } from 'convex/values'

export const extractedItemValidator = v.object({
  name: v.string(),
  unitPriceCents: v.number(),
  quantity: v.number(),
  confidence: v.union(v.literal('high'), v.literal('low')),
})

export const rateSourceValidator = v.union(
  v.literal('fixed'),
  v.literal('ecb'),
  v.literal('host'),
)

/**
 * A receipt in another currency (`shared/receipt-currency.ts`): what it says
 * in its own, in hundredths, and the rate its euro amounts were made with.
 */
export const foreignReadValidator = v.object({
  /** ISO code; empty when the photo does not tell. */
  currency: v.string(),
  /** How much of it one euro is; absent when no rate was known. */
  perEur: v.optional(v.number()),
  rateSource: v.optional(rateSourceValidator),
  /** The day of an ECB rate, „2026-12-24“. */
  rateDate: v.optional(v.string()),
  items: v.array(extractedItemValidator),
  receiptTotal: v.optional(v.number()),
  discount: v.number(),
  service: v.number(),
})

/** The ECB's daily list: how much of each currency one euro is. */
export const ecbRatesValidator = v.object({
  date: v.string(),
  rates: v.record(v.string(), v.number()),
})

/** What stays with a receipt whose lines went in from another currency. */
export const receiptCurrencyValidator = v.object({
  currency: v.string(),
  /** Absent: the Host typed the prices in euro. */
  perEur: v.optional(v.number()),
  rateSource: v.optional(rateSourceValidator),
  rateDate: v.optional(v.string()),
  /** The total printed on it, in hundredths of its currency. */
  receiptTotal: v.optional(v.number()),
})

/** A line as a read put it on the bill. */
export const importedLineValidator = v.object({
  itemId: v.id('items'),
  name: v.string(),
  unitPriceCents: v.number(),
  quantity: v.number(),
})

export default defineSchema({
  users: defineTable({
    clerkSubject: v.string(),
    name: v.optional(v.string()),
    image: v.optional(v.string()),
    email: v.optional(v.string()),
    /** Retired Username (`Потребителско име`); kept so existing rows validate. */
    username: v.optional(v.string()),
    /**
     * Host Pro billing mirror, written by the Stripe sync (`billing.ts`) and
     * read by `lib/hostTier.ts`. `'pro'` once the Host has a Stripe
     * subscription, else `'free'`.
     */
    plan: v.optional(v.union(v.literal('free'), v.literal('pro'))),
    /** Stripe subscription status, as Stripe reports it. */
    subscriptionStatus: v.optional(v.string()),
    currentPeriodEnd: v.optional(v.number()),
    graceUntil: v.optional(v.number()),
    cancelAtPeriodEnd: v.optional(v.boolean()),
    stripeCustomerId: v.optional(v.string()),
    stripeSubscriptionId: v.optional(v.string()),
    /** When the Stripe state behind the mirror was fetched; older syncs are dropped. */
    billingSyncedAt: v.optional(v.number()),
  })
    .index('by_clerkSubject', ['clerkSubject'])
    .index('email', ['email'])
    .index('by_stripeCustomerId', ['stripeCustomerId']),

  /** Stripe webhook event ids already handled (deliveries repeat). */
  processedWebhookEvents: defineTable({
    eventId: v.string(),
    processedAt: v.number(),
  })
    .index('by_eventId', ['eventId'])
    .index('by_processedAt', ['processedAt']),

  bills: defineTable({
    ownerId: v.id('users'),
    restaurantName: v.string(),
    /**
     * The name is „Сметка 31.12“, filled in because nobody typed one: a name
     * the Host types or a receipt prints takes its place, a new date moves it.
     */
    restaurantNameIsDefault: v.optional(v.boolean()),
    date: v.number(),
    note: v.optional(v.string()),
    status: v.union(v.literal('draft'), v.literal('final')),
    tipCents: v.optional(v.number()),
    /**
     * Discount („Отстъпка“, a positive amount that comes off) and service
     * charge („Такса обслужване“) of the whole bill: what the receipts print
     * plus or instead what the Host typed (`shared/receipt-extras.ts`).
     * Absent is 0, as on every bill from before them.
     */
    discountCents: v.optional(v.number()),
    serviceCents: v.optional(v.number()),
    shareToken: v.optional(v.string()),
    listBillTotalCents: v.optional(v.number()),
    listOutstandingCents: v.optional(v.number()),
    listParticipantNames: v.optional(v.array(v.string())),
    /**
     * Collection summary for the home screen (`shared/bill-collection.ts`).
     * Written by `touchBill`; `backfill:refreshBillListSummaries` fills old bills.
     */
    listCollectedCents: v.optional(v.number()),
    listGuestBalances: v.optional(
      v.array(
        v.object({
          participantId: v.id('participants'),
          name: v.string(),
          owedCents: v.number(),
          paidCents: v.number(),
          // With shortfalls settled per sender; older summaries lack it.
          balanceCents: v.optional(v.number()),
        }),
      ),
    ),
    listPrepared: v.optional(v.boolean()),
    listFirstIncompleteStep: v.optional(v.number()),
    /** Units nobody has taken. */
    listFreeUnitCount: v.optional(v.number()),
    /** Lines with a free Unit: only on bills not touched since the above. */
    listUnassignedItemCount: v.optional(v.number()),
    listHasPricedItems: v.optional(v.boolean()),
    /**
     * Names of the seats Guests added themselves, kept out of the Host's
     * recent names. Written by `touchBill`; absent when there are none.
     */
    listGuestAddedNames: v.optional(v.array(v.string())),
    /**
     * Money marked as sent (or promised in cash) that waits for the Host, per
     * seat, so home never nags people who already paid. Written by `touchBill`
     * (`convex/lib/waitingSeats.ts`); absent on a bill not touched since.
     */
    listWaitingSeats: v.optional(
      v.array(
        v.object({ participantId: v.id('participants'), cents: v.number() }),
      ),
    ),
    /**
     * Whether Guests may add their own seat from the join link. Absent means
     * yes: every bill allows it until the Host turns it off.
     */
    guestsMayAdd: v.optional(v.boolean()),
    /**
     * Recent Host merges, newest last: a phone whose seat was merged away is
     * told which seat it became. Capped (see `lib/seatHandoff.ts`).
     */
    seatMerges: v.optional(
      v.array(
        v.object({
          fromId: v.id('participants'),
          fromName: v.string(),
          intoId: v.id('participants'),
          /** Not a merge: a removed seat the Host brought back („Отмени“). */
          restored: v.optional(v.literal(true)),
        }),
      ),
    ),
    /**
     * Session tokens (hashed) the Host freed a seat from („Освободи
     * мястото“), with the seat. From its own seat (`covered` unset) the token
     * may not claim on its own for a while; from a Covered seat it only may
     * not cover that seat again for that while. Pruned on every free (see
     * `lib/seatHandoff.ts`).
     */
    freedSessions: v.optional(
      v.array(
        v.object({
          tokenHash: v.string(),
          freedAt: v.number(),
          seatId: v.id('participants'),
          covered: v.optional(v.literal(true)),
        }),
      ),
    ),
    /**
     * A phone took a seat from the link at least once (`guestSessions.ts`).
     * Stays when that phone goes quiet or leaves, so „Без линк“ never takes a
     * bill away from someone. Absent on bills joined only before the field.
     */
    joinedFromLink: v.optional(v.literal(true)),
    /** Participant seat for the Host; set at bill create. */
    hostParticipantId: v.optional(v.id('participants')),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_updatedAt', ['updatedAt'])
    .index('by_ownerId_updatedAt', ['ownerId', 'updatedAt'])
    .index('by_ownerId_status_updatedAt', ['ownerId', 'status', 'updatedAt'])
    .index('by_shareToken', ['shareToken']),

  /**
   * A receipt photo on a bill; a bill holds several (e.g. three shops for one
   * party). Each is scanned on its own and its lines imported into the bill.
   */
  billReceipts: defineTable({
    billId: v.id('bills'),
    storageId: v.id('_storage'),
    createdAt: v.number(),
    /** When this receipt's lines were last imported. */
    importedAt: v.optional(v.number()),
    /** The total printed on the receipt, from the scan last imported. */
    receiptTotalCents: v.optional(v.number()),
    /** Its part of the bill's discount and service charge, from that scan. */
    discountCents: v.optional(v.number()),
    serviceCents: v.optional(v.number()),
    /**
     * The Host typed the bill's amount while this receipt was on it: reading
     * it again does not add its part on top.
     */
    discountTyped: v.optional(v.literal(true)),
    serviceTyped: v.optional(v.literal(true)),
    /**
     * When the Host dropped this photo's read without taking its lines (e.g.
     * a receipt added twice): no longer waiting to be read. A new read or an
     * import clears it.
     */
    dismissedAt: v.optional(v.number()),
    /** Its own currency and the rate, when it was not in euro. */
    foreign: v.optional(receiptCurrencyValidator),
    /**
     * Its lines as they went in when the read did so by itself, so a phone
     * that was away can still offer „Махни редовете“.
     */
    linesByItself: v.optional(v.array(importedLineValidator)),
  })
    .index('by_billId', ['billId', 'createdAt'])
    .index('by_storageId', ['storageId']),

  participants: defineTable({
    billId: v.id('bills'),
    name: v.string(),
    sortOrder: v.number(),
    /** A Guest made this seat from the join link (a Self-added seat). */
    addedByGuest: v.optional(v.literal(true)),
    /**
     * SHA-256 of the session token that made a Self-added seat: only that
     * phone may rename it or drop it with „Не съм …“. Never sent to phones.
     */
    creatorTokenHash: v.optional(v.string()),
  }).index('by_billId', ['billId']),

  /**
   * What a seat held when the Host removed it, kept for „Отмени“
   * (`lib/seatUndo.ts`). Ids in it may be gone from the bill by then. Rows
   * past `SEAT_UNDO_MS` are swept; the bill takes its own along.
   */
  removedSeats: defineTable({
    billId: v.id('bills'),
    /** The seat as it was; its id is never used again. */
    seatId: v.id('participants'),
    name: v.string(),
    sortOrder: v.number(),
    addedByGuest: v.optional(v.literal(true)),
    creatorTokenHash: v.optional(v.string()),
    units: v.array(
      v.object({
        itemId: v.id('items'),
        itemName: v.string(),
        /** The line's count then: another count may renumber its Units. */
        quantity: v.number(),
        unitIndex: v.number(),
        sharedWith: v.array(v.id('participants')),
      }),
    ),
    /** Payment rows that cancelled out and went with the seat. */
    payments: v.array(
      v.object({
        participantId: v.id('participants'),
        amountCents: v.number(),
        note: v.optional(v.string()),
        paidAt: v.number(),
        paidByParticipantId: v.optional(v.id('participants')),
        refundToParticipantId: v.optional(v.id('participants')),
      }),
    ),
    /** Phones that covered the seat for their own Guest. */
    coveredBySessionIds: v.array(v.id('guestSessions')),
    /** Rejected requests the removal settled, with the time it stamped. */
    settledRejections: v.array(
      v.object({
        requestId: v.id('combinedPaymentRequests'),
        seenAt: v.number(),
      }),
    ),
    /** The money on the bill right after: anything else is new since. */
    paymentIds: v.array(v.id('payments')),
    sentRequestIds: v.array(v.id('combinedPaymentRequests')),
    removedAt: v.number(),
    /** The seat it came back as: a repeated tap gets the same answer. */
    restoredAs: v.optional(v.id('participants')),
  })
    .index('by_billId', ['billId'])
    .index('by_removedAt', ['removedAt']),

  items: defineTable({
    billId: v.id('bills'),
    name: v.string(),
    unitPriceCents: v.number(),
    quantity: v.number(),
    note: v.optional(v.string()),
    sortOrder: v.number(),
    /** The receipt this line was imported from; unset for lines typed in. */
    receiptId: v.optional(v.id('billReceipts')),
  })
    .index('by_billId', ['billId'])
    .index('by_receiptId', ['receiptId']),

  itemAssignments: defineTable({
    billId: v.id('bills'),
    itemId: v.id('items'),
    participantId: v.id('participants'),
    unitIndex: v.number(),
  })
    .index('by_itemId', ['itemId'])
    .index('by_participantId', ['participantId'])
    .index('by_billId', ['billId'])
    .index('by_itemId_participantId_unitIndex', [
      'itemId',
      'participantId',
      'unitIndex',
    ]),

  rateLimitBuckets: defineTable({
    key: v.string(),
    windowStart: v.number(),
    count: v.number(),
  })
    .index('by_key', ['key'])
    .index('by_windowStart', ['windowStart']),

  guestSessions: defineTable({
    billId: v.id('bills'),
    participantId: v.id('participants'),
    /** Covered seats: extra Participants this phone claims and pays for. */
    coveredParticipantIds: v.optional(v.array(v.id('participants'))),
    sessionToken: v.string(),
    /**
     * When the session was opened. Liveness lives in `guestSessionPresence`,
     * so heartbeats never rewrite this row (and its live queries). Only
     * sessions that predate that table are read for liveness here.
     */
    lastSeenAt: v.number(),
    createdAt: v.number(),
    /**
     * Set at insert on every session that has a `guestSessionPresence` row.
     * Missing only on sessions opened before that table existed, so
     * `by_hasPresence` finds exactly those (until `backfill:guestSessionPresence` marks them).
     */
    hasPresence: v.optional(v.literal(true)),
  })
    .index('by_billId', ['billId'])
    .index('by_sessionToken', ['sessionToken'])
    .index('by_participantId', ['participantId'])
    .index('by_lastSeenAt', ['lastSeenAt'])
    .index('by_hasPresence', ['hasPresence']),

  /**
   * The heartbeat's write target: when a Guest phone last checked in. Kept off
   * `guestSessions` so a check-in every 30 seconds does not invalidate every
   * live query that reads sessions or the bill. Only mutations and the expiry
   * sweep read it — queries never do.
   */
  guestSessionPresence: defineTable({
    sessionId: v.id('guestSessions'),
    billId: v.id('bills'),
    lastSeenAt: v.number(),
  })
    .index('by_sessionId', ['sessionId'])
    .index('by_billId', ['billId'])
    .index('by_lastSeenAt', ['lastSeenAt']),

  payments: defineTable({
    billId: v.id('bills'),
    participantId: v.id('participants'),
    amountCents: v.number(),
    note: v.optional(v.string()),
    paidAt: v.number(),
    /** Who sent it, when a confirmed Pay request paid for this seat. */
    paidByParticipantId: v.optional(v.id('participants')),
    /**
     * A refund („Върнах ги“): the Host gave overpaid money back to this
     * person. Stored as a negative `amountCents` on the overpaid seat.
     */
    refundToParticipantId: v.optional(v.id('participants')),
  })
    .index('by_billId', ['billId'])
    .index('by_participantId', ['participantId']),

  combinedPaymentRequests: defineTable({
    billId: v.id('bills'),
    payerParticipantId: v.id('participants'),
    coveredParticipantId: v.optional(v.id('participants')),
    coveredParticipantIds: v.optional(v.array(v.id('participants'))),
    payerAmountCents: v.number(),
    coveredAmountCents: v.number(),
    coveredAmountsByParticipant: v.optional(v.record(v.string(), v.number())),
    totalCents: v.number(),
    /** „Ще дам в брой“; absent is a transfer, as on every older request. */
    method: v.optional(v.literal('cash')),
    status: v.union(
      v.literal('pending'),
      v.literal('confirmed'),
      v.literal('rejected'),
      v.literal('cancelled'),
    ),
    guestSessionId: v.id('guestSessions'),
    createdAt: v.number(),
    transferInitiatedAt: v.optional(v.number()),
    resolvedAt: v.optional(v.number()),
    /** The phone dismissed „<Host> не вижда превода ти“ for this rejected request. */
    rejectionSeenAt: v.optional(v.number()),
    /** SHA-256 of the session token that sent it; only that phone sees a rejection. */
    senderTokenHash: v.optional(v.string()),
  })
    .index('by_billId_status', ['billId', 'status'])
    .index('by_guestSessionId_status', ['guestSessionId', 'status'])
    .index('by_billId_senderTokenHash', ['billId', 'senderTokenHash']),

  /**
   * Taps a Guest phone already told us about („Плати с Revolut“, „Копирай
   * IBAN“, „Ще дам в брой“), by the id the phone gave each. A phone that heard
   * no answer sends the same tap again, for up to a day: whatever became of
   * the request since, a tap with a row here is never sent twice.
   */
  payIntents: defineTable({
    billId: v.id('bills'),
    intentId: v.string(),
    /** Missing when the tap made none: nothing was owed, or it was taken back first. */
    requestId: v.optional(v.id('combinedPaymentRequests')),
    /**
     * What the Host knows of it: that request, and what they marked by hand for
     * these seats since the tap. The phone tells its Guest if it marked more.
     */
    sentCents: v.optional(v.number()),
    /** How this tap pays; missing for a transfer, as on the request. */
    method: v.optional(v.literal('cash')),
    /**
     * It made no request because this Guest had already paid for the seat: the
     * phone tells its own, who may have sent the money too.
     */
    coveredById: v.optional(v.id('participants')),
    /** The Guest took it back. */
    withdrawn: v.optional(v.literal(true)),
  })
    .index('by_billId_intentId', ['billId', 'intentId'])
    .index('by_requestId', ['requestId']),

  paymentSettings: defineTable({
    userId: v.id('users'),
    revolutUsername: v.optional(v.string()),
    iban: v.optional(v.string()),
    /** „Получател“: the full name a bank transfer needs. */
    recipientName: v.optional(v.string()),
    updatedAt: v.number(),
  }).index('by_userId', ['userId']),

  friendGroups: defineTable({
    userId: v.id('users'),
    name: v.string(),
    memberNames: v.array(v.string()),
    sortOrder: v.number(),
    updatedAt: v.number(),
  }).index('by_userId', ['userId']),

  receiptScans: defineTable({
    billId: v.id('bills'),
    /**
     * The receipt being read. Every new scan names one; scans from before
     * several receipts per bill lack it until the 30-day cleanup drops them.
     */
    receiptId: v.optional(v.id('billReceipts')),
    storageId: v.id('_storage'),
    status: v.union(
      v.literal('pending'),
      v.literal('processing'),
      v.literal('failed'),
      v.literal('done'),
    ),
    /**
     * Set when the read may go in by itself (`startScan` decides): the lines
     * the bill had then. Changed since, the read waits for the Host's check.
     */
    importIfUnchanged: v.optional(v.string()),
    extractedRestaurantName: v.optional(v.string()),
    extractedItems: v.optional(v.array(extractedItemValidator)),
    receiptTotalCents: v.optional(v.number()),
    /** The discount and service charge printed on the receipt. */
    discountCents: v.optional(v.number()),
    serviceCents: v.optional(v.number()),
    itemsTotalCents: v.optional(v.number()),
    totalsMismatch: v.optional(v.boolean()),
    /**
     * Set for a receipt not in euro. The fields above then hold its euro
     * amounts, or prices of 0 and no total while no rate is known.
     */
    foreign: v.optional(foreignReadValidator),
    errorMessage: v.optional(v.string()),
    createdAt: v.number(),
  })
    .index('by_billId', ['billId'])
    .index('by_createdAt', ['createdAt'])
    .index('by_storageId', ['storageId']),

  /**
   * A receipt read for a quick bill, which lives only on the Host's phone.
   * The photo is deleted once read; the phone takes the lines and discards
   * the row, and the cleanup cron sweeps whatever is left.
   */
  quickScans: defineTable({
    ownerId: v.id('users'),
    storageId: v.optional(v.id('_storage')),
    status: v.union(
      v.literal('pending'),
      v.literal('processing'),
      v.literal('failed'),
      v.literal('done'),
    ),
    extractedRestaurantName: v.optional(v.string()),
    extractedItems: v.optional(v.array(extractedItemValidator)),
    receiptTotalCents: v.optional(v.number()),
    discountCents: v.optional(v.number()),
    serviceCents: v.optional(v.number()),
    /** As in `receiptScans`. */
    foreign: v.optional(foreignReadValidator),
    errorMessage: v.optional(v.string()),
    createdAt: v.number(),
  })
    .index('by_createdAt', ['createdAt'])
    .index('by_storageId', ['storageId']),

  /** One row: the ECB's latest daily rates (`exchangeRates.ts`). */
  exchangeRates: defineTable({
    ...ecbRatesValidator.fields,
    fetchedAt: v.number(),
  }),

  hostOnboarding: defineTable({
    userId: v.id('users'),
    version: v.number(),
    lifecycle: v.union(
      v.literal('notStarted'),
      v.literal('active'),
      v.literal('skipped'),
      v.literal('completed'),
    ),
    guidedBillId: v.optional(v.id('bills')),
    preparedAt: v.optional(v.number()),
    sharedAt: v.optional(v.number()),
    skippedAt: v.optional(v.number()),
    completedAt: v.optional(v.number()),
    paymentCheckpointDismissed: v.boolean(),
    updatedAt: v.number(),
  }).index('by_userId', ['userId']),
})
