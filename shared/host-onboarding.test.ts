import { describe, expect, it } from 'vitest'
import {
  TABLE_SETTLED_MS,
  TABLE_SILENT_MS,
  currentGuidanceStep,
  deriveHostOnboardingGuidance,
  guestsHadTheirChance,
  guidanceForEditorStep,
  isEditorStepGuidanceComplete,
  isEligibleForAutomaticOnboarding,
  isPreparedBill,
} from './host-onboarding'
import type { HostOnboardingBillContext } from './host-onboarding'
import { HOST_ONBOARDING_HINTS } from './host-onboarding-messages'

const emptyBill: HostOnboardingBillContext = {
  restaurantName: '',
  guestCount: 0,
  items: [],
  assignments: [],
  receiptUploaded: false,
  receiptScanning: false,
  scanReviewOpen: false,
  shared: false,
  guestsHadChance: false,
  paymentsWaiting: false,
}
const lined: HostOnboardingBillContext = {
  ...emptyBill,
  restaurantName: 'Механа',
  receiptUploaded: true,
  items: [{ id: 'i1', unitPriceCents: 500, quantity: 2 }],
}
const everythingTaken = [
  { itemId: 'i1', participantId: 'g1', unitIndex: 0 },
  { itemId: 'i1', participantId: 'g1', unitIndex: 1 },
]

const active = (bill: HostOnboardingBillContext, dismissed: string[] = []) =>
  currentGuidanceStep(
    deriveHostOnboardingGuidance({ bill, dismissedHintIds: dismissed }),
    dismissed,
  )

describe('isEligibleForAutomaticOnboarding', () => {
  it('is only for a Host with no bills who has not been asked', () => {
    const eligible = (
      lifecycle: Parameters<
        typeof isEligibleForAutomaticOnboarding
      >[0]['lifecycle'],
      billCount: number,
    ) => isEligibleForAutomaticOnboarding({ lifecycle, billCount })
    expect(eligible('notStarted', 0)).toBe(true)
    expect(eligible('notStarted', 1)).toBe(false)
    expect(eligible('skipped', 0)).toBe(false)
  })
})

describe('isPreparedBill', () => {
  it('needs a restaurant, priced items and every Unit held, no Guest seat', () => {
    const bill = {
      restaurantName: 'Механа',
      items: [{ id: 'i1', unitPriceCents: 500, quantity: 1 }],
      assignments: [{ itemId: 'i1', participantId: 'host', unitIndex: 0 }],
    }
    expect(isPreparedBill(bill)).toBe(true)
    expect(isPreparedBill({ ...bill, assignments: [] })).toBe(false)
    expect(isPreparedBill({ ...bill, restaurantName: ' ' })).toBe(false)
  })
})

describe('first-run order: lines, share, watch claims, leftovers, payments', () => {
  it('walks the bill one step at a time', () => {
    expect(active(emptyBill)?.id).toBe('scan-upload')
    expect(active({ ...lined, restaurantName: '' })?.id).toBe('restaurant')
    // Nobody has to be named before sharing.
    expect(active(lined)?.id).toBe('share')
    const shared = { ...lined, shared: true }
    expect(active(shared)?.id).toBe('claims')
    expect(
      active({ ...shared, guestCount: 1, assignments: everythingTaken })?.id,
    ).toBe('review')
  })

  it('never calls lines leftovers just because the first Guest sat down', () => {
    const joined = { ...lined, shared: true, guestCount: 1 }
    expect(active(joined)?.id).toBe('claims')
    expect(active({ ...joined, guestsHadChance: true })?.id).toBe('allocation')
  })

  it('asks to confirm, not to wait, while payments wait', () => {
    const claiming = { ...lined, shared: true, guestCount: 2 }
    expect(active(claiming)?.text).toBe(HOST_ONBOARDING_HINTS.claims)
    expect(active({ ...claiming, paymentsWaiting: true })?.text).toBe(
      HOST_ONBOARDING_HINTS.claimsPaying,
    )
  })

  it('has nobody to wait for once the Host waves sharing away', () => {
    expect(active(lined, ['share'])?.id).toBe('allocation')
  })

  it('says how Guests get in, by whether they may add themselves', () => {
    expect(active(lined)?.text).toBe(HOST_ONBOARDING_HINTS.share)
    expect(active({ ...lined, guestsMayAdd: false })?.text).toBe(
      HOST_ONBOARDING_HINTS.shareNamesOnly,
    )
  })

  it('asks for a price only on lines that lack one', () => {
    const unpriced = [{ id: 'i1', unitPriceCents: 0, quantity: 1 }]
    expect(active({ ...lined, items: unpriced })?.text).toBe(
      HOST_ONBOARDING_HINTS.missingPrice,
    )
  })
})

