import { describe, expect, it } from 'vitest'
import {
  buildBillEditorDerivedState,
  clampBillEditorStep,
  fromBillEditorDateInputValue,
  isReceiptUploadedForEditor,
  resolveOcrRestaurantApply,
  shouldRedirectFinalBillToSummary,
  toBillEditorDateInputValue,
} from './bill-editing-controller'

describe('clampBillEditorStep', () => {
  it('accepts steps 1–4 and defaults invalid values to 1', () => {
    expect(clampBillEditorStep(1)).toBe(1)
    expect(clampBillEditorStep(2)).toBe(2)
    expect(clampBillEditorStep(3)).toBe(3)
    expect(clampBillEditorStep(4)).toBe(4)
    expect(clampBillEditorStep(undefined)).toBe(1)
    expect(clampBillEditorStep('5')).toBe(1)
  })
})

describe('shouldRedirectFinalBillToSummary', () => {
  it('redirects draft bills only when not already on step 4', () => {
    expect(shouldRedirectFinalBillToSummary('final', 1)).toBe(true)
    expect(shouldRedirectFinalBillToSummary('final', 4)).toBe(false)
    expect(shouldRedirectFinalBillToSummary('draft', 2)).toBe(false)
  })
})

describe('bill editor date helpers', () => {
  it('round-trips a calendar date', () => {
    const ms = Date.UTC(2026, 6, 7)
    const value = toBillEditorDateInputValue(ms)
    expect(value).toBe('2026-07-07')
    expect(fromBillEditorDateInputValue(value)).toBe(
      new Date(2026, 6, 7).getTime(),
    )
  })
})

describe('buildBillEditorDerivedState', () => {
  const relations = {
    participants: [
      { id: 'host', name: 'Иван', sortOrder: 0 },
      { id: 'guest', name: 'Мария', sortOrder: 1 },
    ],
    items: [
      {
        id: 'i1',
        name: 'Салата',
        unitPriceCents: 1200,
        quantity: 1,
      },
    ],
    assignments: [{ itemId: 'i1', participantId: 'guest', unitIndex: 0 }],
  }

  it('derives the subtotal and host context from relations', () => {
    const derived = buildBillEditorDerivedState({
      relations,
      hostParticipantId: 'host',
    })

    expect(derived.itemsSubtotalCents).toBe(1200)
    expect(derived.guestCount).toBe(1)
  })
})

describe('resolveOcrRestaurantApply', () => {
  it('applies OCR restaurant name once when bill name is empty', () => {
    expect(
      resolveOcrRestaurantApply({
        scanId: 'scan_1',
        extractedRestaurantName: ' Механа ',
        appliedScanId: null,
        currentRestaurantName: '',
      }),
    ).toEqual({
      restaurantName: 'Механа',
      appliedScanId: 'scan_1',
    })
  })

  it('skips when already applied or restaurant is set', () => {
    expect(
      resolveOcrRestaurantApply({
        scanId: 'scan_1',
        extractedRestaurantName: 'Механа',
        appliedScanId: 'scan_1',
        currentRestaurantName: '',
      }),
    ).toBeNull()
    expect(
      resolveOcrRestaurantApply({
        scanId: 'scan_1',
        extractedRestaurantName: 'Механа',
        appliedScanId: null,
        currentRestaurantName: 'Бар',
      }),
    ).toBeNull()
  })

  it('never overwrites a name the Host is still typing', () => {
    expect(
      resolveOcrRestaurantApply({
        scanId: 'scan_1',
        extractedRestaurantName: 'Механа',
        appliedScanId: null,
        currentRestaurantName: '',
        restaurantNameDraft: 'Бар',
      }),
    ).toBeNull()
  })
})

describe('isReceiptUploadedForEditor', () => {
  it('counts a receipt on the bill or one just uploaded on this phone', () => {
    expect(
      isReceiptUploadedForEditor({
        receiptCount: 0,
        receiptUploadedForGuidance: false,
      }),
    ).toBe(false)
    expect(
      isReceiptUploadedForEditor({
        receiptCount: 2,
        receiptUploadedForGuidance: false,
      }),
    ).toBe(true)
    expect(
      isReceiptUploadedForEditor({
        receiptCount: 0,
        receiptUploadedForGuidance: true,
      }),
    ).toBe(true)
  })
})
