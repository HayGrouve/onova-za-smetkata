/**
 * The decisions behind reading receipt photos on a bill, as pure functions:
 * what a finished or failed read does, whether the photo queue moves, and
 * what the status under the photos says and offers. The hook and the status
 * component only carry them out.
 */
import {
  MAX_RECEIPTS_PER_BILL,
  importModeForUnrequestedScan,
  isWaitingToRead,
  nextReceiptToScan,
  receiptLinesGapCents,
  receiptsCheckTotal,
  receiptsGapCents,
  sameReceiptAlreadyAdded,
  shortReceipts,
} from './bill-receipts'
import type { PrintedExtras, ReceiptState } from './bill-receipts'
import { formatEur } from './format-eur'
import { receiptCurrencyNote } from './receipt-currency'
import { RECEIPT_IMAGE_MESSAGES, scanFailureKind } from './receipt-image'
import { isScanTrustworthy } from './receipt-scan-trust'
import type { ScannedLine } from './receipt-scan-trust'

export type ScanImportMode = 'add' | 'replace' | 'replaceReceipt'

/** A line on the bill. */
export interface BillLine {
  receiptId?: string
  name: string
  unitPriceCents: number
  quantity: number
  note?: string
}

/** A line as a read put it on the bill (a read sets no note). */
export interface ImportedLineState {
  name: string
  unitPriceCents: number
  quantity: number
}

/** The read this phone asked for, until it lands. */
export type ScanRequest = {
  receiptId: string
  mode: ScanImportMode
} | null

// ---------------------------------------------------------------------------
// Lines changed since a read put them in

/**
 * Whether the Host (or anyone) changed a line since a read put it in: its
 * name, price or quantity differ, or it has a note now. „Махни редовете“ leaves such
 * a line, and goes away once one exists on that receipt.
 */
export function lineChangedSinceImport(
  line: Pick<BillLine, 'name' | 'unitPriceCents' | 'quantity' | 'note'>,
  imported: ImportedLineState,
): boolean {
  return (
    line.name !== imported.name ||
    line.unitPriceCents !== imported.unitPriceCents ||
    line.quantity !== imported.quantity ||
    Boolean(line.note)
  )
}

/**
 * Whether „Махни редовете“ still takes the bill back to how it was: some of the
 * lines are there, and no line of that receipt was added by hand or changed
 * since the read put its lines in.
 */
export function undoStillFits<TId extends string>({
  imported,
  receiptId,
  lines,
}: {
  imported: ReadonlyArray<ImportedLineState & { itemId: TId }>
  receiptId: string | undefined
  lines: ReadonlyArray<BillLine & { _id: TId }>
}): boolean {
  const byId = new Map(imported.map((line) => [line.itemId, line]))
  if (!lines.some((line) => byId.has(line._id))) return false
  return !lines.some((line) => {
    const went = byId.get(line._id)
    if (!went) return receiptId !== undefined && line.receiptId === receiptId
    return lineChangedSinceImport(line, went)
  })
}

// ---------------------------------------------------------------------------
// A finished or failed read

/** A finished read, as its scan holds it. */
interface FinishedRead extends PrintedExtras {
  receiptId?: string
  items: readonly ScannedLine[]
  receiptTotalCents?: number
  foreign?: object
}

type ReceiptLine = {
  receiptId?: string
  unitPriceCents: number
  quantity: number
}

/**
 * Whether a finished read may go onto the bill with nobody checking it: its
 * photo is still unread, it repeats no receipt already in, and it can be
 * trusted (`isScanTrustworthy`). The server decides, so it holds with the
 * phone locked or away.
 */
export function readNeedsNoCheck({
  scan,
  receipts,
  lines,
}: {
  scan: FinishedRead
  receipts: readonly ReceiptState[]
  lines: readonly ReceiptLine[]
}): boolean {
  const receipt = receipts.find((r) => r._id === scan.receiptId)
  return (
    receipt !== undefined &&
    receipt.importedAt === undefined &&
    sameReceiptAlreadyAdded(
      {
        ...scan,
        receiptId: receipt._id,
        receiptTotalCents: scan.receiptTotalCents,
      },
      receipts,
      lines,
    ) === null &&
    isScanTrustworthy(scan)
  )
}

