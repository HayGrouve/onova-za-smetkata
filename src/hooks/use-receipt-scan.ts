import { useMutation, useQuery } from 'convex/react'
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
import { showLinesAddedToast } from '#/lib/scan-lines-toast.ts'
import { uploadReceiptPhoto } from '#/lib/upload-receipt-photo.ts'
import {
  BILL_RECEIPT_MESSAGES,
  MAX_RECEIPTS_PER_BILL,
  chooseReceiptScanStart,
  importModeForUnrequestedScan,
  nextReceiptToScan,
  planReceiptUploads,
  receiptPosition,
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
  nextQueueStep,
  queueStepReads,
  readStatus,
  undoStillFits,
} from '../../shared/receipt-scan-status.ts'
import type {
  ScanImportMode,
  UndoNote,
} from '../../shared/receipt-scan-status.ts'
import { api } from '../../convex/_generated/api'
import type { Doc, Id } from '../../convex/_generated/dataModel'

export type { ScanImportMode }

export type BillReceipt = FunctionReturnType<
  typeof api.billReceipts.listReceipts
>[number]

/** A line a read put on the bill, as it went in (for „Отмени“). */
export type ImportedLine = FunctionReturnType<
  typeof api.receiptScan.importScannedItems
>['lines'][number]

type Scan = NonNullable<
  FunctionReturnType<typeof api.receiptScan.getLatestScan>
>

const NO_RECEIPTS: BillReceipt[] = []

function overflowCopy(count: number): string {
  const left =
    count === 1 ? 'Една снимка не се събра.' : `${count} снимки не се събраха.`
  return `${left} ${BILL_RECEIPT_MESSAGES.tooMany}`
}

