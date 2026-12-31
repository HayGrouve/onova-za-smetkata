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

describe('host-onboarding', () => {
  it('checks automatic eligibility, prepared bills, and step-1 guidance completion', () => {
    expect(
      isEligibleForAutomaticOnboarding({
        lifecycle: 'notStarted',
        billCount: 0,
      }),
    ).toBe(true)
    expect(
      isEligibleForAutomaticOnboarding({
        lifecycle: 'notStarted',
        billCount: 1,
      }),
    ).toBe(false)
    expect(
      isEligibleForAutomaticOnboarding({ lifecycle: 'skipped', billCount: 0 }),
    ).toBe(false)

    const bill = {
      restaurantName: 'Механа',
      items: [{ id: 'i1', unitPriceCents: 500, quantity: 1 }],
      assignments: [{ itemId: 'i1', participantId: 'host', unitIndex: 0 }],
    }
    expect(isPreparedBill(bill)).toBe(true)
    expect(isPreparedBill({ ...bill, assignments: [] })).toBe(false)
    expect(isPreparedBill({ ...bill, restaurantName: ' ' })).toBe(false)

    const step1Done = (ctx: HostOnboardingBillContext) =>
      isEditorStepGuidanceComplete(
        deriveHostOnboardingGuidance({ bill: ctx, dismissedHintIds: [] }),
        1,
        [],
      )
    expect(step1Done(emptyBill)).toBe(false)
    expect(step1Done({ ...lined, restaurantName: '' })).toBe(false)
    expect(step1Done(lined)).toBe(true)
    expect(
      guidanceForEditorStep(
        deriveHostOnboardingGuidance({
          bill: emptyBill,
          dismissedHintIds: ['scan-upload'],
        }),
        1,
        ['scan-upload'],
      )?.id,
    ).toBe('restaurant')
  })

  it('walks first-run steps in order (lines → share → claims → allocation → review) and adapts hints', () => {
    expect(active(emptyBill)?.id).toBe('scan-upload')
    expect(active({ ...lined, restaurantName: '' })?.id).toBe('restaurant')
    expect(active(lined)).toMatchObject({
      id: 'share',
      text: HOST_ONBOARDING_HINTS.share,
    })
    expect(active({ ...lined, guestsMayAdd: false })?.text).toBe(
      HOST_ONBOARDING_HINTS.shareNamesOnly,
    )
    expect(active(lined, ['share'])?.id).toBe('allocation')
    expect(
      active({
        ...lined,
        items: [{ id: 'i1', unitPriceCents: 0, quantity: 1 }],
      })?.text,
    ).toBe(HOST_ONBOARDING_HINTS.missingPrice)

    // Silent scan/wait states carry no duplicate hint text
    const scanning = active({
      ...emptyBill,
      receiptUploaded: true,
      receiptScanning: true,
    })
    expect(scanning?.id).toBe('scan-processing')
    expect(scanning?.text).toBeUndefined()
    const waiting = active({ ...lined, shared: true })
    expect(waiting?.id).toBe('claims')
    expect(waiting?.text).toBeUndefined()

    const claiming = { ...lined, shared: true, guestCount: 2 }
    expect(active(claiming)?.text).toBe(HOST_ONBOARDING_HINTS.claims)
    expect(active({ ...claiming, paymentsWaiting: true })?.text).toBe(
      HOST_ONBOARDING_HINTS.claimsPaying,
    )
    expect(active({ ...claiming, guestsHadChance: true })?.id).toBe(
      'allocation',
    )
    expect(active({ ...claiming, assignments: everythingTaken })?.id).toBe(
      'review',
    )
  })

  it('guestsHadTheirChance distinguishes settled tables from silent Guests and counts from share time', () => {
    const sat = 1_000_000
    const guests = [
      { id: 'g1', seatedAt: sat },
      { id: 'g2', seatedAt: sat },
    ]
    expect(
      guestsHadTheirChance({
        guests: [],
        claims: [],
        sharedAt: sat,
        now: sat + TABLE_SILENT_MS * 5,
      }),
    ).toBe(false)

    // All guests claimed -> short settle window
    const allClaimed = [
      { participantId: 'g1', takenAt: sat + 10 },
      { participantId: 'g2', takenAt: sat + 60_000 },
    ]
    expect(
      guestsHadTheirChance({
        guests,
        claims: allClaimed,
        now: sat + 60_000 + TABLE_SETTLED_MS - 1,
      }),
    ).toBe(false)
    expect(
      guestsHadTheirChance({
        guests,
        claims: allClaimed,
        now: sat + 60_000 + TABLE_SETTLED_MS,
      }),
    ).toBe(true)

    // Unclaimed guest -> waits full silent window, counted from sharedAt when shared later
    expect(
      guestsHadTheirChance({
        guests,
        claims: [{ participantId: 'g1', takenAt: sat + 10 }],
        now: sat + 10 + TABLE_SETTLED_MS,
      }),
    ).toBe(false)
    expect(
      guestsHadTheirChance({
        guests,
        claims: [{ participantId: 'g1', takenAt: sat + 10 }],
        now: sat + 10 + TABLE_SILENT_MS,
      }),
    ).toBe(true)
    const later = sat + TABLE_SILENT_MS * 3
    expect(
      guestsHadTheirChance({
        guests,
        claims: [],
        sharedAt: later - 1000,
        now: later,
      }),
    ).toBe(false)
  })
})