export type FinishedScanDecision =
  /** Read before its receipt's last import, and not asked for: old news. */
  | { action: 'ignore' }
  /** The Host checks it first. */
  | { action: 'review'; mode: ScanImportMode; duplicateOf: string | null }

/**
 * What a finished read left for the Host does on this phone. One that needs
 * no check never gets here: the server puts it on the bill.
 */
export function decideFinishedScan({
  scan,
  request,
  receipts,
  lines,
}: {
  scan: FinishedRead & { createdAt: number }
  request: ScanRequest
  receipts: readonly ReceiptState[]
  lines: readonly ReceiptLine[]
}): FinishedScanDecision {
  const receipt = receipts.find((r) => r._id === scan.receiptId)
  if (
    !request &&
    receipt?.importedAt !== undefined &&
    receipt.importedAt > scan.createdAt
  ) {
    return { action: 'ignore' }
  }
  const mode =
    request !== null && request.receiptId === scan.receiptId
      ? request.mode
      : importModeForUnrequestedScan(receipts, scan.receiptId)
  const duplicateOf =
    mode === 'add'
      ? sameReceiptAlreadyAdded(
          {
            receiptId: scan.receiptId,
            receiptTotalCents: scan.receiptTotalCents,
            items: scan.items,
          },
          receipts,
          lines,
        )
      : null
  return { action: 'review', mode, duplicateOf }
}

/**
 * What a failed read does. Only the read this phone asked for ends its
 * request and stops the photos still waiting; an older failure that shows
 * again changes nothing. A failure on a photo already read says so in a
 * toast (it has no place under the photos).
 */
export function decideFailedScan({
  scanReceiptId,
  request,
  receipts,
}: {
  scanReceiptId: string | undefined
  request: ScanRequest
  receipts: readonly ReceiptState[]
}): { mine: boolean; toast: boolean } {
  const mine = request !== null && request.receiptId === scanReceiptId
  const receipt = receipts.find((r) => r._id === scanReceiptId)
  return { mine, toast: mine && receipt?.importedAt !== undefined }
}

/** Why the photo waiting to be read could not be read, if it could not. */
export interface FailedRead<TId extends string = string> {
  receiptId: TId
  message: string
  /** `photo`: another photo is needed; `transient`: try the same again. */
  kind: 'photo' | 'transient'
}

/**
 * The failed read to show under the photos: the latest read failed on a
 * photo still unread, or a photo was too small to send at all.
 */
export function failedReadOf<TId extends string>({
  scanning,
  latestScan,
  receipts,
  unreadable,
}: {
  scanning: boolean
  latestScan:
    | { status: string; receiptId?: TId; errorMessage?: string }
    | null
    | undefined
  receipts: ReadonlyArray<ReceiptState & { _id: TId }>
  unreadable: ReadonlyMap<TId, string>
}): FailedRead<TId> | null {
  if (scanning) return null
  const unread = (id: string | undefined) =>
    receipts.some((r) => r._id === id && r.importedAt === undefined)
  if (
    latestScan?.status === 'failed' &&
    latestScan.receiptId !== undefined &&
    unread(latestScan.receiptId)
  ) {
    return {
      receiptId: latestScan.receiptId,
      message: latestScan.errorMessage ?? RECEIPT_IMAGE_MESSAGES.scanFailed,
      kind: scanFailureKind(latestScan.errorMessage),
    }
  }
  const receipt = receipts.find(
    (r) => r.importedAt === undefined && unreadable.has(r._id),
  )
  if (!receipt) return null
  const message = unreadable.get(receipt._id) ?? ''
  return { receiptId: receipt._id, message, kind: scanFailureKind(message) }
}

/**
 * The finished read of `receipt` still waiting for the Host's check, if any:
 * its newest finished read, made while the photo was unread or after its
 * last import (taking lines in consumes the read, so an older one is old
 * news, not a check to do). One rule for the server's list and the phone.
 * `scans` come newest first.
 */
