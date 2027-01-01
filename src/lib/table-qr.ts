/**
 * Whether „Маса“ shows the QR code or the lines. It starts with the QR and
 * folds by itself at the first payment; what the Host picks by hand wins from
 * then on, for this bill in this visit (another phase, a reload).
 */
type TableQrChoice = 'open' | 'folded'

const KEY_PREFIX = 'table-qr:'

// Beside the storage, for a browser that blocks it.
const choices = new Map<string, TableQrChoice | null>()
const listeners = new Set<() => void>()

export function subscribeTableQr(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function readTableQrChoice(billId: string): TableQrChoice | null {
  const known = choices.get(billId)
  if (known !== undefined) return known
  let stored: string | null = null
  try {
    stored = sessionStorage.getItem(KEY_PREFIX + billId)
  } catch {
    // Storage blocked: remembered until a reload.
  }
  const choice = stored === 'open' || stored === 'folded' ? stored : null
  choices.set(billId, choice)
  return choice
}

export function setTableQrChoice(billId: string, choice: TableQrChoice | null) {
  choices.set(billId, choice)
  try {
    if (choice) sessionStorage.setItem(KEY_PREFIX + billId, choice)
    else sessionStorage.removeItem(KEY_PREFIX + billId)
  } catch {
    // As above.
  }
  for (const listener of listeners) listener()
}

/** `anyPayment`: one is recorded, or a Guest sent one. */
export function isTableQrOpen(
  choice: TableQrChoice | null,
  anyPayment: boolean,
): boolean {
  return choice === null ? !anyPayment : choice === 'open'
}
