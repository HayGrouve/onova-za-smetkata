import { describe, expect, it } from 'vitest'
import {
  deriveHostOnboardingGuidance,
  guidanceForEditorStep,
  isEditorStepGuidanceComplete,
  isEligibleForAutomaticOnboarding,
  isPreparedBill,
  stepBarGuidanceLabel,
} from './host-onboarding'
import {
  HOST_ONBOARDING_CONTENT_ROUTE,
  HOST_ONBOARDING_SCAN,
  HOST_ONBOARDING_SHARE,
} from './host-onboarding-messages'

const baseBill = {
  restaurantName: '',
  restaurantFromOcr: false,
  hostParticipantName: 'Цветомир',
  guestCount: 0,
  items: [] as { id: string; unitPriceCents: number; quantity: number }[],
  assignments: [] as {
    itemId: string
    participantId: string
    unitIndex: number
  }[],
  receiptUploaded: false,
  receiptScanning: false,
  scanReviewOpen: false,
}

describe('isEligibleForAutomaticOnboarding', () => {
  it('is eligible with no bills and notStarted lifecycle', () => {
    expect(
      isEligibleForAutomaticOnboarding({
        lifecycle: 'notStarted',
        billCount: 0,
      }),
    ).toBe(true)
  })

  it('is ineligible once any bill exists', () => {
    expect(
      isEligibleForAutomaticOnboarding({
        lifecycle: 'notStarted',
        billCount: 1,
      }),
    ).toBe(false)
  })

  it('is ineligible after skip or completion', () => {
    expect(
      isEligibleForAutomaticOnboarding({
        lifecycle: 'skipped',
        billCount: 0,
      }),
    ).toBe(false)
  })
})

describe('deriveHostOnboardingGuidance', () => {
  it('starts with content route choice', () => {
    const steps = deriveHostOnboardingGuidance({
      bill: baseBill,
      dismissedHintIds: [],
    })
    expect(steps[0]).toMatchObject({
      id: 'content-route',
      done: false,
      title: HOST_ONBOARDING_CONTENT_ROUTE.title,
    })
  })

  it('shows scan review guidance while OCR sheet is open', () => {
    const steps = deriveHostOnboardingGuidance({
      bill: {
        ...baseBill,
        contentRoute: 'scan',
        scanReviewOpen: true,
      },
      dismissedHintIds: [],
    })
    expect(guidanceForEditorStep(steps, 1, [])).toMatchObject({
      id: 'scan-review',
    })
  })

  it('prompts to run OCR after receipt upload', () => {
    const steps = deriveHostOnboardingGuidance({
      bill: {
        ...baseBill,
        contentRoute: 'scan',
        receiptUploaded: true,
      },
      dismissedHintIds: [],
    })
    expect(guidanceForEditorStep(steps, 1, [])).toMatchObject({
      id: 'scan-run-ocr',
      title: HOST_ONBOARDING_SCAN.runOcrTitle,
    })
  })

  it('shows processing guidance while OCR runs', () => {
    const steps = deriveHostOnboardingGuidance({
      bill: {
        ...baseBill,
        contentRoute: 'scan',
        receiptUploaded: true,
        receiptScanning: true,
      },
      dismissedHintIds: [],
    })
    expect(guidanceForEditorStep(steps, 1, [])).toMatchObject({
      id: 'scan-processing',
      title: 'Разпознаване на бележката…',
    })
  })
})