export function waitingReadOf<TScanId extends string>({
  receipt,
  scans,
}: {
  receipt: ReceiptState
  scans: ReadonlyArray<{
    _id: TScanId
    status: string
    receiptId?: string
    createdAt: number
  }>
}): TScanId | null {
  const scan = scans.find(
    (s) => s.status === 'done' && s.receiptId === receipt._id,
  )
  if (!scan) return null
  return receipt.importedAt === undefined || receipt.importedAt < scan.createdAt
    ? scan._id
    : null
}

const CHECK_FIRST = 'Първо провери редовете на бележка'

/** „Първо провери редовете на бележка 1.“: a read held by one waiting. */
export function checkFirstCopy(receiptNumber: number | null): string {
  return receiptNumber
    ? `${CHECK_FIRST} ${receiptNumber}.`
    : `${CHECK_FIRST}та.`
}

/** `startScan` refused because another photo's read waits for its check. */
export function isCheckFirstRefusal(message: string | null): boolean {
  return message?.startsWith(CHECK_FIRST) ?? false
}

/**
 * At most one read waits for its check per bill: while one does, no read of
 * another photo starts (it would end as a second check, or drop the first).
 * The photo holding a read of `receiptId`, numbered from 1 (oldest first),
 * or null. The waiting photo's own read again replaces its read, as before.
 * One rule for `startScan` and the phone.
 */
export function readHeldBy<TId extends string>({
  receipts,
  receiptId,
}: {
  receipts: ReadonlyArray<{ _id: TId; waitingScanId?: string }>
  receiptId: string
}): { receiptId: TId; number: number } | null {
  const index = receipts.findIndex(
    (r) => r.waitingScanId !== undefined && r._id !== receiptId,
  )
  return index === -1
    ? null
    : { receiptId: receipts[index]._id, number: index + 1 }
}

// ---------------------------------------------------------------------------
// A photo's tile and its viewer

export interface ReceiptTileView {
  /** The tile's accessible name, and the viewer's title. */
  label: string
  /** The line under the photo in the viewer. */
  caption: string
  /**
   * The viewer's main button: the waiting read's check (on the waiting
   * photo, and on every other photo while it holds their reads), else a
   * read or a read again.
   */
  action: 'review' | 'read' | 'readAgain'
  /**
   * „Провери редовете“ waits: the read holding this photo is this phone's
   * own, going in by itself (no „?“ yet), so there is nothing to check.
   */
  reviewDisabled: boolean
  /** Its lines went in as euro: the Host may still say it was another currency. */
  maybeForeign: boolean
  badge: 'waiting' | 'warn' | 'done' | null
}

/**
 * What photo `index` (oldest first) says on its tile and in its viewer.
 * `waitingReceiptId` is the photo showing „?“ (none while this phone's own
 * trusted read of it goes in); the hold follows the list itself
 * (`readHeldBy`), so no read is offered that would do nothing.
 */
export function receiptTileView({
  receipts,
  index,
  lines,
  extras,
  waitingReceiptId,
  failedReceiptId,
}: {
  receipts: ReadonlyArray<ReceiptState & { waitingScanId?: string }>
  index: number
  lines: ReadonlyArray<{
    receiptId?: string
    unitPriceCents: number
    quantity: number
  }>
  extras: PrintedExtras
  waitingReceiptId: string | null
  failedReceiptId: string | null
}): ReceiptTileView {
  const receipt = receipts[index]
  const imported = receipt.importedAt !== undefined
  const gap = receiptLinesGapCents(receipt, receipts, lines, extras)
  const off = gap !== null && gap !== 0
  const waiting = waitingReceiptId === receipt._id
  const failed = !imported && failedReceiptId === receipt._id
  const dismissed = !imported && receipt.dismissedAt !== undefined
  const held = waiting ? null : readHeldBy({ receipts, receiptId: receipt._id })
  const position = `Бележка ${index + 1} от ${receipts.length}`
  const label = waiting
    ? `${position}, прочетена, чака проверка`
    : failed
      ? `${position}, не се прочете`
      : off
        ? `${position}, сумата на редовете не съвпада`
        : imported
          ? `${position}, редовете са добавени`
          : dismissed
            ? `${position}, редовете не са добавени`
            : position
  const caption = waiting
    ? 'Прочетена, чака проверка.'
    : held
      ? checkFirstCopy(held.number)
      : imported
        ? 'Редовете от нея са добавени.'
        : failed
          ? 'Не се прочете.'
          : dismissed
            ? 'Редовете от нея не са добавени.'
            : 'Още не е прочетена.'
  return {
    label,
    caption: [
      `${position}. ${caption}`,
      imported && receipt.foreign ? receiptCurrencyNote(receipt.foreign) : null,
    ]
      .filter(Boolean)
      .join(' '),
    action: waiting || held ? 'review' : imported ? 'readAgain' : 'read',
    reviewDisabled: held !== null && held.receiptId !== waitingReceiptId,
    maybeForeign: imported && !waiting && !held && !receipt.foreign,
    badge: waiting
      ? 'waiting'
      : off || failed
        ? 'warn'
        : imported
          ? 'done'
          : null,
  }
}

