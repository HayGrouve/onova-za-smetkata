import { describe, expect, it } from 'vitest'
import {
  RECEIPT_IMAGE_MAX_BYTES,
  RECEIPT_IMAGE_MESSAGES,
  RECEIPT_SCAN_MIN_BYTES,
  receiptImageProblem,
  receiptScanProblem,
  scanFailureKind,
} from './receipt-image'

describe('receiptImageProblem', () => {
  it('accepts the photo types a phone produces', () => {
    for (const type of [
      'image/jpeg',
      'image/png',
      'image/webp',
      'image/heic',
    ]) {
      expect(receiptImageProblem({ size: 3_000_000, type })).toBeNull()
    }
  })

  it('refuses drawings and formats the scanner cannot read', () => {
    for (const type of ['image/svg+xml', 'image/gif', 'image/tiff', '']) {
      expect(receiptImageProblem({ size: 1000, type })).toBe(
        RECEIPT_IMAGE_MESSAGES.unsupported,
      )
    }
  })

  it('refuses a photo too big to send for reading', () => {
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
  })
})

describe('receiptScanProblem', () => {
  it('reads a photo the scanner takes', () => {
    expect(receiptScanProblem({ size: 800_000, type: 'image/jpeg' })).toBeNull()
  })

  it('refuses a file too small to hold a legible receipt', () => {
    expect(
      receiptScanProblem({
        size: RECEIPT_SCAN_MIN_BYTES - 1,
        type: 'image/png',
      }),
    ).toBe(RECEIPT_IMAGE_MESSAGES.tooSmall)
    expect(
      receiptScanProblem({ size: RECEIPT_SCAN_MIN_BYTES, type: 'image/png' }),
    ).toBeNull()
  })

  it('refuses what the upload refuses', () => {
    expect(receiptScanProblem({ size: 800_000, type: 'image/gif' })).toBe(
      RECEIPT_IMAGE_MESSAGES.unsupported,
    )
  })
})

describe('scanFailureKind', () => {
  it('blames the photo when another photo is needed', () => {
    for (const message of [
      RECEIPT_IMAGE_MESSAGES.tooSmall,
      RECEIPT_IMAGE_MESSAGES.noLines,
      RECEIPT_IMAGE_MESSAGES.unsupported,
      RECEIPT_IMAGE_MESSAGES.tooLarge,
    ]) {
      expect(scanFailureKind(message)).toBe('photo')
    }
  })

  it('calls a reading error passing, so the same photo can be tried again', () => {
    expect(scanFailureKind(RECEIPT_IMAGE_MESSAGES.scanFailed)).toBe('transient')
    expect(scanFailureKind(undefined)).toBe('transient')
  })
})