describe('what the page already says', () => {
  it.each([
    ['scan-processing', { receiptUploaded: true, receiptScanning: true }],
    ['scan-review', { receiptUploaded: true, scanReviewOpen: true }],
    ['scan-run-ocr', { receiptUploaded: true }],
  ])('%s has no line of its own', (id, state) => {
    const step = active({ ...emptyBill, ...state })
    expect(step?.id).toBe(id)
    expect(step?.text).toBeUndefined()
  })

  it('waiting for the first Guest has no line: the dock says it', () => {
    expect(active({ ...lined, shared: true })?.text).toBeUndefined()
  })
})

describe('guestsHadTheirChance', () => {
  const sat = 1_000_000
  const guests = [
    { id: 'g1', seatedAt: sat },
    { id: 'g2', seatedAt: sat },
  ]
  const took = (participantId: string, takenAt: number) => ({
    participantId,
    takenAt,
  })

  it('needs a Guest', () => {
    expect(
      guestsHadTheirChance({
        guests: [],
        claims: [],
        sharedAt: sat,
        now: sat + TABLE_SILENT_MS * 5,
      }),
    ).toBe(false)
  })

  it('comes soon after the last move when every Guest holds something', () => {
    const claims = [took('g1', sat + 10), took('g2', sat + 60_000)]
    const at = (now: number) => guestsHadTheirChance({ guests, claims, now })
    expect(at(sat + 60_000 + TABLE_SETTLED_MS - 1)).toBe(false)
    expect(at(sat + 60_000 + TABLE_SETTLED_MS)).toBe(true)
  })

  it('waits longer for a Guest who holds nothing', () => {
    const claims = [took('g1', sat + 10)]
    const at = (now: number) => guestsHadTheirChance({ guests, claims, now })
    expect(at(sat + 10 + TABLE_SETTLED_MS)).toBe(false)
    expect(at(sat + 10 + TABLE_SILENT_MS)).toBe(true)
  })

  it('counts names typed long ago from when the link went out', () => {
    const now = sat + TABLE_SILENT_MS * 3
    expect(guestsHadTheirChance({ guests, claims: [], now })).toBe(true)
    expect(
      guestsHadTheirChance({ guests, claims: [], sharedAt: now - 1000, now }),
    ).toBe(false)
  })
})

describe('isEditorStepGuidanceComplete', () => {
  it('needs lines, their prices and the restaurant on step 1', () => {
    const complete = (bill: HostOnboardingBillContext) =>
      isEditorStepGuidanceComplete(
        deriveHostOnboardingGuidance({ bill, dismissedHintIds: [] }),
        1,
        [],
      )
    expect(complete(emptyBill)).toBe(false)
    expect(complete({ ...emptyBill, restaurantName: 'Механа' })).toBe(false)
    expect(complete({ ...lined, restaurantName: '' })).toBe(false)
    expect(complete(lined)).toBe(true)
  })

  it('shows a dismissed line no more', () => {
    const steps = deriveHostOnboardingGuidance({
      bill: emptyBill,
      dismissedHintIds: ['scan-upload'],
    })
    expect(guidanceForEditorStep(steps, 1, ['scan-upload'])?.id).toBe(
      'restaurant',
    )
  })
})