// ---------------------------------------------------------------------------
// The queue of photos this phone uploaded

export type QueueStep =
  /** Nothing waits. */
  | 'idle'
  /** The next photo is not listed yet. */
  | 'wait'
  /** The next photo was taken off the bill: drop it, go on. */
  | 'skip'
  /** A review, the add-or-replace question or a read waiting holds it. */
  | 'hold'
  /** The next photo was read or turned down meanwhile: drop it, read nothing. */
  | 'drop'
  /** Something is uploading or being read. */
  | 'busy'
  /** Read the next photo now. */
  | 'read'

/** Whether the queue moves on to its next photo, and how. */
export function nextQueueStep({
  head,
  receipts,
  wasListed,
  busy,
  held,
}: {
  head: string | undefined
  receipts: readonly ReceiptState[]
  /** The list showed this photo before: missing now means taken off. */
  wasListed: (receiptId: string) => boolean
  busy: boolean
  held: boolean
}): QueueStep {
  if (head === undefined) return 'idle'
  const receipt = receipts.find((r) => r._id === head)
  if (!receipt && wasListed(head)) return 'skip'
  if (held) return 'hold'
  if (!receipt) return 'wait'
  if (!isWaitingToRead(receipt)) return 'drop'
  if (busy) return 'busy'
  return 'read'
}

/**
 * „Снимай пак“ meets the next pick. Only a camera photo replaces the failed
 * one, and only while that one is still on the bill, unread and with no
 * lines. A full bill makes room just before the new photo is added (after it
 * is up); any other bill adds it first, then lets the old one go.
 */
export function planRetake<TId extends string>({
  retakeId,
  fromCamera,
  receipts,
  lines,
}: {
  retakeId: TId | null
  fromCamera: boolean
  receipts: readonly ReceiptState[]
  lines: ReadonlyArray<{ receiptId?: string }>
}): { replace: TId | null; removeFirst: boolean } {
  const replace =
    fromCamera &&
    retakeId !== null &&
    receipts.some((r) => r._id === retakeId && r.importedAt === undefined) &&
    !lines.some((line) => line.receiptId === retakeId)
      ? retakeId
      : null
  return {
    replace,
    removeFirst: replace !== null && receipts.length >= MAX_RECEIPTS_PER_BILL,
  }
}

/**
 * The queue is about to read (or reading) its next photo: counted as reading
 * so the status does not flash „not read“ for a frame.
 */
export function queueStepReads(step: QueueStep): boolean {
  return step === 'wait' || step === 'busy' || step === 'read'
}

// ---------------------------------------------------------------------------
// The status under the photos

/**
 * Lines reads just put on the bill, said in the status until the Host's next
 * action: added lines from several photos read in a row count together.
 */
export interface ImportNote {
  /** The receipts they came from, in the order they went in. */
  receiptIds: ReadonlyArray<string | undefined>
  count: number
  mode: ScanImportMode
}

/** What „Махни редовете“ did last, said in the status until the next action. */
export interface UndoNote {
  receiptIds: ReadonlyArray<string | undefined>
  removed: number
  kept: number
}

