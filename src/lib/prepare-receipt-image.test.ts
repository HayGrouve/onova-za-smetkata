import { describe, expect, it } from 'vitest'
import {
  RECEIPT_IMAGE_MAX_BYTES,
  RECEIPT_IMAGE_MESSAGES,
} from '../../shared/receipt-image'
import {
  needsHeicConversion,
  prepareReceiptImage,
} from './prepare-receipt-image'

describe('prepare-receipt-image', () => {
  it('detects HEIC by MIME or extension, normalizes image/jpg, and rejects SVG/GIF or oversized photos', async () => {
    expect(
      needsHeicConversion(
        new File(['x'], 'photo.heic', { type: 'image/heic' }),
      ),
    ).toBe(true)
    expect(
      needsHeicConversion(new File(['x'], 'IMG_1234.HEIC', { type: '' })),
    ).toBe(true)
    expect(
      needsHeicConversion(new File(['x'], 'photo.jpg', { type: 'image/jpeg' })),
    ).toBe(false)

    const png = new File(['x'], 'photo.png', { type: 'image/png' })
    await expect(prepareReceiptImage(png)).resolves.toEqual({
      blob: png,
      contentType: 'image/png',
    })
    const jpg = new File(['x'], 'photo.jpg', { type: 'image/jpg' })
    await expect(prepareReceiptImage(jpg)).resolves.toEqual({
      blob: jpg,
      contentType: 'image/jpeg',
    })

    for (const [name, type] of [
      ['receipt.svg', 'image/svg+xml'],
      ['receipt.gif', 'image/gif'],
    ]) {
      await expect(
        prepareReceiptImage(new File(['<svg/>'], name, { type })),
      ).rejects.toThrow(RECEIPT_IMAGE_MESSAGES.unsupported)
    }
    const huge = new File(
      [new Uint8Array(RECEIPT_IMAGE_MAX_BYTES + 1)],
      'huge.jpg',
      { type: 'image/jpeg' },
    )
    await expect(prepareReceiptImage(huge)).rejects.toThrow(
      RECEIPT_IMAGE_MESSAGES.tooLarge,
    )
  })
})
