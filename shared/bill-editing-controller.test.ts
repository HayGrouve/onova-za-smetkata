import { describe, expect, it } from 'vitest'
import {
  clampBillEditorStep,
  fromBillEditorDateInputValue,
  resolveOcrRestaurantApply,
  shouldRedirectFinalBillToSummary,
  toBillEditorDateInputValue,
} from './bill-editing-controller'

describe('bill-editing-controller', () => {
  it('applies OCR restaurant name once when empty and never overwrites an existing or typed name', () => {
    expect(
      resolveOcrRestaurantApply({
        scanId: 'scan_1',
        extractedRestaurantName: ' Механа ',
        appliedScanId: null,
        currentRestaurantName: '',
      }),
    ).toEqual({ restaurantName: 'Механа', appliedScanId: 'scan_1' })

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

  it('clamps editor steps, redirects finalized bills off edit steps, and round-trips calendar dates', () => {
    expect(clampBillEditorStep(3)).toBe(3)
    expect(clampBillEditorStep('5')).toBe(1)
    expect(shouldRedirectFinalBillToSummary('final', 1)).toBe(true)
    expect(shouldRedirectFinalBillToSummary('final', 4)).toBe(false)
    expect(shouldRedirectFinalBillToSummary('draft', 2)).toBe(false)

    const value = toBillEditorDateInputValue(Date.UTC(2026, 6, 7))
    expect(value).toBe('2026-07-07')
    expect(fromBillEditorDateInputValue(value)).toBe(
      new Date(2026, 6, 7).getTime(),
    )
  })
})
