import { useConvex, useMutation, useQuery } from 'convex/react'
import type { FunctionReturnType } from 'convex/server'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useConfirmAction } from '#/components/confirm-action-provider.tsx'
import { useSubscriptionPaywall } from '#/components/subscription/subscription-provider.tsx'
import {
  getConvexErrorData,
  getConvexErrorMessage,
} from '#/lib/convex-error.ts'
import {
  getReceiptRemoveCopy,
  getReceiptRescanCopy,
  getScanDismissCopy,
  getScanReplaceAllCopy,
} from '#/lib/destructive-action-copy.ts'
import { prepareReceiptImage } from '#/lib/prepare-receipt-image.ts'
import { saysOffline } from '#/lib/offline.ts'
import {
  leaveUnreadFor,
  startWaitsFor,
  takePhotosFor,
  takeUnreadFor,
} from '#/lib/photo-start.ts'
import { uploadReceiptPhoto } from '#/lib/upload-receipt-photo.ts'
import {
  BILL_RECEIPT_MESSAGES,
  MAX_RECEIPTS_PER_BILL,
  chooseReceiptScanStart,
  importModeForUnrequestedScan,
  linesFromNoReceipt,
  nextReceiptToScan,
  planReceiptUploads,
  receiptPosition,
  sameReceiptAlreadyAdded,
  scanningReceiptId,
} from '../../shared/bill-receipts.ts'
import {
  RECEIPT_IMAGE_MESSAGES,
  receiptScanProblem,
} from '../../shared/receipt-image.ts'
import {
  decideFailedScan,
  decideFinishedScan,
  failedReadOf,
  isCheckFirstRefusal,
  nextQueueStep,
  planRetake,
  queueStepReads,
  readHeldBy,
  readStatus,
  undoStillFits,
} from '../../shared/receipt-scan-status.ts'
import type {
  ScanImportMode,
  ScanRequest,
  UndoNote,
} from '../../shared/receipt-scan-status.ts'
import { importReceipt, takeReceiptOff } from '../../shared/money-moves.ts'
import type { MoneyBill } from '../../shared/money-moves.ts'
import type { MoneyMoveGuard } from '#/hooks/use-money-move-guard.ts'
import type { PrintedExtras } from '../../shared/bill-receipts.ts'
import { api } from '../../convex/_generated/api'
import type { Doc, Id } from '../../convex/_generated/dataModel'

export type { ScanImportMode }

export type BillReceipt = FunctionReturnType<
  typeof api.billReceipts.listReceipts
>[number]

/** A line a read put on the bill, as it went in (for „Махни редовете“). */
export type ImportedLine = FunctionReturnType<
  typeof api.receiptScan.importScannedItems
>['lines'][number]

type Scan = NonNullable<
  FunctionReturnType<typeof api.receiptScan.getLatestScan>
>

const NO_RECEIPTS: BillReceipt[] = []

/** Longer than this for one photo and the Host hears it, with a way on. */
const SLOW_UPLOAD_MS = 6000

/** One photo's lines a read put on the bill. */
interface ImportPart {
  receiptId: Id<'billReceipts'> | undefined
  lines: ImportedLine[]
  /** Put in by the server, which keeps them (`linesByItself`) until undone. */
  byItself: boolean
}

/**
 * The lines reads put in since the Host's last own action. Added lines from
 * photos read one after another stay together, so „Махни редовете“ takes back all.
 */
interface ImportBatch {
  mode: ScanImportMode
  parts: ImportPart[]
}

function overflowCopy(count: number): string {
  const left =
    count === 1 ? 'Една снимка не се събра.' : `${count} снимки не се събраха.`
  return `${left} ${BILL_RECEIPT_MESSAGES.tooMany}`
}