export type StatusAction =
  | { kind: 'review' }
  | { kind: 'dismiss' }
  | { kind: 'retake'; receiptId: string }
  | { kind: 'removePhoto'; receiptId: string }
  | { kind: 'retry' }
  | { kind: 'readAgain'; receiptId: string }
  | { kind: 'readUnread'; othersImported: boolean }
  /** Take a new photo (the old one went, the new one did not go up). */
  | { kind: 'camera' }
  /** The photo takes long to go up: type meanwhile, or let it go. */
  | { kind: 'typeMeanwhile' }
  | { kind: 'cancelUpload' }

export type ReadStatusState =
  | 'reading'
  | 'unreviewed'
  | 'undoing'
  | 'failed'
  | 'undone'
  | 'imported'
  | 'unread'
  | 'check'
  | 'added'
  | 'none'

export interface AddMissing {
  receiptId: string
  missingCents: number
  /** Set when several receipts are short, to tell their buttons apart. */
  number: number | null
}

export interface ReadStatus {
  state: ReadStatusState
  tone: 'muted' | 'busy' | 'warn' | 'ok'
  message: string | null
  /** A second, quieter line (while reading). */
  hint: string | null
  /** The state's own buttons, the first one leading. */
  actions: StatusAction[]
  /** One „+ Добави ред“ per receipt whose lines miss its total. */
  addMissing: AddMissing[]
  /** The lines against the printed totals, whatever the state; null when they cannot be compared. */
  check: { tone: 'ok' | 'warn'; message: string } | null
  /** The state needs the Host's eyes now; the rest stays folded with the photos. */
  onTop: boolean
  /** „Махни редовете“ for the last trusted import. */
  showUndo: boolean
  /**
   * „Махни редовете на бележка 2“ when it takes back one numbered photo,
   * else „Махни редовете“ (as the note after it: „…са махнати“).
   */
  undoLabel: string
  /** No lines and nothing being read: „Добави ред на ръка“. */
  manualLine: boolean
  /** Step 1's dock button steps back (outlined) while photos need you. */
  quietDock: boolean
}

export interface ReadStatusInput {
  receipts: readonly ReceiptState[]
  lines: ReadonlyArray<{
    receiptId?: string
    unitPriceCents: number
    quantity: number
  }>
  /** The bill's discount and service charge. */
  extras: PrintedExtras
  uploading: boolean
  /** The photo going up takes longer than it should. */
  uploadSlow: boolean
  /** Uploading, reading, or about to read the next photo. */
  reading: boolean
  readingReceiptId: string | null
  /**
   * The photo whose finished read waits for the Host's check (closed): it
   * holds every other read.
   */
  unreviewedReceiptId: string | null
  queuedReads: number
  failedRead: FailedRead | null
  undoNote: UndoNote | null
  importNote: ImportNote | null
  /** The last trusted import can still be taken back. */
  canUndo: boolean
  /** „Махни редовете“ is taking the lines off. */
  undoing: boolean
  /** A retake removed the old photo, then the new one did not go up. */
  lostRetake: boolean
}

/** „2 реда останаха: …“: what an undo did, in a sentence. */
export function undoNoteCopy(
  note: UndoNote,
  receiptNumber: number | null,
): string {
  if (note.removed === 0 && note.kept === 0) {
    return 'Редовете вече не са в сметката.'
  }
  if (note.kept === 0) {
    if (note.receiptIds.length > 1) {
      return `Редовете на ${note.receiptIds.length} бележки са махнати.`
    }
    return receiptNumber
      ? `Редовете на бележка ${receiptNumber} са махнати.`
      : 'Редовете на бележката са махнати.'
  }
  return note.kept === 1
    ? '1 ред остана: вече е взет или променен.'
    : `${note.kept} реда останаха: вече са взети или променени.`
}

/**
 * What the status under the photos says and offers. One state wins, in this
 * order: reading, „Махни редовете“ at work, a read waiting for its check, a failed
 * read or retake, what „Махни редовете“ just did, a photo not read yet, the
 * lines reads just put in, then how the lines compare with the printed totals.
 * „Махни редовете“ shows in every state but reading (and while it works), and the
 * add-missing buttons follow the short receipts alone (as the tiles' badges
 * do), whatever the state.
 */
