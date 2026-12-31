import { describe, expect, it } from 'vitest'
import {
  RECEIPT_IMAGE_MAX_BYTES,
  RECEIPT_IMAGE_MESSAGES,
  RECEIPT_SCAN_MIN_BYTES,
  receiptImageProblem,
  receiptScanProblem,
  scanFailureKind,
} from './receipt-image'

describe('receipt-image', () => {
  it('validates allowed image MIME types and min/max byte limits, and classifies photo vs transient errors', () => {
    for (const type of [
      'image/jpeg',
      'image/png',
      'image/webp',
      'image/heic',
    ]) {
      expect(receiptImageProblem({ size: 3_000_000, type })).toBeNull()
    }
    for (const type of ['image/svg+xml', 'image/gif', 'image/tiff', '']) {
      expect(receiptImageProblem({ size: 1000, type })).toBe(
        RECEIPT_IMAGE_MESSAGES.unsupported,
      )
    }
    expect(
      receiptImageProblem({
        size: RECEIPT_IMAGE_MAX_BYTES,
        type: 'image/jpeg',
      }),
    ).toBeNull()
    expect(
      receiptImageProblem({
        size: RECEIPT_IMAGE_MAX_BYTES + 1,
        type: 'image/jpeg',
      }),
    ).toBe(RECEIPT_IMAGE_MESSAGES.tooLarge)

    expect(
      receiptScanProblem({
        size: RECEIPT_SCAN_MIN_BYTES - 1,
        type: 'image/png',
      }),
    ).toBe(RECEIPT_IMAGE_MESSAGES.tooSmall)
    expect(
      receiptScanProblem({ size: RECEIPT_SCAN_MIN_BYTES, type: 'image/png' }),
    ).toBeNull()

    for (const msg of [
      RECEIPT_IMAGE_MESSAGES.tooSmall,
      RECEIPT_IMAGE_MESSAGES.noLines,
      RECEIPT_IMAGE_MESSAGES.unsupported,
      RECEIPT_IMAGE_MESSAGES.tooLarge,
    ]) {
      expect(scanFailureKind(msg)).toBe('photo')
    }
    expect(scanFailureKind(RECEIPT_IMAGE_MESSAGES.scanFailed)).toBe('transient')
    expect(scanFailureKind(undefined)).toBe('transient')
  })
})