export function useReceiptScan({
  billId,
  items,
  assignments,
  extras,
  money,
  onReceiptUploaded,
  onLastReceiptRemoved,
}: {
  billId: Id<'bills'>
  items: Doc<'items'>[]
  assignments: Doc<'itemAssignments'>[]
  /** The bill's discount and service charge. */
  extras: PrintedExtras
  /** Asked before lines go in or off: somebody may have paid already. */
  money: MoneyMoveGuard
  /** Fires once per batch of photos with at least one uploaded. */
  onReceiptUploaded?: () => void
  onLastReceiptRemoved?: () => void
}) {
  const convex = useConvex()
  const generateUploadUrl = useMutation(api.files.generateUploadUrl)
  const addReceipt = useMutation(api.billReceipts.addReceipt)
  const removeReceipt = useMutation(api.billReceipts.removeReceipt)
  const startScan = useMutation(api.receiptScan.startScan)
  const undoImport = useMutation(api.receiptScan.undoImport)
  const dismissScan = useMutation(api.receiptScan.dismissScan)
  const { handleMutationError } = useSubscriptionPaywall()
  const { confirm } = useConfirmAction()

  const listedReceipts = useQuery(api.billReceipts.listReceipts, { billId })
  const receipts = listedReceipts ?? NO_RECEIPTS
  const latestScan = useQuery(api.receiptScan.getLatestScan, { billId })
  const galleryInputRef = useRef<HTMLInputElement>(null)
  const cameraInputRef = useRef<HTMLInputElement>(null)
  // Photos picked on Home count as going up from the first paint.
  const [isUploading, setIsUploading] = useState(() =>
    startWaitsFor(billId, 'photos'),
  )
  /** The photo going up takes longer than `SLOW_UPLOAD_MS`. */
  const [uploadSlow, setUploadSlow] = useState(false)
  /** „Откажи качването“ aborts it. */
  const uploadRef = useRef<AbortController | null>(null)
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])
  const [scanRequested, setScanRequested] = useState(false)
  const [requestedReceiptId, setRequestedReceiptId] =
    useState<Id<'billReceipts'> | null>(null)
  const [preScanDialogOpen, setPreScanDialogOpenState] = useState(false)
  /** Photos this phone uploaded, oldest first, still to be read by itself. */
  const [autoReadQueue, setAutoReadQueue] = useState<Id<'billReceipts'>[]>([])
  /** Photos too small to read: not sent for reading; why, per receipt. */
  const [unreadable, setUnreadable] = useState<
    ReadonlyMap<Id<'billReceipts'>, string>
  >(() => new Map())
  /** What „Махни редовете“ did last, said under the photos until the next action. */
  const [undoNote, setUndoNote] = useState<UndoNote | null>(null)
  /**
   * A confirm about how to read is open: the queue holds, so no second
   * question stacks and no photo is passed over meanwhile.
   */
  const [confirming, setConfirming] = useState(false)
  const [preScanReceiptId, setPreScanReceiptId] =
    useState<Id<'billReceipts'> | null>(null)
  const [preScanNotInEuro, setPreScanNotInEuro] = useState(false)
  const [importMode, setImportMode] = useState<ScanImportMode>('add')
  const [reviewSheetOpen, setReviewSheetOpen] = useState(false)
  const [activeScanId, setActiveScanId] = useState<Id<'receiptScans'> | null>(
    null,
  )
  const [activeReceiptId, setActiveReceiptId] = useState<
    Id<'billReceipts'> | undefined
  >(undefined)
  /** The receipt on the bill the reviewed read looks like, if any. */
  const [reviewDuplicateOf, setReviewDuplicateOf] =
    useState<Id<'billReceipts'> | null>(null)
  const [reviewAsksCurrency, setReviewAsksCurrency] = useState(false)
  /**
   * The lines reads put in, said under the photos (with „Махни редовете“ for added
   * ones) until the Host's next action or until the Host touches them.
   */
  const [lastImport, setLastImport] = useState<ImportBatch | null>(null)
  /** „Махни редовете“ is taking lines off. */
  const [undoing, setUndoing] = useState(false)
  /** A retake removed the old photo, then the new one did not go up. */
  const [lostRetake, setLostRetake] = useState(false)
  /**
   * Bumped by every action that makes the batch „Махни редовете“ works on stale: a
   * failed undo puts its lines back only when nothing happened meanwhile.
   */
  const undoEraRef = useRef(0)
  /**
   * A read reopened here: its duplicate check, against the receipts in by
   * now, waits for the read itself to load.
   */
  const [duplicateCheckScanId, setDuplicateCheckScanId] =
    useState<Id<'receiptScans'> | null>(null)
  const duplicateCheckScan = useQuery(
    api.receiptScan.getScan,
    duplicateCheckScanId ? { scanId: duplicateCheckScanId } : 'skip',
  )
  /** How each scan's review was opened, so reopening keeps it. */
  const reviewsRef = useRef(
    new Map<
      Id<'receiptScans'>,
      {
        mode: ScanImportMode
        duplicateOf: Id<'billReceipts'> | null
        notInEuro: boolean
      }
    >(),
  )
  /** The scan this phone's request turned into, once seen reading. */
  const requestScanIdRef = useRef<Id<'receiptScans'> | null>(null)
  const handledScanIdsRef = useRef(new Set<Id<'receiptScans'>>())
  const erroredScanIdRef = useRef<Id<'receiptScans'> | null>(null)
  /** Receipt ids the list has shown: one missing later was removed. */
  const listedIdsRef = useRef(new Set<Id<'billReceipts'>>())
  /** A photo „Снимай пак“ replaces once the new one is up. */
  const retakeRef = useRef<Id<'billReceipts'> | null>(null)
  /** Set while the add/replace choice is being acted on (double taps). */
  const choosingRef = useRef(false)
  /**
   * The receipt and mode this phone asked to read, until its scan lands (or
   * its lines are in, when it goes onto the bill by itself).
   */
  const requestRef = useRef<
    | (NonNullable<ScanRequest> & {
        receiptId: Id<'billReceipts'>
        /** The Host says it is not in euro: its review asks for the currency. */
        notInEuro: boolean
      })
    | null
  >(null)
  /** Imports by themselves already told here (receipt and when). */
  const saidRef = useRef(new Set<string>())
  /** Every line this page has seen on the bill. */
  const seenLinesRef = useRef(new Set<Id<'items'>>())
  /** The lines from no receipt the Host chose „Добави“ beside. */
  const besideLinesRef = useRef<Id<'items'>[]>([])
  const listedReceiptsRef = useRef(listedReceipts)
  listedReceiptsRef.current = listedReceipts
  /**
   * The list as it stood when `startScan` said another photo's read waits
   * (from another phone, not listed here yet): the queue pauses until the
   * list catches up, then holds on that read as usual.
   */
  const [pausedOnList, setPausedOnList] = useState<
    typeof listedReceipts | null
  >(null)

  if (listedReceipts) {
    for (const receipt of listedReceipts) listedIdsRef.current.add(receipt._id)
  }

  const isScanning =
    scanRequested ||
    latestScan?.status === 'pending' ||
    latestScan?.status === 'processing'

  function clearRequest() {
    requestRef.current = null
    requestScanIdRef.current = null
    setScanRequested(false)
    setRequestedReceiptId(null)
  }

  function stopAutoReading() {
    setAutoReadQueue([])
  }

  /**
   * The Host's own next action (a new photo, a read they start, a removal):
   * what „Махни редовете“ offered or did is no longer current. Reads the queue
   * starts by itself are not such an action.
   */
  function settleUndo() {
    undoEraRef.current++
    setLastImport(null)
    setUndoNote(null)
    setLostRetake(false)
  }

  /**
   * „Махни редовете“: takes off every photo's lines in the batch, and the status
   * under the photos says it is at work, then what it did (no toast). What
   * it could not take off stays offered.
   */
  async function undoAddedLines(batch: ImportBatch) {
    const off = batch.parts.map((part) =>
      takeReceiptOff({
        itemIds: part.lines.map((line) => line.itemId),
        receipt: receiptById(part.receiptId),
      }),
    )
    const allOff = (bill: MoneyBill) =>
      off.reduce((left, take) => take(left), bill)
    if (money.moves(allOff) && !(await money.allows(allOff))) return
    const era = undoEraRef.current
    setLastImport(null)
    setUndoNote(null)
    setUndoing(true)
    const done: ImportPart[] = []
    let removed = 0
    let kept = 0
    try {
      for (const part of batch.parts) {
        const result = await undoImport({
          billId,
          receiptId: part.receiptId,
          lines: part.lines,
        })
        removed += result.removed
        kept += result.kept
        done.push(part)
      }
    } catch (error) {
      toast.error(getConvexErrorMessage(error))
    } finally {
      setUndoing(false)
    }
    if (era !== undoEraRef.current) return
    const left = batch.parts.filter((part) => !done.includes(part))
    if (left.length > 0) setLastImport({ mode: batch.mode, parts: left })
    if (done.length > 0) {
      setUndoNote({
        receiptIds: done.map((part) => part.receiptId),
        removed,
        kept,
      })
    }
  }

  /**
   * Lines are in: the status under the photos says so (no toast). Added
   * lines join the batch since the Host's last action, so the one „Махни редовете“
   * there takes back every photo read in a row; replaced ones stand alone.
   */
  function announceImport(
    lines: ImportedLine[],
    mode: ScanImportMode,
    receiptId: Id<'billReceipts'> | undefined,
    byItself = false,
  ) {
    undoEraRef.current++
    setUndoNote(null)
    const part = { receiptId, lines, byItself }
    setLastImport((prev) =>
      mode === 'add' && prev?.mode === 'add'
        ? { mode, parts: [...prev.parts, part] }
        : { mode, parts: [part] },
    )
  }

  function openReview(
    scan: Pick<Scan, '_id' | 'receiptId'>,
    mode: ScanImportMode,
    duplicateOf: Id<'billReceipts'> | null = null,
    notInEuro = false,
  ) {
    reviewsRef.current.set(scan._id, { mode, duplicateOf, notInEuro })
    setReviewAsksCurrency(notInEuro)
    setImportMode(mode)
    setActiveScanId(scan._id)
    setActiveReceiptId(scan.receiptId)
    setReviewDuplicateOf(duplicateOf)
    setReviewSheetOpen(true)
  }

  function receiptById(id: Id<'billReceipts'> | undefined) {
    return receipts.find((receipt) => receipt._id === id)
  }

  /** May these lines go in, when somebody already paid? */
  function allowsImport(
    receiptId: Id<'billReceipts'> | undefined,
    mode: ScanImportMode,
    lines: ReadonlyArray<{ unitPriceCents: number; quantity: number }>,
    printed: PrintedExtras,
  ): Promise<boolean> {
    return money.allows(
      importReceipt({
        lines,
        mode,
        printed: {
          discountCents: printed.discountCents ?? 0,
          serviceCents: printed.serviceCents ?? 0,
        },
        receipt: receiptById(receiptId),
      }),
    )
  }

  // A read the server put on the bill by itself (`startScan`'s `byItself`),
  // now or while this phone was away: the status says so, with „Махни
  // редовете“ at hand.
  useEffect(() => {
    if (listedReceipts === undefined) return
    for (const { _id, importedAt, linesByItself } of listedReceipts) {
      const key = `${_id} ${importedAt}`
      if (!linesByItself || saidRef.current.has(key)) continue
      const there = linesByItself.filter((line) =>
        items.some((item) => item._id === line.itemId),
      )
      // Taken off by hand since, or coming with the next update.
      if (there.length === 0) continue
      saidRef.current.add(key)
      if (requestRef.current?.receiptId === _id) clearRequest()
      announceImport(there, 'add', _id, true)
    }
  }, [listedReceipts, items])

  useEffect(() => {
    if (!latestScan) return
    if (
      latestScan.status === 'done' &&
      !handledScanIdsRef.current.has(latestScan._id)
    ) {
      // The import mode of a scan this phone did not start depends on
      // whether its receipt is imported: wait for the list.
      if (listedReceipts === undefined) return
      handledScanIdsRef.current.add(latestScan._id)
      const decision = decideFinishedScan({
        scan: {
          receiptId: latestScan.receiptId,
          createdAt: latestScan.createdAt,
          items: latestScan.extractedItems ?? [],
          receiptTotalCents: latestScan.receiptTotalCents,
          discountCents: latestScan.discountCents,
          serviceCents: latestScan.serviceCents,
          foreign: latestScan.foreign,
        },
        request: requestRef.current,
        receipts: listedReceipts,
        lines: items,
      })
      if (decision.action === 'ignore') return
      if (latestScan.receiptId) {
        const read = latestScan.receiptId
        // Read after all: no longer the photo too small to read.
        setUnreadable((prev) => {
          if (!prev.has(read)) return prev
          const next = new Map(prev)
          next.delete(read)
          return next
        })
      }
      const notInEuro =
        requestRef.current?.receiptId === latestScan.receiptId &&
        requestRef.current?.notInEuro === true
      clearRequest()
      openReview(
        latestScan,
        decision.mode,
        decision.duplicateOf as Id<'billReceipts'> | null,
        notInEuro,
      )
    }
    if (
      latestScan.status === 'failed' &&
      erroredScanIdRef.current !== latestScan._id
    ) {
      // An unread photo shows its failure under it, and the other photos
      // wait for a tap. Reading an imported one again leaves no such place.
      erroredScanIdRef.current = latestScan._id
      // An older failure that surfaces again (its later read consumed) is
      // not this phone's request and does not hold the photos still waiting.
      const failed = decideFailedScan({
        scanReceiptId: latestScan.receiptId,
        request: requestRef.current,
        receipts: listedReceipts ?? [],
      })
      if (failed.mine) {
        clearRequest()
        stopAutoReading()
      }
      if (failed.toast) {
        toast.error(
          latestScan.errorMessage ?? RECEIPT_IMAGE_MESSAGES.scanFailed,
        )
      }
    }
  }, [latestScan, listedReceipts])

  // A reopened read: once it loads, check whether it repeats a receipt
  // already in, as a read seen finishing here would be.
  useEffect(() => {
    if (duplicateCheckScanId === null || duplicateCheckScan === undefined)
      return
    if (listedReceipts === undefined) return
    setDuplicateCheckScanId(null)
    const opened = reviewsRef.current.get(duplicateCheckScanId)
    if (
      !duplicateCheckScan ||
      duplicateCheckScan._id !== duplicateCheckScanId ||
      duplicateCheckScan.status !== 'done' ||
      opened?.mode !== 'add'
    ) {
      return
    }
    const duplicateOf = sameReceiptAlreadyAdded(
      {
        receiptId: duplicateCheckScan.receiptId,
        receiptTotalCents: duplicateCheckScan.receiptTotalCents,
        items: duplicateCheckScan.extractedItems ?? [],
      },
      listedReceipts,
      items,
    ) as Id<'billReceipts'> | null
    reviewsRef.current.set(duplicateCheckScanId, { ...opened, duplicateOf })
    if (activeScanId === duplicateCheckScanId) setReviewDuplicateOf(duplicateOf)
  }, [
    duplicateCheckScanId,
    duplicateCheckScan,
    listedReceipts,
    items,
    activeScanId,
  ])

  // A request whose photo or scan went away (removed on another phone) will
  // never land: stop waiting for it.
  useEffect(() => {
    const request = requestRef.current
    if (!request || listedReceipts === undefined) return
    if (
      latestScan?.receiptId === request.receiptId &&
      (latestScan.status === 'pending' || latestScan.status === 'processing')
    ) {
      requestScanIdRef.current = latestScan._id
    }
    const photoGone =
      listedIdsRef.current.has(request.receiptId) &&
      !listedReceipts.some((r) => r._id === request.receiptId)
    const scanGone =
      requestScanIdRef.current !== null &&
      latestScan?._id !== requestScanIdRef.current
    if (photoGone || scanGone) clearRequest()
  }, [latestScan, listedReceipts])

  // A photo's lines leave the note and „Махни редовете“ once the Host adds or edits
  // a line on that receipt (the undo would no longer take the bill back to
  // how it was), once none is left, or once another tab took them off, whatever
  // it had to keep. The other photos' lines stay.
  useEffect(() => {
    for (const item of items) seenLinesRef.current.add(item._id)
    if (!lastImport) return
    const undoneElsewhere = (receiptId: ImportPart['receiptId']) =>
      listedReceipts?.some(
        (r) => r._id === receiptId && r.linesByItself === undefined,
      )
    const parts = lastImport.parts.filter(
      (part) =>
        !(part.byItself && undoneElsewhere(part.receiptId)) &&
        // Lines just taken in may come with the next update.
        (!part.lines.some((line) => seenLinesRef.current.has(line.itemId)) ||
          undoStillFits({
            imported: part.lines,
            receiptId: part.receiptId,
            lines: items,
          })),
    )
    if (parts.length === lastImport.parts.length) return
    setLastImport(parts.length > 0 ? { ...lastImport, parts } : null)
  }, [items, lastImport, listedReceipts])

  const isOcrBusy = isUploading || isScanning

  /**
   * Another photo's read waits for its check: this photo waits at the front
   * of the queue, and is read once that check is done.
   */
  function holdForCheck(receiptId: Id<'billReceipts'>) {
    setAutoReadQueue((queue) => [
      receiptId,
      ...queue.filter((id) => id !== receiptId),
    ])
  }

  function beginScan(
    receiptId: Id<'billReceipts'>,
    mode: ScanImportMode,
    notInEuro = false,
  ) {
    // A second tap before the first scan lands must not start (and, once
    // refused, clear) the request that carries the Host's chosen mode.
    if (requestRef.current) return
    // The add-or-replace choice comes here too, after the list may have
    // caught up with a read waiting elsewhere.
    if (readHeldBy({ receipts, receiptId }) !== null) {
      holdForCheck(receiptId)
      return
    }
    const request = { receiptId, mode, notInEuro }
    // Only a photo unread now: one read before lines remembered their receipt
    // can be read again to add, and its lines may already be on the bill.
    const byItself =
      mode === 'add' &&
      !notInEuro &&
      receipts.some((r) => r._id === receiptId && r.importedAt === undefined)
    requestRef.current = request
    setRequestedReceiptId(receiptId)
    setScanRequested(true)
    const besideLines = besideLinesRef.current
    void startScan({
      billId,
      receiptId,
      byItself,
      ...(byItself && besideLines.length > 0 ? { besideLines } : {}),
    }).catch((error: unknown) => {
      if (requestRef.current === request) clearRequest()
      if (isCheckFirstRefusal(getConvexErrorData(error))) {
        // The status says so once the list shows that read: the queue
        // pauses with this photo first, and goes on after the check.
        setPausedOnList(listedReceiptsRef.current ?? null)
        holdForCheck(receiptId)
        return
      }
      stopAutoReading()
      if (!handleMutationError(error)) {
        toast.error(
          getConvexErrorData(error) ??
            'Бележката не се прочете. Презареди страницата и опитай пак.',
        )
      }
    })
  }

  /**
   * Read one receipt: asks or confirms first when the bill calls for it. A
   * read the Host starts settles „Махни редовете“; one the queue starts does not.
   */
  async function scanReceipt(
    receiptId: Id<'billReceipts'>,
    {
      byHost = true,
      notInEuro = false,
    }: { byHost?: boolean; notInEuro?: boolean } = {},
  ) {
    if (isOcrBusy) return
    // At most one read waits for its check: another photo's holds this one.
    if (readHeldBy({ receipts, receiptId }) !== null) {
      holdForCheck(receiptId)
      return
    }
    const receipt = receipts.find((r) => r._id === receiptId)
    if (!receipt) return
    if (byHost) settleUndo()
    const start = chooseReceiptScanStart({
      receipt,
      receipts,
      lines: items,
      assignments,
    })
    if (start.mode === 'ask') {
      setPreScanReceiptId(receiptId)
      setPreScanNotInEuro(notInEuro)
      setPreScanDialogOpenState(true)
      return
    }
    if (start.mode === 'replaceReceipt' && start.confirm) {
      setConfirming(true)
      try {
        if (!(await confirm(getReceiptRescanCopy()))) return
      } finally {
        setConfirming(false)
      }
    }
    beginScan(receiptId, start.mode, notInEuro)
  }

  const nextScan = nextReceiptToScan(receipts)
  const completedScan = latestScan?.status === 'done' ? latestScan : undefined

  /**
   * A finished read whose review was closed without taking the lines in, as
   * the list names it (`waitingReadOf`, on the server): the latest read when
   * it waits, else the first photo's, even under a later failed read.
   */
  const waitingPhoto =
    receipts.find(
      (r) =>
        completedScan !== undefined && r.waitingScanId === completedScan._id,
    ) ?? receipts.find((r) => r.waitingScanId !== undefined)
  const waitingRead: Pick<Scan, '_id' | 'receiptId'> | undefined =
    waitingPhoto?.waitingScanId
      ? { _id: waitingPhoto.waitingScanId, receiptId: waitingPhoto._id }
      : undefined
  const unreviewedScan = reviewSheetOpen ? undefined : waitingRead

  const queueHead = autoReadQueue.at(0)
  const queueStep = nextQueueStep({
    head: queueHead,
    receipts,
    wasListed: (id) => listedIdsRef.current.has(id as Id<'billReceipts'>),
    busy: isUploading || isScanning,
    held:
      reviewSheetOpen ||
      preScanDialogOpen ||
      confirming ||
      unreviewedScan !== undefined ||
      (pausedOnList !== null && pausedOnList === listedReceipts),
  })
  /** The next photo is about to be read (no „not read“ flash meanwhile). */
  const readingNext = queueStepReads(queueStep)

  // Read each photo this phone uploaded, one at a time, as soon as nothing
  // else is going on.
  useEffect(() => {
    if (listedReceipts === undefined || queueHead === undefined) return
    if (queueStep === 'skip' || queueStep === 'drop') {
      setAutoReadQueue((queue) => queue.slice(1))
    } else if (queueStep === 'read') {
      setAutoReadQueue((queue) => queue.slice(1))
      void scanReceipt(queueHead, { byHost: false })
    }
  })

  const failedRead = failedReadOf({
    scanning: isScanning,
    latestScan,
    receipts,
    unreadable,
  })

  /** „Опитай пак“ / „Прочети пак“: read the photo that failed, else the next. */
  function retryRead() {
    const receiptId = failedRead?.receiptId ?? nextScan?.receipt._id
    if (!receiptId) return
    if (unreadable.has(receiptId)) {
      setUnreadable((prev) => {
        const next = new Map(prev)
        next.delete(receiptId)
        return next
      })
    }
    void scanReceipt(receiptId)
  }

  /** „Снимай пак“: a new photo takes the place of the one that failed. */
  function retakePhoto(receiptId: Id<'billReceipts'>) {
    if (saysOffline()) return
    retakeRef.current = receiptId
    const input = cameraInputRef.current
    // Closing the camera without a photo keeps the failed one for good.
    input?.addEventListener(
      'cancel',
      () => {
        if (retakeRef.current === receiptId) retakeRef.current = null
      },
      { once: true },
    )
    input?.click()
  }

  /** Any other camera or gallery pick only adds photos. */
  function openCamera() {
    if (saysOffline()) return
    retakeRef.current = null
    cameraInputRef.current?.click()
  }

  function openGallery() {
    if (saysOffline()) return
    retakeRef.current = null
    galleryInputRef.current?.click()
  }

  /** „Не добавяй“ on a read waiting for its check: drop it, after a confirm. */
  async function dismissUnreviewed() {
    const scan = unreviewedScan
    if (!scan) return
    if (!(await confirm(getScanDismissCopy()))) return
    try {
      await dismissScan({ scanId: scan._id })
    } catch (error) {
      toast.error(getConvexErrorMessage(error))
    }
  }

  /** Closing the add-or-replace question also stops reading further photos. */
  function setPreScanDialogOpen(open: boolean) {
    setPreScanDialogOpenState(open)
    if (!open && !choosingRef.current) stopAutoReading()
  }

  async function handlePreScanChoice(mode: 'add' | 'replace') {
    setPreScanDialogOpenState(false)
    const receiptId = preScanReceiptId
    if (!receiptId || choosingRef.current) return
    choosingRef.current = true
    setPreScanReceiptId(null)
    try {
      if (mode === 'replace' && assignments.length > 0) {
        setConfirming(true)
        if (!(await confirm(getScanReplaceAllCopy()))) {
          stopAutoReading()
          return
        }
      }
      if (mode === 'add') {
        // Holds for the next photos too: nobody asks twice about these lines.
        besideLinesRef.current = linesFromNoReceipt(receipts, items).map(
          (line) => line._id,
        )
      }
      beginScan(receiptId, mode, preScanNotInEuro)
    } finally {
      choosingRef.current = false
      setConfirming(false)
    }
  }

  /**
   * Confirm, then take the photo off the bill. `onConfirmed` runs before the
   * removal (e.g. to close the viewer while its tile still exists). True once
   * the photo is gone.
   */
  async function removeReceiptPhoto(
    receiptId: Id<'billReceipts'>,
    onConfirmed?: () => void,
  ): Promise<boolean> {
    const photoOff = takeReceiptOff({
      itemIds: [],
      receipt: receiptById(receiptId),
    })
    if (!(await money.allows(photoOff, getReceiptRemoveCopy()))) return false
    onConfirmed?.()
    settleUndo()
    setAutoReadQueue((queue) => queue.filter((id) => id !== receiptId))
    const wasLast = receipts.length === 1 && receipts[0]._id === receiptId
    try {
      await removeReceipt({ receiptId })
      // The strip shows it gone: no toast.
      if (wasLast) onLastReceiptRemoved?.()
      return true
    } catch (error) {
      toast.error(getConvexErrorMessage(error))
      return false
    }
  }

  async function handleReceiptChange(e: React.ChangeEvent<HTMLInputElement>) {
    const input = e.target
    try {
      await addPhotos(Array.from(input.files ?? []), {
        fromCamera: input === cameraInputRef.current,
      })
    } finally {
      input.value = ''
    }
  }

  async function addPhotos(
    files: File[],
    { fromCamera }: { fromCamera: boolean },
  ) {
    // Any pick settles a pending „Снимай пак“.
    const { replace: retake, removeFirst } = planRetake({
      retakeId: retakeRef.current,
      fromCamera,
      receipts,
      lines: items,
    })
    retakeRef.current = null
    if (files.length === 0) return
    settleUndo()
    const plan = planReceiptUploads(
      files.length,
      receipts.length - (retake ? 1 : 0),
    )
    if (plan.upload === 0) {
      toast.error(BILL_RECEIPT_MESSAGES.tooMany)
      return
    }
    setIsUploading(true)
    const upload = new AbortController()
    uploadRef.current = upload
    const { signal } = upload
    /** Waits no longer than the Host does. */
    const orCancelled = <T>(work: Promise<T>) =>
      Promise.race([
        work,
        new Promise<never>((_, reject) => {
          const stop = () => reject(new Error('cancelled'))
          if (signal.aborted) stop()
          else signal.addEventListener('abort', stop, { once: true })
        }),
      ])
    let slowTimer: ReturnType<typeof setTimeout> | undefined
    let uploaded = 0
    let failed = false
    const toRead: Id<'billReceipts'>[] = []
    const tooSmall = new Map<Id<'billReceipts'>, string>()
    // The failed photo has no lines: it goes without asking, once the new
    // one is safely up.
    let toReplace = retake
    const replaceOld = async () => {
      if (!toReplace) return
      const old = toReplace
      toReplace = null
      setAutoReadQueue((queue) => queue.filter((id) => id !== old))
      await removeReceipt({ receiptId: old })
    }
    /** The old photo went to make room, and the new one is not in yet. */
    let oldGone = false
    try {
      // One by one, so a failure keeps what already went up.
      for (const file of files.slice(0, plan.upload)) {
        clearTimeout(slowTimer)
        setUploadSlow(false)
        slowTimer = setTimeout(() => setUploadSlow(true), SLOW_UPLOAD_MS)
        const { blob, contentType } = await orCancelled(
          prepareReceiptImage(file),
        )
        const uploadUrl = await orCancelled(generateUploadUrl({ billId }))
        const storageId = await orCancelled(
          uploadReceiptPhoto(uploadUrl, blob, contentType, signal),
        )
        // A full bill: upload, remove the old photo, add the new one.
        if (removeFirst && toReplace) {
          await replaceOld()
          oldGone = true
        }
        const adding = addReceipt({ billId, storageId })
        const receiptId = await orCancelled(adding).catch((error: unknown) => {
          // On its way already: taken off again once it is there.
          if (signal.aborted) {
            void adding.then(
              (late) => removeReceipt({ receiptId: late }),
              () => undefined,
            )
          }
          throw error
        })
        oldGone = false
        uploaded++
        // A file too small to read would only spend an OCR call.
        const problem = receiptScanProblem({
          size: blob.size,
          type: contentType,
        })
        if (problem) tooSmall.set(receiptId, problem)
        else toRead.push(receiptId)
        // Any other bill: upload, add the new photo, then remove the old one.
        // The new one is queued already: a failed removal only keeps the old.
        try {
          await replaceOld()
        } catch (error) {
          toast.error(getConvexErrorMessage(error))
        }
      }
    } catch (error) {
      failed = true
      // Said under the photos, with „Снимай пак“.
      if (oldGone) setLostRetake(true)
      else if (!signal.aborted) toast.error(getConvexErrorMessage(error))
    } finally {
      clearTimeout(slowTimer)
      setUploadSlow(false)
      setIsUploading(false)
    }
    // No „uploaded“ toast: reading starts right away and says so in place.
    if (uploaded > 0) onReceiptUploaded?.()
    if (tooSmall.size > 0) {
      setUnreadable((prev) => new Map([...prev, ...tooSmall]))
    }
    if (!mountedRef.current) {
      // The Host left while it went up: on a bill with nothing else to ask
      // about, the read still starts, and a clean one goes in by itself. The
      // rest are read once they are back.
      const first = toRead.at(0)
      if (first && (await nothingToAskNow())) {
        void startScan({ billId, receiptId: first, byItself: true }).catch(() =>
          leaveUnreadFor(billId, [first]),
        )
        toRead.shift()
      }
      leaveUnreadFor(billId, toRead)
      return
    }
    if (toRead.length > 0) setAutoReadQueue((queue) => [...queue, ...toRead])
    if (!failed && plan.overflow > 0) toast.error(overflowCopy(plan.overflow))
  }

  /**
   * Whether the bill has lines from receipts only, asked of the server: this
   * page is closed and no longer hears what was typed since. False when it
   * cannot tell.
   */
  async function nothingToAskNow(): Promise<boolean> {
    try {
      const [{ items: lines }, photos] = await Promise.all([
        convex.query(api.bills.get, { billId }),
        convex.query(api.billReceipts.listReceipts, { billId }),
      ])
      return linesFromNoReceipt(photos, lines).length === 0
    } catch {
      return false
    }
  }

  // The photos picked on Home, which made this bill for them.
  const listLoaded = listedReceipts !== undefined
  useEffect(() => {
    if (!listLoaded) return
    const files = takePhotosFor(billId)
    if (files) void addPhotos(files, { fromCamera: false })
  }, [listLoaded, billId])

  // The ones that went up after the Host left the page. Looked for on every
  // update: the last of them may still have been on its way.
  useEffect(() => {
    const left = takeUnreadFor(billId)
    if (left.length > 0) setAutoReadQueue((queue) => [...queue, ...left])
  })

  const activeReceipt = receipts.find((r) => r._id === activeReceiptId)
  const isReading = isOcrBusy || readingNext
  /** The photo being read, or about to be. */
  const readingReceiptId =
    scanningReceiptId({ isScanning, requestedReceiptId, latestScan }) ??
    (readingNext ? (queueHead ?? null) : null)

  return {
    galleryInputRef,
    cameraInputRef,
    receipts,
    extras,
    /** Until the list loads, the bill may well have photos: offer no upload. */
    receiptsLoading: listedReceipts === undefined,
    canAddReceipt: receipts.length < MAX_RECEIPTS_PER_BILL,
    nextScan,
    scanningReceiptId: scanningReceiptId({
      isScanning,
      requestedReceiptId,
      latestScan,
    }),
    isUploading,
    isScanning,
    isOcrBusy,
    /** Uploading, reading, or about to read the next photo. */
    isReading,
    readingReceiptId,
    openCamera,
    openGallery,
    cancelUpload: () => uploadRef.current?.abort(),
    dismissUnreviewed,
    /** „Махни редовете“ for the last added lines, until the next action. */
    undoLastImport:
      lastImport?.mode === 'add'
        ? () => {
            void undoAddedLines(lastImport)
          }
        : null,
    completedScan,
    handleReceiptChange,
    failedRead,
    retryRead,
    retakePhoto,
    unreviewedScan,
    /** What the status under the photos says and offers. */
    status: readStatus({
      receipts,
      lines: items,
      extras,
      uploading: isUploading,
      uploadSlow,
      reading: isReading,
      readingReceiptId,
      unreviewedReceiptId: unreviewedScan?.receiptId ?? null,
      queuedReads: autoReadQueue.length,
      failedRead,
      undoNote,
      importNote: lastImport && {
        receiptIds: lastImport.parts.map((part) => part.receiptId),
        count: lastImport.parts.reduce(
          (sum, part) => sum + part.lines.length,
          0,
        ),
        mode: lastImport.mode,
      },
      canUndo: lastImport?.mode === 'add',
      undoing,
      lostRetake,
    }),
    /** The photo whose read failed (⚠ on its tile). */
    failedReceiptId: failedRead?.receiptId ?? null,
    /**
     * The photo whose read waits for the Host's check („?“ on its tile), not
     * while this phone's own request for it is still open (a trusted read
     * going in by itself).
     */
    waitingReceiptId:
      unreviewedScan?.receiptId !== undefined &&
      unreviewedScan.receiptId !== requestedReceiptId
        ? unreviewedScan.receiptId
        : null,
    /** Photos waiting to be read by themselves. */
    queuedReads: autoReadQueue.length,
    reopenReview: () => {
      if (!unreviewedScan) return
      // In the mode it was opened with here, if it was. Its duplicate check
      // runs again once the read loads: a receipt that went in meanwhile
      // (from another photo of it) may be the same one.
      const opened = reviewsRef.current.get(unreviewedScan._id)
      openReview(
        unreviewedScan,
        opened?.mode ??
          importModeForUnrequestedScan(receipts, unreviewedScan.receiptId),
        null,
        opened?.notInEuro,
      )
      setDuplicateCheckScanId(unreviewedScan._id)
    },
    /** The review's „Махни снимката“ (a receipt added twice). */
    removeReviewedPhoto: () => {
      const receiptId = activeReceiptId
      if (!receiptId) return
      void removeReceiptPhoto(receiptId, () => setReviewSheetOpen(false))
    },
    /** Asked by the review before it takes its lines in. */
    allowsReviewImport: (
      lines: ReadonlyArray<{ unitPriceCents: number; quantity: number }>,
      printed: PrintedExtras,
    ) => allowsImport(activeReceiptId, importMode, lines, printed),
    /** Lines the review took in: said under the photos, „Махни редовете“ included. */
    handleReviewImported: (lines: ImportedLine[]) => {
      announceImport(lines, importMode, activeReceiptId)
    },
    scanReceipt,
    removeReceiptPhoto,
    preScanDialogOpen,
    setPreScanDialogOpen,
    handlePreScanChoice,
    reviewSheetOpen,
    setReviewSheetOpen,
    activeScanId,
    importMode,
    /** „Същата сума и редове като бележка 1.“: the number of the receipt it looks like. */
    reviewDuplicateNumber:
      reviewDuplicateOf === null
        ? null
        : (receiptPosition(receipts, reviewDuplicateOf)?.number ?? null),
    /** Lines the Host did not choose „Добави“ beside: the review says so. */
    reviewBesideOwnLines:
      importMode === 'add' &&
      linesFromNoReceipt(receipts, items).some(
        (line) => !besideLinesRef.current.includes(line._id),
      ),
    /** Read again as not in euro: the review asks for its currency. */
    reviewAsksCurrency,
    reviewReceiptUrl: activeReceipt?.url ?? null,
    reviewReceiptPosition: receiptPosition(receipts, activeReceiptId),
  }
}