export function readStatus(input: ReadStatusInput): ReadStatus {
  const status = readStatusOnly(input)
  const check = totalsCheck(input.receipts, input.lines, input.extras)
  return {
    ...status,
    check,
    // Lines that went in are vouched for by the sum check beside them. With
    // none (typed lines among them) the note itself has to be seen.
    onTop:
      status.state === 'imported'
        ? check === null
        : !['check', 'added', 'none'].includes(status.state),
    quietDock:
      status.state === 'reading' ||
      status.state === 'unreviewed' ||
      status.state === 'failed',
  }
}

/**
 * „11 реда добавени.“, „2 реда от бележка 2 добавени.“, „11 реда от 2
 * бележки добавени.“, „Редовете са заменени с 1 ред.“
 */
function importNoteCopy(
  note: ImportNote,
  receiptNumber: number | null,
): string {
  if (note.mode === 'add') {
    const lines = note.count === 1 ? '1 ред' : `${note.count} реда`
    const added = note.count === 1 ? 'добавен' : 'добавени'
    if (note.receiptIds.length > 1) {
      return `${lines} от ${note.receiptIds.length} бележки ${added}.`
    }
    return receiptNumber
      ? `${lines} от бележка ${receiptNumber} ${added}.`
      : `${lines} ${added}.`
  }
  return note.count === 1
    ? 'Редовете са заменени с 1 ред.'
    : `Редовете са заменени с ${note.count} реда.`
}

/** How the lines compare with the printed totals, when they can be compared. */
function totalsCheck(
  receipts: ReadStatusInput['receipts'],
  lines: ReadStatusInput['lines'],
  extras: PrintedExtras,
): { tone: 'ok' | 'warn'; message: string } | null {
  const checkTotal = receiptsCheckTotal(receipts, lines)
  const diff = receiptsGapCents(receipts, lines, extras)
  if (!checkTotal || diff === null) return null
  const hasDiscount = (extras.discountCents ?? 0) > 0
  const hasService = (extras.serviceCents ?? 0) > 0
  const hasExtras = hasDiscount || hasService
  const onPaper =
    checkTotal.receiptCount === 1 ? 'на бележката' : 'на бележките'
  return {
    tone: diff === 0 ? 'ok' : 'warn',
    message:
      diff === 0
        ? `Колкото ${onPaper}`
        : diff < 0
          ? `Липсват ${formatEur(-diff)} до сумата ${onPaper}. Има ли пропуснат ред или ${hasService ? 'по-голяма такса' : 'такса'}?`
          : `${hasExtras ? 'Сметката е' : 'Редовете са'} с ${formatEur(diff)} повече от сумата ${onPaper}. Има ли излишен ред или ${hasDiscount ? 'по-голяма отстъпка' : 'отстъпка'}?`,
  }
}