export function useReceiptScan({
  billId,
  items,
  assignments,
  onReceiptUploaded,
  onLastReceiptRemoved,
}: {
  billId: Id<'bills'>
  items: Doc<'items'>[]
  assignments: Doc<'itemAssignments'>[]
  /** Fires once per batch of photos with at least one uploaded. */
  onReceiptUploaded?: () => void
  onLastReceiptRemoved?: () => void
}) {
  const generateUploadUrl = useMutation(api.files.generateUploadUrl)
  const addReceipt = useMutation(api.billReceipts.addReceipt)
  const removeReceipt = useMutation(api.billReceipts.removeReceipt)
  const startScan = useMutation(api.receiptScan.startScan)
  const importScannedItems = useMutation(api.receiptScan.importScannedItems)
  const undoImport = useMutation(api.receiptScan.undoImport)
  const dismissScan = useMutation(api.receiptScan.dismissScan)
  const { handleMutationError } = useSubscriptionPaywall()
  const { confirm } = useConfirmAction()

  const listedReceipts = useQuery(api.billReceipts.listReceipts, { billId })
  const receipts = listedReceipts ?? NO_RECEIPTS
  const latestScan = useQuery(api.receiptScan.getLatestScan, { billId })
  const galleryInputRef = useRef<HTMLInputElement>(null)
  const cameraInputRef = useRef<HTMLInputElement>(null)
  const [isUploading, setIsUploading] = useState(false)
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
  /** What „Отмени“ did last, said under the photos until the next action. */
  const [undoNote, setUndoNote] = useState<UndoNote | null>(null)
  const [preScanReceiptId, setPreScanReceiptId] =
    useState<Id<'billReceipts'> | null>(null)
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
  /** The last lines a read added, for „Отмени“ until the next action. */
  const [lastImport, setLastImport] = useState<{
    lines: ImportedLine[]
    receiptId: Id<'billReceipts'> | undefined
  } | null>(null)
  /** How each scan's review was opened, so reopening keeps it. */
  const reviewsRef = useRef(
    new Map<
      Id<'receiptScans'>,
      { mode: ScanImportMode; duplicateOf: Id<'billReceipts'> | null }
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
   * The receipt and mode this phone asked to read, until its scan lands (and,
   * when it goes onto the bill by itself, until its lines are in).
   */
  const requestRef = useRef<{
    receiptId: Id<'billReceipts'>
    mode: ScanImportMode
  } | null>(null)
  const latestScanRef = useRef(latestScan)
  latestScanRef.current = latestScan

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

  /** The next action: what „Отмени“ offered or did is no longer current. */
  function settleUndo() {
    setLastImport(null)
    setUndoNote(null)
  }

  /** „Отмени“: the status under the photos says what it did (no toast). */
  async function undoAddedLines(
    lines: ImportedLine[],
    receiptId: Id<'billReceipts'> | undefined,
  ) {
    setLastImport(null)
    try {
      const result = await undoImport({ billId, receiptId, lines })
      setUndoNote({ receiptId, ...result })
    } catch (error) {
      toast.error(getConvexErrorMessage(error))
    }
  }

  /**
   * A short toast once lines are in. Only added lines can be taken back, with
   * the one „Отмени“ under the photos.
   */
  function announceImport(
    lines: ImportedLine[],
    mode: ScanImportMode,
    receiptId: Id<'billReceipts'> | undefined,
  ) {
    if (mode === 'add') {
      showLinesAddedToast(lines.length)
      setLastImport({ lines, receiptId })
    } else {
      toast.success(
        lines.length === 1
          ? 'Редовете са заменени с 1 ред'
          : `Редовете са заменени с ${lines.length} реда`,
      )
    }
  }

  function openReview(
    scan: Pick<Scan, '_id' | 'receiptId'>,
    mode: ScanImportMode,
    duplicateOf: Id<'billReceipts'> | null = null,
  ) {
    reviewsRef.current.set(scan._id, { mode, duplicateOf })
    setImportMode(mode)
    setActiveScanId(scan._id)
    setActiveReceiptId(scan.receiptId)
    setReviewDuplicateOf(duplicateOf)
    setReviewSheetOpen(true)
  }

  /** A scan to trust goes straight onto the bill, with „Отмени“ at hand. */
  async function importByItself(scan: Scan) {
    const read = scan.extractedItems ?? []
    try {
      const { lines } = await importScannedItems({
        scanId: scan._id,
        mode: 'add',
        selectedIndexes: read.map((_, index) => index),
        updateRestaurantName: false,
      })
      clearRequest()
      announceImport(lines, 'add', scan.receiptId)
    } catch {
      clearRequest()
      // The Host can still take the lines in by hand.
      if (latestScanRef.current?._id === scan._id) openReview(scan, 'add')
    }
  }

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
      if (decision.action === 'import') {
        void importByItself(latestScan)
        return
      }
      clearRequest()
      openReview(
        latestScan,
        decision.mode,
        decision.duplicateOf as Id<'billReceipts'> | null,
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

  // „Отмени“ goes once the Host adds or edits a line on that receipt: the
  // undo would no longer take the bill back to how it was.
  useEffect(() => {
    if (!lastImport) return
    if (
      !undoStillFits({
        imported: lastImport.lines,
        receiptId: lastImport.receiptId,
        lines: items,
      })
    ) {
      setLastImport(null)
    }
  }, [items, lastImport])

  const isOcrBusy = isUploading || isScanning

  function beginScan(receiptId: Id<'billReceipts'>, mode: ScanImportMode) {
    // A second tap before the first scan lands must not start (and, once
    // refused, clear) the request that carries the Host's chosen mode.
    if (requestRef.current) return
    const request = { receiptId, mode }
    requestRef.current = request
    settleUndo()
    setRequestedReceiptId(receiptId)
    setScanRequested(true)
    void startScan({ billId, receiptId }).catch((error: unknown) => {
      if (requestRef.current === request) clearRequest()
      stopAutoReading()
      if (!handleMutationError(error)) {
        toast.error(
          getConvexErrorData(error) ?? 'Неуспешно стартиране на разпознаването',
        )
      }
    })
  }

  /** Read one receipt: asks or confirms first when the bill calls for it. */
  async function scanReceipt(receiptId: Id<'billReceipts'>) {
    if (isOcrBusy) return
    const receipt = receipts.find((r) => r._id === receiptId)
    if (!receipt) return
    const start = chooseReceiptScanStart({
      receipt,
      receipts,
      lines: items,
      assignments,
    })
    if (start.mode === 'ask') {
      setPreScanReceiptId(receiptId)
      setPreScanDialogOpenState(true)
      return
    }
    if (start.mode === 'replaceReceipt' && start.confirm) {
      if (!(await confirm(getReceiptRescanCopy()))) return
    }
    beginScan(receiptId, start.mode)
  }

  const nextScan = nextReceiptToScan(receipts)
  const completedScan = latestScan?.status === 'done' ? latestScan : undefined
  const isUnread = (receiptId: string | undefined) =>
    receipts.some((r) => r._id === receiptId && r.importedAt === undefined)

  /** A finished read whose review was closed without taking the lines in. */
  const unreviewedScan =
    completedScan && !reviewSheetOpen && isUnread(completedScan.receiptId)
      ? completedScan
      : undefined

  const queueHead = autoReadQueue.at(0)
  const queueStep = nextQueueStep({
    head: queueHead,
    receipts,
    wasListed: (id) => listedIdsRef.current.has(id as Id<'billReceipts'>),
    busy: isUploading || isScanning,
    held: reviewSheetOpen || preScanDialogOpen || unreviewedScan !== undefined,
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
      void scanReceipt(queueHead)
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

  /** „Прочети следващата“ while a read waits for its check. */
  function readNextQueued() {
    const [next, ...rest] = autoReadQueue
    if (!next) return
    setAutoReadQueue(rest)
    void scanReceipt(next)
  }

  /** „Снимай пак“: a new photo takes the place of the one that failed. */
  function retakePhoto(receiptId: Id<'billReceipts'>) {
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
    retakeRef.current = null
    cameraInputRef.current?.click()
  }

  function openGallery() {
    retakeRef.current = null
    galleryInputRef.current?.click()
  }

  /** „Откажи“ on a read waiting for its check: drop it, after a confirm. */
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
        if (!(await confirm(getScanReplaceAllCopy()))) {
          stopAutoReading()
          return
        }
      }
      beginScan(receiptId, mode)
    } finally {
      choosingRef.current = false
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
    if (!(await confirm(getReceiptRemoveCopy()))) return false
    onConfirmed?.()
    settleUndo()
    setAutoReadQueue((queue) => queue.filter((id) => id !== receiptId))
    const wasLast = receipts.length === 1 && receipts[0]._id === receiptId
    try {
      await removeReceipt({ receiptId })
      toast.success('Снимката е премахната')
      if (wasLast) onLastReceiptRemoved?.()
      return true
    } catch (error) {
      toast.error(getConvexErrorMessage(error))
      return false
    }
  }

  async function handleReceiptChange(e: React.ChangeEvent<HTMLInputElement>) {
    const input = e.target
    const files = Array.from(input.files ?? [])
    // Any pick settles a pending „Снимай пак“. Only a camera photo replaces
    // the failed one, and only while it is still unread with no lines.
    const retakeId = input === cameraInputRef.current ? retakeRef.current : null
    retakeRef.current = null
    const retake =
      retakeId &&
      receipts.some((r) => r._id === retakeId && r.importedAt === undefined) &&
      !items.some((line) => line.receiptId === retakeId)
        ? retakeId
        : null
    if (files.length === 0) return
    settleUndo()
    const plan = planReceiptUploads(
      files.length,
      receipts.length - (retake ? 1 : 0),
    )
    if (plan.upload === 0) {
      toast.error(BILL_RECEIPT_MESSAGES.tooMany)
      input.value = ''
      return
    }
    setIsUploading(true)
    let uploaded = 0
    let failed = false
    const toRead: Id<'billReceipts'>[] = []
    const tooSmall = new Map<Id<'billReceipts'>, string>()
    // The failed photo has no lines: it goes without asking, once the new
    // one is safely up. A full bill makes room just before it is added; any
    // other bill adds it first.
    let toReplace = retake
    const full = receipts.length >= MAX_RECEIPTS_PER_BILL
    const replaceOld = async () => {
      if (!toReplace) return
      const old = toReplace
      toReplace = null
      setAutoReadQueue((queue) => queue.filter((id) => id !== old))
      await removeReceipt({ receiptId: old })
    }
    try {
      // One by one, so a failure keeps what already went up.
      for (const file of files.slice(0, plan.upload)) {
        const { blob, contentType } = await prepareReceiptImage(file)
        const uploadUrl = await generateUploadUrl({ billId })
        const storageId = await uploadReceiptPhoto(uploadUrl, blob, contentType)
        if (full) await replaceOld()
        const receiptId = await addReceipt({ billId, storageId })
        uploaded++
        await replaceOld()
        // A file too small to read would only spend an OCR call.
        const problem = receiptScanProblem({
          size: blob.size,
          type: contentType,
        })
        if (problem) tooSmall.set(receiptId, problem)
        else toRead.push(receiptId)
      }
    } catch (error) {
      failed = true
      toast.error(getConvexErrorMessage(error))
    } finally {
      setIsUploading(false)
      input.value = ''
    }
    // No „uploaded“ toast: reading starts right away and says so in place.
    if (uploaded > 0) onReceiptUploaded?.()
    if (tooSmall.size > 0) {
      setUnreadable((prev) => new Map([...prev, ...tooSmall]))
    }
    if (toRead.length > 0) setAutoReadQueue((queue) => [...queue, ...toRead])
    if (!failed && plan.overflow > 0) toast.error(overflowCopy(plan.overflow))
  }

  const activeReceipt = receipts.find((r) => r._id === activeReceiptId)

  return {
    galleryInputRef,
    cameraInputRef,
    receipts,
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
    isReading: isOcrBusy || readingNext,
    /** The photo being read, or about to be. */
    readingReceiptId:
      scanningReceiptId({ isScanning, requestedReceiptId, latestScan }) ??
      (readingNext ? queueHead : null),
    openCamera,
    openGallery,
    dismissUnreviewed,
    /** „Отмени“ for the last added lines, until the next action. */
    undoLastImport: lastImport
      ? () => {
          void undoAddedLines(lastImport.lines, lastImport.receiptId)
        }
      : null,
    completedScan,
    handleReceiptChange,
    failedRead,
    retryRead,
    retakePhoto,
    readNextQueued,
    unreviewedScan,
    /** Receipts this phone took the added lines of back off. */
    /** What the status under the photos says and offers. */
    status: readStatus({
      receipts,
      lines: items,
      uploading: isUploading,
      reading: isOcrBusy || readingNext,
      readingReceiptId:
        scanningReceiptId({ isScanning, requestedReceiptId, latestScan }) ??
        (readingNext ? (queueHead ?? null) : null),
      unreviewed: unreviewedScan !== undefined,
      queuedReads: autoReadQueue.length,
      failedRead,
      undoNote,
      canUndo: lastImport !== null,
    }),
    /** The photo whose read waits for the Host's check („?“ on its tile). */
    waitingReceiptId: unreviewedScan?.receiptId ?? null,
    /** Photos waiting to be read by themselves. */
    queuedReads: autoReadQueue.length,
    reopenReview: () => {
      if (!unreviewedScan) return
      // As it was opened, unless it was never opened here.
      const opened = reviewsRef.current.get(unreviewedScan._id)
      openReview(
        unreviewedScan,
        opened?.mode ??
          importModeForUnrequestedScan(receipts, unreviewedScan.receiptId),
        opened?.duplicateOf ?? null,
      )
    },
    /** The review's „Махни снимката“ (a receipt added twice). */
    removeReviewedPhoto: () => {
      const receiptId = activeReceiptId
      if (!receiptId) return
      void removeReceiptPhoto(receiptId, () => setReviewSheetOpen(false))
    },
    /** Lines the review took in: the same toast, „Отмени“ included. */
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
    reviewReceiptUrl: activeReceipt?.url ?? null,
    reviewReceiptPosition: receiptPosition(receipts, activeReceiptId),
  }
}
