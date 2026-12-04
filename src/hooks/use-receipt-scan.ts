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
  getScanReplaceAllCopy,
} from '#/lib/destructive-action-copy.ts'
import { prepareReceiptImage } from '#/lib/prepare-receipt-image.ts'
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
import { isScanTrustworthy } from '../../shared/receipt-scan-trust.ts'
import { api } from '../../convex/_generated/api'
import type { Doc, Id } from '../../convex/_generated/dataModel'

export type ScanImportMode = 'add' | 'replace' | 'replaceReceipt'

export type BillReceipt = FunctionReturnType<
  typeof api.billReceipts.listReceipts
>[number]

const NO_RECEIPTS: BillReceipt[] = []

function uploadedCopy(count: number): string {
  return count === 1 ? 'Снимката е качена' : `Качени са ${count} снимки`
}

function linesAddedCopy(count: number): string {
  return count === 1 ? '1 ред добавен' : `${count} реда добавени`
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
  const [preScanReceiptId, setPreScanReceiptId] =
    useState<Id<'billReceipts'> | null>(null)
  const [importMode, setImportMode] = useState<ScanImportMode>('add')
  const [reviewSheetOpen, setReviewSheetOpen] = useState(false)
  const [activeScanId, setActiveScanId] = useState<Id<'receiptScans'> | null>(
    null,
  )
  const handledScanIdRef = useRef<Id<'receiptScans'> | null>(null)
  const erroredScanIdRef = useRef<Id<'receiptScans'> | null>(null)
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

  const isScanning =
    scanRequested ||
    latestScan?.status === 'pending' ||
    latestScan?.status === 'processing'

  function clearRequest() {
    requestRef.current = null
    setScanRequested(false)
    setRequestedReceiptId(null)
  }

  function stopAutoReading() {
    setAutoReadQueue([])
  }

  async function undoAddedLines(
    itemIds: Id<'items'>[],
    receiptId: Id<'billReceipts'> | undefined,
  ) {
    try {
      await undoImport({ billId, receiptId, itemIds })
      toast.success('Редовете са махнати')
    } catch (error) {
      toast.error(getConvexErrorMessage(error))
    }
  }

  function openReview(scanId: Id<'receiptScans'>, mode: ScanImportMode) {
    setImportMode(mode)
    setActiveScanId(scanId)
    setReviewSheetOpen(true)
  }

  /** A scan to trust goes straight onto the bill, with „Отмени“ at hand. */
  async function importByItself(scan: NonNullable<typeof latestScan>) {
    const read = scan.extractedItems ?? []
    try {
      const { itemIds } = await importScannedItems({
        scanId: scan._id,
        mode: 'add',
        selectedIndexes: read.map((_, index) => index),
        updateRestaurantName: false,
      })
      clearRequest()
      toast.success(linesAddedCopy(itemIds.length), {
        duration: 8000,
        action: {
          label: 'Отмени',
          onClick: () => void undoAddedLines(itemIds, scan.receiptId),
        },
      })
    } catch {
      clearRequest()
      // The Host can still take the lines in by hand.
      if (latestScanRef.current?._id === scan._id) openReview(scan._id, 'add')
    }
  }

  useEffect(() => {
    if (!latestScan) return
    if (
      latestScan.status === 'done' &&
      handledScanIdRef.current !== latestScan._id
    ) {
      // The import mode of a scan this phone did not start depends on
      // whether its receipt is imported: wait for the list.
      if (listedReceipts === undefined) return
      handledScanIdRef.current = latestScan._id
      const request = requestRef.current
      const receipt = listedReceipts.find((r) => r._id === latestScan.receiptId)
      if (
        !request &&
        receipt?.importedAt !== undefined &&
        receipt.importedAt > latestScan.createdAt
      ) {
        // Read before the receipt's last import: nothing new to review.
        return
      }
      const mine =
        request !== null && request.receiptId === latestScan.receiptId
      const mode = mine
        ? request.mode
        : importModeForUnrequestedScan(listedReceipts, latestScan.receiptId)
      // Only lines added to the bill can be taken back with „Отмени“; a scan
      // that replaces lines, or one another phone started, is checked first.
      if (
        mine &&
        mode === 'add' &&
        isScanTrustworthy({
          items: latestScan.extractedItems ?? [],
          receiptTotalCents: latestScan.receiptTotalCents,
        })
      ) {
        void importByItself(latestScan)
        return
      }
      clearRequest()
      openReview(latestScan._id, mode)
    }
    if (
      latestScan.status === 'failed' &&
      erroredScanIdRef.current !== latestScan._id
    ) {
      // An unread photo shows its failure under it, and the other photos
      // wait for a tap. Reading an imported one again leaves no such place.
      erroredScanIdRef.current = latestScan._id
      const wasMine = requestRef.current !== null
      clearRequest()
      stopAutoReading()
      const receipt = listedReceipts?.find(
        (r) => r._id === latestScan.receiptId,
      )
      if (wasMine && receipt?.importedAt !== undefined) {
        toast.error(
          latestScan.errorMessage ?? RECEIPT_IMAGE_MESSAGES.scanFailed,
        )
      }
    }
  }, [latestScan, listedReceipts])

  const isOcrBusy = isUploading || isScanning

  function beginScan(receiptId: Id<'billReceipts'>, mode: ScanImportMode) {
    // A second tap before the first scan lands must not start (and, once
    // refused, clear) the request that carries the Host's chosen mode.
    if (requestRef.current) return
    const request = { receiptId, mode }
    requestRef.current = request
    setImportMode(mode)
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
      setPreScanDialogOpen(true)
      return
    }
    if (start.mode === 'replaceReceipt' && start.confirm) {
      if (!(await confirm(getReceiptRescanCopy()))) return
    }
    beginScan(receiptId, start.mode)
  }

  const nextScan = nextReceiptToScan(receipts)

  // Read each photo this phone uploaded, one at a time, as soon as nothing
  // else is going on (a review or the add-or-replace question waits first).
  useEffect(() => {
    if (autoReadQueue.length === 0 || listedReceipts === undefined) return
    if (isUploading || isScanning || reviewSheetOpen || preScanDialogOpen) {
      return
    }
    const [next, ...rest] = autoReadQueue
    const receipt = listedReceipts.find((r) => r._id === next)
    // Just uploaded: the list catches up in a moment.
    if (!receipt) return
    setAutoReadQueue(rest)
    if (receipt.importedAt === undefined) void scanReceipt(next)
  })

  /** „Опитай пак“: read the photo that failed, else the next unread one. */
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
    if (files.length === 0) return
    const plan = planReceiptUploads(files.length, receipts.length)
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
    try {
      // One by one, so a failure keeps what already went up.
      for (const file of files.slice(0, plan.upload)) {
        const { blob, contentType } = await prepareReceiptImage(file)
        const uploadUrl = await generateUploadUrl({ billId })
        const storageId = await uploadReceiptPhoto(uploadUrl, blob, contentType)
        const receiptId = await addReceipt({ billId, storageId })
        uploaded++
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
    if (uploaded > 0) {
      toast.success(uploadedCopy(uploaded))
      onReceiptUploaded?.()
    }
    if (tooSmall.size > 0) {
      setUnreadable((prev) => new Map([...prev, ...tooSmall]))
    }
    if (toRead.length > 0) setAutoReadQueue((queue) => [...queue, ...toRead])
    if (!failed && plan.overflow > 0) toast.error(overflowCopy(plan.overflow))
  }

  const completedScan = latestScan?.status === 'done' ? latestScan : undefined
  const reviewReceiptId = completedScan?.receiptId
  const isUnread = (receiptId: string | undefined) =>
    receipts.some((r) => r._id === receiptId && r.importedAt === undefined)

  /** Why the photo waiting to be read could not be read, if it could not. */
  const failedRead: { receiptId: Id<'billReceipts'>; message: string } | null =
    isScanning
      ? null
      : latestScan?.status === 'failed' &&
          latestScan.receiptId &&
          isUnread(latestScan.receiptId)
        ? {
            receiptId: latestScan.receiptId,
            message:
              latestScan.errorMessage ?? RECEIPT_IMAGE_MESSAGES.scanFailed,
          }
        : (() => {
            const receipt = receipts.find(
              (r) => r.importedAt === undefined && unreadable.has(r._id),
            )
            return receipt
              ? {
                  receiptId: receipt._id,
                  message: unreadable.get(receipt._id)!,
                }
              : null
          })()

  /** A finished read whose review was closed without taking the lines in. */
  const unreviewedScan =
    completedScan && !reviewSheetOpen && isUnread(completedScan.receiptId)
      ? completedScan
      : undefined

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
    completedScan,
    handleReceiptChange,
    failedRead,
    retryRead,
    unreviewedScan,
    reopenReview: () => {
      if (!unreviewedScan) return
      // The mode it was opened with, unless it was never opened here.
      if (activeScanId === unreviewedScan._id) setReviewSheetOpen(true)
      else {
        openReview(
          unreviewedScan._id,
          importModeForUnrequestedScan(receipts, unreviewedScan.receiptId),
        )
      }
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
    reviewReceiptPosition: receiptPosition(receipts, reviewReceiptId),
  }
}