describe('isPreparedBill', () => {
  it('needs a restaurant, priced items and every Unit held — no Guest seat', () => {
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

describe('first-run order: scan, share, watch claims, leftovers, payments', () => {
  const lined = {
    ...baseBill,
    contentRoute: 'scan' as const,
    restaurantName: 'Механа',
    restaurantFromOcr: true,
    items: [{ id: 'i1', unitPriceCents: 500, quantity: 2 }],
  }
  const active = (
    bill: Parameters<typeof deriveHostOnboardingGuidance>[0]['bill'],
  ) =>
    deriveHostOnboardingGuidance({ bill, dismissedHintIds: [] }).find(
      (step) => !step.done,
    )?.id

  it('asks to share the link once the lines are in, with nobody named', () => {
    expect(active(lined)).toBe('share')
  })

  it('says names are not needed only while Guests may add themselves', () => {
    const shareBody = (
      bill: Parameters<typeof deriveHostOnboardingGuidance>[0]['bill'],
    ) =>
      deriveHostOnboardingGuidance({ bill, dismissedHintIds: [] }).find(
        (step) => step.id === 'share',
      )?.body
    expect(shareBody(lined)).toBe(HOST_ONBOARDING_SHARE.body)
    expect(shareBody({ ...lined, guestsMayAdd: true })).toBe(
      HOST_ONBOARDING_SHARE.body,
    )
    expect(shareBody({ ...lined, guestsMayAdd: false })).toBe(
      HOST_ONBOARDING_SHARE.bodyNamesOnly,
    )
  })

  it('never asks for names before sharing', () => {
    const ids = deriveHostOnboardingGuidance({
      bill: lined,
      dismissedHintIds: [],
    }).map((step) => step.id)
    expect(ids).not.toContain('participants')
    expect(ids.indexOf('share')).toBeLessThan(ids.indexOf('allocation'))
  })

  it('then waits for people to claim, then the leftovers, then payments', () => {
    const shared = { ...lined, sharedAt: 1 }
    expect(active(shared)).toBe('claims')
    const joined = { ...shared, guestCount: 1 }
    expect(active(joined)).toBe('allocation')
    const allocated = {
      ...joined,
      assignments: [
        { itemId: 'i1', participantId: 'g1', unitIndex: 0 },
        { itemId: 'i1', participantId: 'g1', unitIndex: 1 },
      ],
    }
    expect(active(allocated)).toBe('review')
  })

  it('share is the next step from the lines even before anything is assigned', () => {
    const share = deriveHostOnboardingGuidance({
      bill: lined,
      dismissedHintIds: [],
    }).find((step) => step.id === 'share')
    expect(share?.step).toBe(3)
    expect(share?.anchor).toBe('share')
  })
})

describe('stepBarGuidanceLabel', () => {
  it('points at the next step when the visible one has nothing left to teach', () => {
    const steps = deriveHostOnboardingGuidance({
      bill: {
        ...baseBill,
        contentRoute: 'manual',
        restaurantName: 'Механа',
        items: [{ id: 'i1', unitPriceCents: 500, quantity: 1 }],
        guestCount: 0,
      },
      dismissedHintIds: [],
    })
    const label = stepBarGuidanceLabel({
      steps,
      currentStep: 1,
      dismissedHintIds: [],
      stepLabels: ['Сметка', 'Участници', 'Разпределение', 'Плащания'],
    })
    // Names are optional: from the lines the next step is the table, to share.
    expect(label).toEqual({
      kind: 'pointer',
      step: 3,
      label: 'Разпределение',
    })
  })
})

describe('isEditorStepGuidanceComplete', () => {
  it('is false for step 1 until content route, restaurant, and items are done', () => {
    const dismissed: string[] = []
    const beforeRoute = deriveHostOnboardingGuidance({
      bill: baseBill,
      dismissedHintIds: dismissed,
    })
    expect(isEditorStepGuidanceComplete(beforeRoute, 1, dismissed)).toBe(false)

    const manual = deriveHostOnboardingGuidance({
      bill: { ...baseBill, contentRoute: 'manual' },
      dismissedHintIds: dismissed,
    })
    expect(isEditorStepGuidanceComplete(manual, 1, dismissed)).toBe(false)

    const named = deriveHostOnboardingGuidance({
      bill: {
        ...baseBill,
        contentRoute: 'manual',
        restaurantName: 'Механа',
      },
      dismissedHintIds: dismissed,
    })
    expect(isEditorStepGuidanceComplete(named, 1, dismissed)).toBe(false)

    const ready = deriveHostOnboardingGuidance({
      bill: {
        ...baseBill,
        contentRoute: 'manual',
        restaurantName: 'Механа',
        items: [{ id: 'i1', unitPriceCents: 500, quantity: 1 }],
      },
      dismissedHintIds: dismissed,
    })
    expect(isEditorStepGuidanceComplete(ready, 1, dismissed)).toBe(true)
  })
})

describe('items guidance', () => {
  it('asks for items on step 1 after the restaurant', () => {
    const steps = deriveHostOnboardingGuidance({
      bill: { ...baseBill, contentRoute: 'manual', restaurantName: 'Механа' },
      dismissedHintIds: [],
    })
    expect(guidanceForEditorStep(steps, 1, [])).toMatchObject({
      id: 'items',
      step: 1,
    })
  })

  it('flags items without a price', () => {
    const steps = deriveHostOnboardingGuidance({
      bill: {
        ...baseBill,
        contentRoute: 'manual',
        restaurantName: 'Механа',
        items: [{ id: 'i1', unitPriceCents: 0, quantity: 1 }],
      },
      dismissedHintIds: [],
    })
    expect(steps.find((step) => step.id === 'items')).toMatchObject({
      done: false,
      body: 'Без цена артикулът не влиза в дяловете.',
    })
  })
})
