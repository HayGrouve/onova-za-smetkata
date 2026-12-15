/**
 * Receipt photos go to Gemini as inline data, which caps the whole request at
 * 20 MB; base64 adds a third, so 12 MB leaves room for the prompt.
 */
export const RECEIPT_IMAGE_MAX_BYTES = 12 * 1024 * 1024

/** Photo types Gemini reads (HEIC is converted to JPEG before upload). */
const RECEIPT_IMAGE_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/heic',
  'image/heif',
])

/**
 * A smaller file cannot hold a legible receipt (a phone photo is hundreds of
 * KB): reading it would only spend an OCR call.
 */
export const RECEIPT_SCAN_MIN_BYTES = 2 * 1024

export const RECEIPT_IMAGE_MESSAGES = {
  unsupported: 'Поддържат се само изображения (JPEG, PNG, HEIC).',
  tooLarge: 'Снимката е по-голяма от 12 MB. Избери по-малка снимка.',
  tooSmall: 'Снимката е твърде малка, за да се прочете. Снимай я пак отблизо.',
  noLines:
    'Не намерихме редове на снимката. Снимай бележката отблизо и изцяло.',
  scanFailed:
    'Неуспешно разпознаване на бележката. Опитай отново или с по-ясна снимка.',
} as const

/** Why a receipt photo cannot be read, or null when it can. */
export function receiptImageProblem(image: {
  size: number
  type: string
}): string | null {
  if (!RECEIPT_IMAGE_TYPES.has(image.type)) {
    return RECEIPT_IMAGE_MESSAGES.unsupported
  }
  if (image.size > RECEIPT_IMAGE_MAX_BYTES) {
    return RECEIPT_IMAGE_MESSAGES.tooLarge
  }
  return null
}

/**
 * `receiptImageProblem` for a stored file. One without a type may still turn
 * out to be a photo, so it passes: the read checks it again once downloaded.
 */
export function storedImageProblem(file: {
  size: number
  contentType?: string
}): string | null {
  return receiptImageProblem({
    size: file.size,
    type: file.contentType ?? 'image/jpeg',
  })
}

/**
 * Why a stored receipt photo is not worth reading, or null when it is: what
 * the upload refuses, plus a file too small to be a photo of a receipt.
 */
export function receiptScanProblem(image: {
  size: number
  type: string
}): string | null {
  const problem = receiptImageProblem(image)
  if (problem) return problem
  if (image.size < RECEIPT_SCAN_MIN_BYTES)
    return RECEIPT_IMAGE_MESSAGES.tooSmall
  return null
}

/**
 * Whether a failed read is the photo's fault (another photo is needed) or a
 * passing error (reading the same photo again may work).
 */
export function scanFailureKind(
  errorMessage: string | undefined,
): 'photo' | 'transient' {
  const photoProblems: readonly string[] = [
    RECEIPT_IMAGE_MESSAGES.unsupported,
    RECEIPT_IMAGE_MESSAGES.tooLarge,
    RECEIPT_IMAGE_MESSAGES.tooSmall,
    RECEIPT_IMAGE_MESSAGES.noLines,
  ]
  return errorMessage !== undefined && photoProblems.includes(errorMessage)
    ? 'photo'
    : 'transient'
}