function readStatusOnly(
  input: ReadStatusInput,
): Omit<ReadStatus, 'quietDock' | 'check' | 'onTop'> {
  const { receipts, lines, extras } = input
  const numberOf = (receiptId: string | null | undefined) => {
    const index = receipts.findIndex((r) => r._id === receiptId)
    return receipts.length > 1 && index !== -1 ? index + 1 : null
  }
  const short = shortReceipts(receipts, lines, extras)
  const undoIds = input.importNote?.receiptIds ?? []
  const undoNumber = undoIds.length === 1 ? numberOf(undoIds[0]) : null
  const base = {
    hint: null,
    actions: [] as StatusAction[],
    addMissing: short.map(({ receiptId, missingCents }) => ({
      receiptId,
      missingCents,
      number: short.length > 1 ? numberOf(receiptId) : null,
    })),
    showUndo: input.canUndo && !input.reading && !input.undoing,
    undoLabel: undoNumber
      ? `Махни редовете на бележка ${undoNumber}`
      : 'Махни редовете',
    manualLine: lines.length === 0 && !input.reading,
  }

  if (input.uploading && input.uploadSlow) {
    return {
      ...base,
      state: 'reading',
      tone: 'busy',
      message: 'Снимката се качва бавно. Връзката е слаба.',
      hint: 'Изчакай тук или продължи с редовете на ръка.',
      actions: [
        // With lines on the bill „Добави ред“ is right under them.
        ...(lines.length === 0 ? [{ kind: 'typeMeanwhile' as const }] : []),
        { kind: 'cancelUpload' },
      ],
    }
  }
  if (input.reading) {
    const number = numberOf(input.readingReceiptId)
    return {
      ...base,
      state: 'reading',
      tone: 'busy',
      message: input.uploading
        ? 'Качваме снимката…'
        : number
          ? `Четем бележка ${number} от ${receipts.length}…`
          : 'Четем бележката…',
      hint:
        lines.length > 0
          ? 'Редовете ѝ ще се добавят под другите.'
          : 'Редовете ще се отпечатат тук.',
    }
  }
  if (input.undoing) {
    return {
      ...base,
      state: 'undoing',
      tone: 'busy',
      message: 'Махаме редовете…',
    }
  }
  if (input.unreviewedReceiptId !== null) {
    const waitingId = input.unreviewedReceiptId
    // Other photos wait to be read: they go on once this one is checked.
    const othersWait =
      input.queuedReads > 0 ||
      receipts.some((r) => r._id !== waitingId && isWaitingToRead(r))
    return {
      ...base,
      state: 'unreviewed',
      tone: 'muted',
      message: othersWait
        ? checkFirstCopy(numberOf(waitingId))
        : 'Прочетохме бележката. Провери редовете, преди да ги добавим.',
      actions: [{ kind: 'review' }, { kind: 'dismiss' }],
    }
  }
  if (input.lostRetake) {
    return {
      ...base,
      state: 'failed',
      tone: 'warn',
      message:
        'Старата снимка е махната, но новата не се качи. Снимай бележката пак.',
      actions: [{ kind: 'camera' }],
    }
  }
  if (input.failedRead) {
    const { receiptId, message, kind } = input.failedRead
    return {
      ...base,
      state: 'failed',
      tone: 'warn',
      message,
      actions:
        kind === 'photo'
          ? [
              { kind: 'retake', receiptId },
              { kind: 'removePhoto', receiptId },
            ]
          : [{ kind: 'retry' }],
    }
  }
  if (input.undoNote) {
    const note = input.undoNote
    const receipt = receipts.find(
      (r) => note.receiptIds.includes(r._id) && r.importedAt === undefined,
    )
    return {
      ...base,
      state: 'undone',
      tone: 'muted',
      message: undoNoteCopy(
        note,
        note.receiptIds.length === 1 ? numberOf(note.receiptIds[0]) : null,
      ),
      actions: receipt ? [{ kind: 'readAgain', receiptId: receipt._id }] : [],
    }
  }
  const next = nextReceiptToScan(receipts)
  if (next) {
    const unread = receipts.filter(isWaitingToRead).length
    return {
      ...base,
      state: 'unread',
      tone: 'muted',
      message: next.othersImported
        ? unread === 1
          ? 'Още една бележка не е прочетена.'
          : `Още ${unread} бележки не са прочетени.`
        : 'Бележката още не е прочетена.',
      actions: [{ kind: 'readUnread', othersImported: next.othersImported }],
    }
  }
  if (input.importNote) {
    const check = totalsCheck(receipts, lines, extras)
    return {
      ...base,
      state: 'imported',
      tone: 'muted',
      message: importNoteCopy(input.importNote, undoNumber),
      // How they compare with the paper, when it is off.
      hint: check?.tone === 'warn' ? check.message : null,
    }
  }
  if (receipts.length === 0 || lines.length === 0) {
    return { ...base, state: 'none', tone: 'muted', message: null }
  }
  const check = totalsCheck(receipts, lines, extras)
  if (check) {
    return { ...base, state: 'check', ...check }
  }
  return {
    ...base,
    state: 'added',
    tone: 'muted',
    message:
      receipts.length === 1
        ? 'Редовете от бележката са добавени. Докосни снимката, за да я провериш.'
        : 'Редовете от бележките са добавени. Докосни снимка, за да я провериш.',
  }
}
