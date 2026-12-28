// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { getFunctionName } from 'convex/server'
import { ConvexError } from 'convex/values'
import type { FunctionReference } from 'convex/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useReceiptScan } from './use-receipt-scan.ts'
import { RECEIPT_IMAGE_MESSAGES } from '../../shared/receipt-image.ts'
import { waitingReadOf } from '../../shared/receipt-scan-status.ts'
import type { Id } from '../../convex/_generated/dataModel'

const billId = 'bill1' as Id<'bills'>

type Receipt = {
  _id: Id<'billReceipts'>
  url: string
  importedAt?: number
  receiptTotalCents?: number
  dismissedAt?: number
}

type Scan = {
  _id: Id<'receiptScans'>
  billId: Id<'bills'>
  receiptId?: Id<'billReceipts'>
  status: 'pending' | 'processing' | 'done' | 'failed'
  createdAt: number
  receiptTotalCents?: number
  errorMessage?: string
  extractedItems?: {
    name: string
    unitPriceCents: number
    quantity: number
    confidence: 'high' | 'low'
  }[]
}

const store: {
  receipts: Receipt[] | undefined
  latestScan: Scan | null | undefined
  /** Older scans of the bill, newest first, under the latest. */
  scans: Scan[]
} = { receipts: [], latestScan: null, scans: [] }

/**
 * The list as the server sends it: each photo names its read waiting for a
 * check, by the same rule (kept the same object while nothing changed).
 */
let listCache: {
  from: [Receipt[] | undefined, Scan | null | undefined, Scan[]]
  value: Receipt[] | undefined
} | null = null
function listReceipts() {
  const from = [store.receipts, store.latestScan, store.scans] as const
  if (listCache && from.every((part, i) => part === listCache?.from[i])) {
    return listCache.value
  }
  const scans = [
    ...(store.latestScan ? [store.latestScan] : []),
    ...store.scans,
  ]
  const value = store.receipts?.map((r) => {
    const waiting = waitingReadOf({ receipt: r, scans })
    return waiting ? { ...r, waitingScanId: waiting } : r
  })
  listCache = { from: [...from], value }
  return value
}

function scanById(args: unknown) {
  if (args === 'skip') return undefined
  const { scanId } = args as { scanId: string }
  return (
    [store.latestScan, ...store.scans].find((scan) => scan?._id === scanId) ??
    null
  )
}

const mutations = {
  'files:generateUploadUrl': vi.fn(),
  'billReceipts:addReceipt': vi.fn(),
  'billReceipts:removeReceipt': vi.fn(),
  'receiptScan:startScan': vi.fn(),
  'receiptScan:importScannedItems': vi.fn(),
  'receiptScan:undoImport': vi.fn(),
  'receiptScan:dismissScan': vi.fn(),
}

vi.mock('convex/react', () => ({
  useQuery: (fn: FunctionReference<'query'>, args: unknown) =>
    getFunctionName(fn) === 'billReceipts:listReceipts'
      ? listReceipts()
      : getFunctionName(fn) === 'receiptScan:getScan'
        ? scanById(args)
        : store.latestScan,
  useMutation: (fn: FunctionReference<'mutation'>) =>
    mutations[getFunctionName(fn) as keyof typeof mutations],
}))

const confirmAction = vi.hoisted(() =>
  vi.fn<() => Promise<boolean>>(() => Promise.resolve(true)),
)
vi.mock('#/components/confirm-action-provider.tsx', () => ({
  useConfirmAction: () => ({ confirm: confirmAction }),
}))

vi.mock('#/components/subscription/subscription-provider.tsx', () => ({
  useSubscriptionPaywall: () => ({ handleMutationError: () => false }),
}))

vi.mock('#/lib/prepare-receipt-image.ts', () => ({
  prepareReceiptImage: () =>
    Promise.resolve({
      blob: new Blob([new Uint8Array(4096)]),
      contentType: 'image/jpeg',
    }),
}))

const uploadReceiptPhoto = vi.hoisted(() =>
  vi.fn(() => Promise.resolve('storage1')),
)
vi.mock('#/lib/upload-receipt-photo.ts', () => ({ uploadReceiptPhoto }))

const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
  dismiss: vi.fn(),
}))
vi.mock('sonner', () => ({ toast }))

const rid = (n: number) => `r${n}` as Id<'billReceipts'>
const sid = (n: number) => `s${n}` as Id<'receiptScans'>

function receipt(n: number, extra: Partial<Receipt> = {}): Receipt {
  return { _id: rid(n), url: `https://img/${n}`, ...extra }
}

const TRUSTED_ITEMS: NonNullable<Scan['extractedItems']> = [
  { name: 'Шопска', unitPriceCents: 700, quantity: 1, confidence: 'high' },
  { name: 'Бира', unitPriceCents: 300, quantity: 2, confidence: 'high' },
]

function doneScan(n: number, receiptN: number, extra: Partial<Scan> = {}) {
  return {
    _id: sid(n),
    billId,
    receiptId: rid(receiptN),
    status: 'done' as const,
    createdAt: n,
    receiptTotalCents: 1300,
    extractedItems: TRUSTED_ITEMS,
    ...extra,
  }
}

type Items = Parameters<typeof useReceiptScan>[0]['items']

type Assignments = Parameters<typeof useReceiptScan>[0]['assignments']

/** The bill's lines as the hook sees them; change and rerender. */
let billLines: Items = []
let billAssignments: Assignments = []

function renderScan(items: Items = [], assignments: Assignments = []) {
  billLines = items
  billAssignments = assignments
  return renderHook(() =>
    useReceiptScan({
      billId,
      items: billLines,
      assignments: billAssignments,
      extras: {},
    }),
  )
}

type Hook = ReturnType<typeof renderScan>

/** A real file input, standing in for the camera. */
function cameraInput(hook: Hook): HTMLInputElement {
  const input = document.createElement('input')
  hook.result.current.cameraInputRef.current = input
  return input
}

/** Pick `count` photos; the list then shows them as the server would. */
async function upload(
  hook: Hook,
  count: number,
  firstN = 1,
  from?: HTMLInputElement,
) {
  let next = firstN
  mutations['billReceipts:addReceipt'].mockImplementation(() =>
    Promise.resolve(rid(next++)),
  )
  const files = Array.from(
    { length: count },
    (_, i) => new File(['x'], `${i}.jpg`, { type: 'image/jpeg' }),
  )
  let input = { files, value: 'x' } as unknown as HTMLInputElement
  if (from) {
    Object.defineProperty(from, 'files', { value: files, configurable: true })
    input = from
  }
  await act(async () => {
    await hook.result.current.handleReceiptChange({
      target: input,
    } as unknown as React.ChangeEvent<HTMLInputElement>)
  })
  store.receipts = [
    ...(store.receipts ?? []),
    ...Array.from({ length: count }, (_, i) => receipt(firstN + i)),
  ]
  hook.rerender()
}

/** The server's answer arrives. */
async function serve(hook: Hook, patch: Partial<typeof store>) {
  Object.assign(store, patch)
  await act(async () => {
    hook.rerender()
    await Promise.resolve()
  })
}

/** The trusted read went in: its scan is consumed, its receipt read. */
async function imported(hook: Hook, n = 1) {
  await serve(hook, {
    latestScan: null,
    receipts: [receipt(n, { importedAt: 2, receiptTotalCents: 1300 })],
  })
}

const startedFor = () =>
  mutations['receiptScan:startScan'].mock.calls.map(
    (call) => (call[0] as { receiptId: string }).receiptId,
  )

beforeEach(() => {
  store.receipts = []
  store.latestScan = null
  store.scans = []
  listCache = null
  for (const fn of Object.values(mutations)) fn.mockReset()
  mutations['files:generateUploadUrl'].mockResolvedValue('https://upload')
  mutations['billReceipts:removeReceipt'].mockResolvedValue(null)
  mutations['receiptScan:startScan'].mockResolvedValue(null)
  mutations['receiptScan:importScannedItems'].mockResolvedValue({
    lines: [
      { itemId: 'i1', name: 'Шопска', unitPriceCents: 700, quantity: 1 },
      { itemId: 'i2', name: 'Бира', unitPriceCents: 300, quantity: 2 },
    ],
  })
  mutations['receiptScan:undoImport'].mockResolvedValue({
    removed: 2,
    kept: 0,
  })
  confirmAction.mockReset()
  confirmAction.mockImplementation(() => Promise.resolve(true))
  toast.success.mockReset()
  toast.error.mockReset()
  toast.warning.mockReset()
  toast.info.mockReset()
})

afterEach(cleanup)

describe('useReceiptScan', () => {
  it('starts reading an uploaded photo by itself, with no upload toast', async () => {
    const hook = renderScan()
    await upload(hook, 1)
    expect(startedFor()).toEqual(['r1'])
    expect(hook.result.current.isScanning).toBe(true)
    expect(toast.success).not.toHaveBeenCalled()
  })

  it('reads several photos one after the other', async () => {
    const hook = renderScan()
    await upload(hook, 2)
    expect(startedFor()).toEqual(['r1'])

    await serve(hook, {
      latestScan: { ...doneScan(1, 1), status: 'processing' },
    })
    expect(startedFor()).toEqual(['r1'])

    await serve(hook, { latestScan: doneScan(1, 1) })
    // Imported: the scan is consumed and the receipt marked.
    await serve(hook, {
      latestScan: null,
      receipts: [
        receipt(1, { importedAt: 2, receiptTotalCents: 1300 }),
        receipt(2),
      ],
    })
    expect(startedFor()).toEqual(['r1', 'r2'])
  })

  it('puts a read it trusts straight on the bill, with one „Махни редовете“ under the photos', async () => {
    const hook = renderScan()
    await upload(hook, 1)
    await serve(hook, { latestScan: doneScan(1, 1) })

    expect(mutations['receiptScan:importScannedItems']).toHaveBeenCalledWith(
      expect.objectContaining({ scanId: 's1', mode: 'add' }),
    )
    expect(hook.result.current.reviewSheetOpen).toBe(false)
    // Said under the photos, with „Махни редовете“; no toast.
    expect(toast.success).not.toHaveBeenCalled()

    await imported(hook)
    expect(hook.result.current.status.state).toBe('imported')
    expect(hook.result.current.status.message).toBe('2 реда добавени.')
    expect(hook.result.current.status.showUndo).toBe(true)
    await act(async () => {
      hook.result.current.undoLastImport?.()
      await Promise.resolve()
    })
    expect(mutations['receiptScan:undoImport']).toHaveBeenCalledWith(
      expect.objectContaining({
        receiptId: 'r1',
        lines: expect.arrayContaining([
          expect.objectContaining({ itemId: 'i1' }),
        ]),
      }),
    )
    // Said under the photos, not in a toast.
    await serve(hook, { receipts: [receipt(1)] })
    expect(toast.success).not.toHaveBeenCalled()
    expect(hook.result.current.status.state).toBe('undone')
    expect(hook.result.current.status.message).toBe(
      'Редовете на бележката са махнати.',
    )
    expect(hook.result.current.status.actions).toEqual([
      { kind: 'readAgain', receiptId: 'r1' },
    ])
  })

  it('keeps the trusted reads of a batch together under one „Махни редовете“', async () => {
    mutations['receiptScan:importScannedItems']
      .mockResolvedValueOnce({
        lines: [
          { itemId: 'i1', name: 'Шопска', unitPriceCents: 700, quantity: 1 },
          { itemId: 'i2', name: 'Бира', unitPriceCents: 300, quantity: 2 },
        ],
      })
      .mockResolvedValueOnce({
        lines: [
          { itemId: 'i3', name: 'Кафе', unitPriceCents: 250, quantity: 1 },
        ],
      })
    const read = (n: number) =>
      receipt(n, { importedAt: 2, receiptTotalCents: 1300 })
    const hook = renderScan()
    await upload(hook, 2)
    await serve(hook, { latestScan: doneScan(1, 1) })
    await serve(hook, { latestScan: null, receipts: [read(1), receipt(2)] })
    // The queue read photo 2 by itself.
    expect(startedFor()).toEqual(['r1', 'r2'])
    await serve(hook, { latestScan: doneScan(2, 2) })
    await serve(hook, { latestScan: null, receipts: [read(1), read(2)] })

    expect(hook.result.current.status.state).toBe('imported')
    expect(hook.result.current.status.message).toBe(
      '3 реда от 2 бележки добавени.',
    )
    expect(hook.result.current.status.undoLabel).toBe('Махни редовете')
    await act(async () => {
      hook.result.current.undoLastImport?.()
      await Promise.resolve()
      await Promise.resolve()
    })
    const undone = mutations['receiptScan:undoImport'].mock.calls.map(
      (call) => (call[0] as { receiptId: string }).receiptId,
    )
    expect(undone).toEqual(['r1', 'r2'])
    await serve(hook, { receipts: [receipt(1), receipt(2)] })
    expect(hook.result.current.status.message).toBe(
      'Редовете на 2 бележки са махнати.',
    )
  })

  /** Photos 1..n went in by themselves, one after another. */
  async function readInARow(hook: Hook, count: number) {
    const read = (n: number) =>
      receipt(n, { importedAt: 2, receiptTotalCents: 1300 })
    const listed = (done: number) =>
      Array.from({ length: count }, (_, i) =>
        i < done ? read(i + 1) : receipt(i + 1),
      )
    await upload(hook, count)
    for (let n = 1; n <= count; n++) {
      await serve(hook, { latestScan: doneScan(n, n) })
      await serve(hook, { latestScan: null, receipts: listed(n) })
    }
    return { read }
  }

  const undoneReceipts = () =>
    mutations['receiptScan:undoImport'].mock.calls.map(
      (call) => (call[0] as { receiptId: string }).receiptId,
    )

  it('keeps what a half-failed „Махни редовете“ could not take off, and names what went', async () => {
    const hook = renderScan()
    const { read } = await readInARow(hook, 3)
    expect(hook.result.current.status.message).toBe(
      '6 реда от 3 бележки добавени.',
    )
    mutations['receiptScan:undoImport']
      .mockResolvedValueOnce({ removed: 2, kept: 0 })
      .mockRejectedValueOnce(new Error('net'))
    await act(async () => {
      hook.result.current.undoLastImport?.()
      for (let i = 0; i < 4; i++) await Promise.resolve()
    })
    expect(undoneReceipts()).toEqual(['r1', 'r2'])
    expect(toast.error).toHaveBeenCalled()
    await serve(hook, { receipts: [receipt(1), read(2), read(3)] })
    expect(hook.result.current.status.state).toBe('undone')
    expect(hook.result.current.status.message).toBe(
      'Редовете на бележка 1 са махнати.',
    )
    // Photos 2 and 3 are still offered, together.
    expect(hook.result.current.status.showUndo).toBe(true)
    expect(hook.result.current.status.undoLabel).toBe('Махни редовете')
    mutations['receiptScan:undoImport'].mockClear()
    await act(async () => {
      hook.result.current.undoLastImport?.()
      for (let i = 0; i < 4; i++) await Promise.resolve()
    })
    expect(undoneReceipts()).toEqual(['r2', 'r3'])
  })

  it('never brings back photos an undo still running took off, once a review adds lines', async () => {
    let finish: (result: { removed: number; kept: number }) => void = () =>
      undefined
    mutations['receiptScan:undoImport'].mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )
    const hook = renderScan()
    await readInARow(hook, 1)
    act(() => hook.result.current.undoLastImport?.())
    // The review of another read lands meanwhile.
    act(() =>
      hook.result.current.handleReviewImported([
        { itemId: 'i9', name: 'Вода', unitPriceCents: 200, quantity: 1 },
      ] as never),
    )
    await act(async () => {
      finish({ removed: 2, kept: 0 })
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(hook.result.current.status.message).toBe('1 ред добавен.')
    mutations['receiptScan:undoImport'].mockClear()
    mutations['receiptScan:undoImport'].mockResolvedValue({
      removed: 1,
      kept: 0,
    })
    await act(async () => {
      hook.result.current.undoLastImport?.()
      await Promise.resolve()
    })
    expect(mutations['receiptScan:undoImport']).toHaveBeenCalledTimes(1)
    expect(mutations['receiptScan:undoImport']).toHaveBeenCalledWith(
      expect.objectContaining({
        lines: [expect.objectContaining({ itemId: 'i9' })],
      }),
    )
  })

  it('goes on with the batch once photo 2’s check is taken in: one „Махни редовете“ takes back all three', async () => {
    const read = (n: number) =>
      receipt(n, { importedAt: 2, receiptTotalCents: 1300 })
    const hook = renderScan()
    await upload(hook, 3)
    await serve(hook, { latestScan: doneScan(1, 1) })
    await serve(hook, {
      latestScan: null,
      receipts: [read(1), receipt(2), receipt(3)],
    })
    // Photo 2's read is not trusted: closed, it waits for its check and
    // photo 3 waits for it.
    await serve(hook, {
      latestScan: doneScan(2, 2, { receiptTotalCents: 1800 }),
    })
    act(() => hook.result.current.setReviewSheetOpen(false))
    expect(startedFor()).toEqual(['r1', 'r2'])
    expect(hook.result.current.status.message).toBe(
      'Първо провери редовете на бележка 2.',
    )
    // The Host checks it and takes the lines in from the review.
    act(() => hook.result.current.reopenReview())
    act(() =>
      hook.result.current.handleReviewImported([
        {
          itemId: 'i3' as never,
          name: 'Хляб',
          unitPriceCents: 200,
          quantity: 1,
        },
      ]),
    )
    act(() => hook.result.current.setReviewSheetOpen(false))
    await serve(hook, {
      latestScan: null,
      receipts: [read(1), read(2), receipt(3)],
    })
    // Photo 3 is read by itself and joins the same batch.
    expect(startedFor()).toEqual(['r1', 'r2', 'r3'])
    await serve(hook, { latestScan: doneScan(3, 3) })
    await serve(hook, {
      latestScan: null,
      receipts: [read(1), read(2), read(3)],
    })
    expect(hook.result.current.status.message).toBe(
      '5 реда от 3 бележки добавени.',
    )
    await act(async () => {
      hook.result.current.undoLastImport?.()
      for (let i = 0; i < 6; i++) await Promise.resolve()
    })
    expect(undoneReceipts()).toEqual(['r1', 'r2', 'r3'])
  })

  it('lets the Host reopen a closed read again of a photo already read', async () => {
    store.receipts = [receipt(1, { importedAt: 2, receiptTotalCents: 1300 })]
    const hook = renderScan()
    // Read again after its import (another phone, or a closed review).
    await serve(hook, { latestScan: doneScan(5, 1) })
    expect(hook.result.current.reviewSheetOpen).toBe(true)
    act(() => hook.result.current.setReviewSheetOpen(false))
    expect(hook.result.current.unreviewedScan?._id).toBe('s5')
    expect(hook.result.current.status.actions[0]).toEqual({ kind: 'review' })
    act(() => hook.result.current.reopenReview())
    expect(hook.result.current.reviewSheetOpen).toBe(true)
    expect(hook.result.current.importMode).toBe('replaceReceipt')
  })

  it('asks for the currency of a receipt read again because it is not in euro', async () => {
    store.receipts = [receipt(1, { importedAt: 2, receiptTotalCents: 1300 })]
    const hook = renderScan()
    await act(async () => {
      await hook.result.current.scanReceipt(rid(1), { notInEuro: true })
    })
    await serve(hook, { latestScan: doneScan(5, 1) })
    expect(hook.result.current.reviewSheetOpen).toBe(true)
    expect(hook.result.current.reviewAsksCurrency).toBe(true)
    expect(hook.result.current.importMode).toBe('replaceReceipt')
    // Closed and opened again, it still asks.
    act(() => hook.result.current.setReviewSheetOpen(false))
    act(() => hook.result.current.reopenReview())
    expect(hook.result.current.reviewAsksCurrency).toBe(true)
  })

  it('holds every other read while a closed read again of a photo already read waits', async () => {
    store.receipts = [receipt(1, { importedAt: 2, receiptTotalCents: 1300 })]
    const hook = renderScan()
    // Photo 1 read again after its import; the Host closes its review.
    await serve(hook, { latestScan: doneScan(5, 1) })
    act(() => hook.result.current.setReviewSheetOpen(false))
    // Photo 2 still goes up, and waits for that check.
    await upload(hook, 1, 2)
    expect(mutations['billReceipts:addReceipt']).toHaveBeenCalledTimes(1)
    expect(startedFor()).toEqual([])
    expect(hook.result.current.queuedReads).toBe(1)
    expect(hook.result.current.status.message).toBe(
      'Първо провери редовете на бележка 1.',
    )
    expect(hook.result.current.waitingReceiptId).toBe('r1')
    act(() => hook.result.current.reopenReview())
    expect(hook.result.current.activeScanId).toBe('s5')
    expect(hook.result.current.importMode).toBe('replaceReceipt')
  })

  it('checks a reopened read never opened here against the receipts already in', async () => {
    const three = [
      { name: 'Шопска', unitPriceCents: 700, quantity: 1, confidence: 'high' },
      { name: 'Бира', unitPriceCents: 300, quantity: 2, confidence: 'high' },
      { name: 'Хляб', unitPriceCents: 200, quantity: 1, confidence: 'high' },
    ] as const
    const lines = three.map((line, i) => ({
      _id: `i${i}`,
      receiptId: rid(1),
      name: line.name,
      unitPriceCents: line.unitPriceCents,
      quantity: line.quantity,
    }))
    store.receipts = [
      receipt(1, { importedAt: 2, receiptTotalCents: 1500 }),
      receipt(2),
    ]
    // Photo 2's read (started on another phone) waits under a later failure.
    store.scans = [
      doneScan(3, 2, { receiptTotalCents: 1500, extractedItems: [...three] }),
    ]
    store.latestScan = {
      ...doneScan(4, 1),
      status: 'failed',
      extractedItems: undefined,
    }
    const hook = renderScan(lines as never)
    expect(hook.result.current.unreviewedScan?._id).toBe('s3')
    act(() => hook.result.current.reopenReview())
    await serve(hook, {})
    expect(hook.result.current.importMode).toBe('add')
    expect(hook.result.current.reviewDuplicateNumber).toBe(1)
  })

  it('checks a closed read again on reopen: no warning once that receipt’s lines were taken back', async () => {
    const three: NonNullable<Scan['extractedItems']> = [
      { name: 'Шопска', unitPriceCents: 700, quantity: 1, confidence: 'high' },
      { name: 'Бира', unitPriceCents: 300, quantity: 2, confidence: 'high' },
      { name: 'Хляб', unitPriceCents: 200, quantity: 1, confidence: 'high' },
    ]
    const same = { receiptTotalCents: 1500, extractedItems: three }
    mutations['receiptScan:importScannedItems'].mockResolvedValue({
      lines: three.map((line, i) => ({
        itemId: `i${i}`,
        name: line.name,
        unitPriceCents: line.unitPriceCents,
        quantity: line.quantity,
      })),
    })
    const hook = renderScan()
    await upload(hook, 2)
    // Photo 1 is trusted and goes in.
    await serve(hook, { latestScan: doneScan(1, 1, same) })
    billLines = three.map((line, i) => ({
      _id: `i${i}`,
      receiptId: rid(1),
      name: line.name,
      unitPriceCents: line.unitPriceCents,
      quantity: line.quantity,
    })) as never
    await serve(hook, {
      latestScan: null,
      receipts: [
        receipt(1, { importedAt: 2, receiptTotalCents: 1500 }),
        receipt(2),
      ],
    })
    // Photo 2 is the same receipt: its check warns, and is closed.
    await serve(hook, { latestScan: doneScan(3, 2, same) })
    expect(hook.result.current.reviewDuplicateNumber).toBe(1)
    act(() => hook.result.current.setReviewSheetOpen(false))
    // „Махни редовете“ takes photo 1's lines back.
    await act(async () => {
      hook.result.current.undoLastImport?.()
      await Promise.resolve()
    })
    billLines = []
    await serve(hook, { receipts: [receipt(1), receipt(2)] })
    // „Провери редовете“ on photo 2 no longer calls it receipt 1 again.
    act(() => hook.result.current.reopenReview())
    await serve(hook, {})
    expect(hook.result.current.importMode).toBe('add')
    expect(hook.result.current.reviewDuplicateNumber).toBeNull()
  })

  it('reads no other photo while a read waits: the viewers and the queue hold', async () => {
    const hook = renderScan()
    await upload(hook, 3)
    // Photo 1's read is not trusted; its check is closed.
    await serve(hook, {
      latestScan: doneScan(1, 1, { receiptTotalCents: 1800 }),
    })
    act(() => hook.result.current.setReviewSheetOpen(false))
    // Photo 3's viewer asks to read photo 2 (or 3): nothing starts.
    await act(async () => {
      await hook.result.current.scanReceipt(rid(2))
      await hook.result.current.scanReceipt(rid(3))
    })
    expect(startedFor()).toEqual(['r1'])
    // So photo 1 keeps its „?“ and its read: no second check, no paid read.
    expect(hook.result.current.waitingReceiptId).toBe('r1')
    expect(hook.result.current.status.message).toBe(
      'Първо провери редовете на бележка 1.',
    )
    expect(hook.result.current.status.actions.map((a) => a.kind)).toEqual([
      'review',
      'dismiss',
    ])
  })

  it.each([false, true])(
    'adds no read of a photo already read (lines from before they knew their receipt) by itself (not in euro: %s)',
    async (notInEuro) => {
      const unlinked = [
        { _id: 'i0', name: 'Шопска', unitPriceCents: 700, quantity: 1 },
        { _id: 'i1', name: 'Бира', unitPriceCents: 300, quantity: 2 },
      ] as unknown as Items
      store.receipts = [receipt(1, { importedAt: 2, receiptTotalCents: 1300 })]
      const hook = renderScan(unlinked)
      await act(async () => {
        await hook.result.current.scanReceipt(rid(1), { notInEuro })
      })
      // Which lines are its own is unknown: the Host is asked, and adds.
      expect(hook.result.current.preScanDialogOpen).toBe(true)
      await act(async () => {
        await hook.result.current.handlePreScanChoice('add')
      })
      expect(startedFor()).toEqual(['r1'])
      await serve(hook, { latestScan: doneScan(5, 1) })
      expect(hook.result.current.reviewAsksCurrency).toBe(notInEuro)
      // A trusted read, but its lines may be on the bill already: checked.
      expect(mutations['receiptScan:importScannedItems']).not.toHaveBeenCalled()
      expect(hook.result.current.reviewSheetOpen).toBe(true)
      expect(hook.result.current.importMode).toBe('add')
    },
  )

  it('shows no „?“ on a photo while its own trusted read goes in', async () => {
    let finish: (value: unknown) => void = () => undefined
    mutations['receiptScan:importScannedItems'].mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )
    const hook = renderScan()
    await upload(hook, 1)
    await serve(hook, { latestScan: doneScan(1, 1) })
    expect(mutations['receiptScan:importScannedItems']).toHaveBeenCalled()
    // The list names the read until the import lands: no badge meanwhile.
    expect(hook.result.current.waitingReceiptId).toBeNull()
    await act(async () => {
      finish({ lines: [] })
      await Promise.resolve()
    })
    await imported(hook)
    expect(hook.result.current.waitingReceiptId).toBeNull()
  })

  it('leaves an old read of a photo read since alone', async () => {
    store.receipts = [receipt(1, { importedAt: 9, receiptTotalCents: 1300 })]
    const hook = renderScan()
    await serve(hook, { latestScan: doneScan(5, 1) })
    expect(hook.result.current.reviewSheetOpen).toBe(false)
    expect(hook.result.current.unreviewedScan).toBeUndefined()
  })

  it('names the photo when one of several went in', async () => {
    const hook = renderScan()
    await upload(hook, 2)
    await serve(hook, { latestScan: doneScan(1, 1) })
    await serve(hook, {
      latestScan: null,
      receipts: [
        receipt(1, { importedAt: 2, receiptTotalCents: 1300 }),
        receipt(2),
      ],
    })
    // Photo 2 is read next; its note waits until reading ends.
    await serve(hook, {
      latestScan: {
        ...doneScan(2, 2),
        status: 'failed',
        extractedItems: undefined,
        errorMessage: RECEIPT_IMAGE_MESSAGES.scanFailed,
      },
    })
    await serve(hook, { latestScan: null })
    expect(hook.result.current.status.message).toBe(
      '2 реда от бележка 1 добавени.',
    )
    expect(hook.result.current.status.undoLabel).toBe(
      'Махни редовете на бележка 1',
    )
  })

  it('says „Махни редовете“ is at work, and offers it again when it fails', async () => {
    let fail: (error: Error) => void = () => undefined
    mutations['receiptScan:undoImport'].mockImplementation(
      () =>
        new Promise((_, reject) => {
          fail = reject
        }),
    )
    const hook = renderScan()
    await upload(hook, 1)
    await serve(hook, { latestScan: doneScan(1, 1) })
    await imported(hook)
    act(() => hook.result.current.undoLastImport?.())
    expect(hook.result.current.status.state).toBe('undoing')
    expect(hook.result.current.status.message).toBe('Махаме редовете…')
    expect(hook.result.current.status.showUndo).toBe(false)

    await act(async () => {
      fail(new Error('net'))
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(toast.error).toHaveBeenCalled()
    expect(hook.result.current.status.state).toBe('imported')
    expect(hook.result.current.status.showUndo).toBe(true)
    expect(hook.result.current.undoLastImport).not.toBeNull()
  })

  it('keeps an earlier read waiting for its check in view after a later one fails', async () => {
    // Photo 1's read waits, under the later failure.
    store.receipts = [receipt(1), receipt(2)]
    store.scans = [doneScan(1, 1)]
    const hook = renderScan()
    await serve(hook, {
      latestScan: {
        ...doneScan(2, 2),
        status: 'failed',
        extractedItems: undefined,
        errorMessage: RECEIPT_IMAGE_MESSAGES.noLines,
      },
    })
    expect(hook.result.current.status.state).toBe('unreviewed')
    expect(hook.result.current.waitingReceiptId).toBe('r1')
    expect(hook.result.current.failedReceiptId).toBe('r2')
  })

  it('says which lines „Махни редовете“ left because guests took them', async () => {
    mutations['receiptScan:undoImport'].mockResolvedValue({
      removed: 0,
      kept: 2,
    })
    const hook = renderScan()
    await upload(hook, 1)
    await serve(hook, { latestScan: doneScan(1, 1) })
    await imported(hook)
    await act(async () => {
      hook.result.current.undoLastImport?.()
      await Promise.resolve()
    })
    expect(toast.warning).not.toHaveBeenCalled()
    expect(hook.result.current.status.message).toBe(
      '2 реда останаха: вече са взети или променени.',
    )
  })

  it('opens the check for a read it does not trust', async () => {
    const hook = renderScan()
    await upload(hook, 1)
    await serve(hook, {
      latestScan: doneScan(1, 1, { receiptTotalCents: 1800 }),
    })
    expect(mutations['receiptScan:importScannedItems']).not.toHaveBeenCalled()
    expect(hook.result.current.reviewSheetOpen).toBe(true)
    expect(hook.result.current.activeScanId).toBe('s1')
    expect(hook.result.current.reviewReceiptUrl).toBe('https://img/1')
  })

  it('checks a read that looks like a receipt already on the bill, naming it', async () => {
    const three = [
      ...TRUSTED_ITEMS,
      { name: 'Хляб', unitPriceCents: 150, quantity: 1, confidence: 'high' },
    ] as NonNullable<Scan['extractedItems']>
    const items = three.map((item, i) => ({
      _id: `i${i}`,
      receiptId: rid(1),
      ...item,
    })) as unknown as Items
    store.receipts = [receipt(1, { importedAt: 1, receiptTotalCents: 1450 })]
    const hook = renderScan(items)
    await upload(hook, 1, 2)
    await serve(hook, {
      latestScan: doneScan(2, 2, {
        extractedItems: three,
        receiptTotalCents: 1450,
      }),
    })
    expect(mutations['receiptScan:importScannedItems']).not.toHaveBeenCalled()
    expect(hook.result.current.reviewSheetOpen).toBe(true)
    expect(hook.result.current.reviewDuplicateNumber).toBe(1)
  })

  it('stops reading the rest when a photo cannot be read', async () => {
    const hook = renderScan()
    await upload(hook, 2)
    await serve(hook, {
      latestScan: {
        ...doneScan(1, 1),
        status: 'failed',
        extractedItems: undefined,
        errorMessage: RECEIPT_IMAGE_MESSAGES.noLines,
      },
    })
    expect(startedFor()).toEqual(['r1'])
    expect(hook.result.current.failedRead).toEqual({
      receiptId: 'r1',
      message: RECEIPT_IMAGE_MESSAGES.noLines,
      kind: 'photo',
    })
    expect(hook.result.current.queuedReads).toBe(0)
  })

  it('holds the next photo while a closed check waits, until it is done', async () => {
    const hook = renderScan()
    await upload(hook, 2)
    await serve(hook, {
      latestScan: doneScan(1, 1, { receiptTotalCents: 1800 }),
    })
    act(() => hook.result.current.setReviewSheetOpen(false))
    hook.rerender()
    expect(hook.result.current.unreviewedScan?._id).toBe('s1')
    expect(startedFor()).toEqual(['r1'])
    expect(hook.result.current.queuedReads).toBe(1)

    // „Не добавяй“: the read goes, and the queue goes on by itself.
    await serve(hook, {
      latestScan: null,
      receipts: [receipt(1, { dismissedAt: 3 }), receipt(2)],
    })
    expect(startedFor()).toEqual(['r1', 'r2'])
  })

  it('goes on once the waiting photo is taken off the bill', async () => {
    const hook = renderScan()
    await upload(hook, 2)
    await serve(hook, {
      latestScan: doneScan(1, 1, { receiptTotalCents: 1800 }),
    })
    act(() => hook.result.current.setReviewSheetOpen(false))
    expect(startedFor()).toEqual(['r1'])
    await act(async () => {
      await hook.result.current.removeReceiptPhoto(rid(1))
    })
    expect(mutations['billReceipts:removeReceipt']).toHaveBeenCalledWith({
      receiptId: 'r1',
    })
    // Removing a photo deletes its read too.
    await serve(hook, { latestScan: null, receipts: [receipt(2)] })
    expect(startedFor()).toEqual(['r1', 'r2'])
  })

  it('starts no read from the add-or-replace choice once another photo’s read waits, and keeps the photo first in the queue', async () => {
    const typed = [
      { _id: 'i0', name: 'Хляб', unitPriceCents: 200, quantity: 1 },
    ] as unknown as Items
    store.receipts = [receipt(0)]
    const hook = renderScan(typed)
    // Lines typed in and no photo read: the Host is asked how to read it.
    await upload(hook, 1)
    expect(hook.result.current.preScanDialogOpen).toBe(true)
    // Meanwhile photo 0, read on another phone, waits for its check.
    await serve(hook, { scans: [doneScan(9, 0)] })
    await act(async () => {
      await hook.result.current.handlePreScanChoice('add')
    })
    expect(startedFor()).toEqual([])
    expect(hook.result.current.queuedReads).toBe(1)
    expect(hook.result.current.status.message).toBe(
      'Първо провери редовете на бележка 1.',
    )
    // Turned down there: photo 1 comes up again, and the Host is asked.
    await serve(hook, {
      scans: [],
      receipts: [receipt(0, { dismissedAt: 10 }), receipt(1)],
    })
    expect(hook.result.current.preScanDialogOpen).toBe(true)
    expect(hook.result.current.queuedReads).toBe(0)
  })

  it('pauses the queue, quietly, when the server says another phone’s read waits', async () => {
    let waitsElsewhere = true
    mutations['receiptScan:startScan'].mockImplementation(() =>
      waitsElsewhere
        ? Promise.reject(
            new ConvexError('Първо провери редовете на бележка 1.'),
          )
        : Promise.resolve(null),
    )
    store.receipts = [receipt(0)]
    const hook = renderScan()
    await upload(hook, 1)
    await act(async () => {
      await Promise.resolve()
    })
    // No toast, the photo stays queued, nothing reads.
    expect(toast.error).not.toHaveBeenCalled()
    expect(hook.result.current.queuedReads).toBe(1)
    expect(hook.result.current.isScanning).toBe(false)
    expect(startedFor().every((id) => id === 'r1')).toBe(true)
    // The list catches up: photo 0's read waits; the queue holds on it.
    await serve(hook, { scans: [doneScan(9, 0)] })
    const tried = startedFor().length
    hook.rerender()
    hook.rerender()
    expect(startedFor()).toHaveLength(tried)
    expect(hook.result.current.status.message).toBe(
      'Първо провери редовете на бележка 1.',
    )
    // Checked elsewhere and turned down: photo 1 is read.
    waitsElsewhere = false
    await serve(hook, {
      scans: [],
      receipts: [receipt(0, { dismissedAt: 10 }), receipt(1)],
    })
    expect(startedFor()).toHaveLength(tried + 1)
    expect(startedFor().at(-1)).toBe('r1')
  })

  it('passes over a photo read meanwhile once the check is done, never reading it twice', async () => {
    const hook = renderScan()
    await upload(hook, 3)
    await serve(hook, {
      latestScan: doneScan(1, 1, { receiptTotalCents: 1800 }),
    })
    act(() => hook.result.current.setReviewSheetOpen(false))
    // The check is turned down; photo 2 was read on another phone before.
    await serve(hook, {
      latestScan: null,
      receipts: [
        receipt(1, { dismissedAt: 4 }),
        receipt(2, { importedAt: 3 }),
        receipt(3),
      ],
    })
    expect(startedFor()).toEqual(['r1', 'r3'])
    expect(hook.result.current.queuedReads).toBe(0)
  })

  it('holds the queue while „Замени“ asks about guests’ claims: no second question, no photo passed over', async () => {
    const typed = [
      { _id: 'i0', name: 'Хляб', unitPriceCents: 200, quantity: 1 },
    ] as unknown as Items
    const claims = [
      { _id: 'a0', itemId: 'i0', participantId: 'p1' },
    ] as unknown as Assignments
    let answer: (yes: boolean) => void = () => {}
    confirmAction.mockImplementation(
      () =>
        new Promise<boolean>((resolve) => {
          answer = resolve
        }),
    )
    const hook = renderScan(typed, claims)
    await upload(hook, 2)
    // The bill has typed lines: the first photo asks add or replace.
    expect(hook.result.current.preScanDialogOpen).toBe(true)
    let choice: Promise<void> = Promise.resolve()
    act(() => {
      choice = hook.result.current.handlePreScanChoice('replace')
    })
    // The claims confirm is open: the queue must not move on to photo 2.
    await act(async () => {
      hook.rerender()
      await Promise.resolve()
    })
    expect(hook.result.current.preScanDialogOpen).toBe(false)
    expect(startedFor()).toEqual([])
    expect(hook.result.current.queuedReads).toBe(1)
    await act(async () => {
      answer(true)
      await choice
    })
    expect(startedFor()).toEqual(['r1'])
    expect(hook.result.current.queuedReads).toBe(1)
  })

  describe('a read that replaces lines offers no „Махни редовете“', () => {
    const replaced = [
      { itemId: 'i1', name: 'Шопска', unitPriceCents: 700, quantity: 1 },
      { itemId: 'i2', name: 'Бира', unitPriceCents: 300, quantity: 2 },
    ]

    it('replacing every line', async () => {
      const typed = [
        { _id: 'i0', name: 'Хляб', unitPriceCents: 200, quantity: 1 },
      ] as unknown as Items
      store.receipts = [receipt(1)]
      const hook = renderScan(typed)
      await act(async () => {
        await hook.result.current.scanReceipt(rid(1))
      })
      await act(async () => {
        await hook.result.current.handlePreScanChoice('replace')
      })
      await serve(hook, { latestScan: doneScan(1, 1) })
      expect(hook.result.current.importMode).toBe('replace')
      act(() => hook.result.current.handleReviewImported(replaced as never))
      expect(hook.result.current.status.message).toBe(
        'Редовете са заменени с 2 реда.',
      )
      expect(hook.result.current.status.showUndo).toBe(false)
      expect(hook.result.current.undoLastImport).toBeNull()
      expect(toast.success).not.toHaveBeenCalled()
    })

    it("replacing one receipt's lines", async () => {
      const own = [
        {
          _id: 'i5',
          receiptId: rid(1),
          name: 'Шопска',
          unitPriceCents: 700,
          quantity: 1,
        },
      ] as unknown as Items
      store.receipts = [receipt(1, { importedAt: 1, receiptTotalCents: 1300 })]
      const hook = renderScan(own)
      await act(async () => {
        await hook.result.current.scanReceipt(rid(1))
      })
      await serve(hook, { latestScan: doneScan(1, 1, { createdAt: 9 }) })
      expect(hook.result.current.importMode).toBe('replaceReceipt')
      act(() => hook.result.current.handleReviewImported(replaced as never))
      expect(hook.result.current.status.showUndo).toBe(false)
      expect(hook.result.current.undoLastImport).toBeNull()
    })
  })

  it('skips a waiting photo taken off the bill instead of stalling', async () => {
    const hook = renderScan()
    await upload(hook, 3)
    await serve(hook, {
      latestScan: { ...doneScan(1, 1), status: 'processing' },
    })
    // Another phone removes photo 2 while photo 1 is read.
    await serve(hook, { receipts: [receipt(1), receipt(3)] })
    await serve(hook, { latestScan: doneScan(1, 1) })
    await serve(hook, {
      latestScan: null,
      receipts: [receipt(1, { importedAt: 2 }), receipt(3)],
    })
    expect(startedFor()).toEqual(['r1', 'r3'])
  })

  it('keeps a too small photo from the reader and asks for another', async () => {
    const prepare = await import('#/lib/prepare-receipt-image.ts')
    vi.spyOn(prepare, 'prepareReceiptImage').mockResolvedValueOnce({
      blob: new Blob([new Uint8Array(10)]),
      contentType: 'image/jpeg',
    })
    const hook = renderScan()
    await upload(hook, 1)
    expect(startedFor()).toEqual([])
    expect(hook.result.current.failedRead).toMatchObject({
      receiptId: 'r1',
      kind: 'photo',
    })
  })

  describe('„Снимай пак“', () => {
    beforeEach(() => {
      store.receipts = [receipt(1)]
    })

    it('replaces the failed photo once the new camera photo is in', async () => {
      const hook = renderScan()
      const camera = cameraInput(hook)
      act(() => hook.result.current.retakePhoto(rid(1)))
      await upload(hook, 1, 2, camera)
      expect(mutations['billReceipts:removeReceipt']).toHaveBeenCalledWith({
        receiptId: 'r1',
      })
      const [added] =
        mutations['billReceipts:addReceipt'].mock.invocationCallOrder
      const [removed] =
        mutations['billReceipts:removeReceipt'].mock.invocationCallOrder
      expect(added).toBeLessThan(removed)
    })

    it('keeps the failed photo when the new one does not go up', async () => {
      const hook = renderScan()
      const camera = cameraInput(hook)
      act(() => hook.result.current.retakePhoto(rid(1)))
      mutations['billReceipts:addReceipt'].mockRejectedValue(new Error('net'))
      Object.defineProperty(camera, 'files', {
        value: [new File(['x'], 'a.jpg', { type: 'image/jpeg' })],
        configurable: true,
      })
      await act(async () => {
        await hook.result.current.handleReceiptChange({
          target: camera,
        } as unknown as React.ChangeEvent<HTMLInputElement>)
      })
      expect(mutations['billReceipts:removeReceipt']).not.toHaveBeenCalled()
      expect(toast.error).toHaveBeenCalled()
    })

    it('reads the new photo even when the old one will not go', async () => {
      const hook = renderScan()
      const camera = cameraInput(hook)
      act(() => hook.result.current.retakePhoto(rid(1)))
      mutations['billReceipts:removeReceipt'].mockRejectedValue(
        new Error('net'),
      )
      await upload(hook, 1, 2, camera)
      expect(toast.error).toHaveBeenCalled()
      expect(startedFor()).toEqual(['r2'])
    })

    it('on a full bill, says plainly when the old photo went and the new one did not', async () => {
      store.receipts = Array.from({ length: 10 }, (_, i) => receipt(i + 1))
      const hook = renderScan()
      const camera = cameraInput(hook)
      act(() => hook.result.current.retakePhoto(rid(1)))
      mutations['billReceipts:addReceipt'].mockRejectedValue(new Error('net'))
      Object.defineProperty(camera, 'files', {
        value: [new File(['x'], 'a.jpg', { type: 'image/jpeg' })],
        configurable: true,
      })
      await act(async () => {
        await hook.result.current.handleReceiptChange({
          target: camera,
        } as unknown as React.ChangeEvent<HTMLInputElement>)
      })
      expect(mutations['billReceipts:removeReceipt']).toHaveBeenCalledWith({
        receiptId: 'r1',
      })
      expect(toast.error).not.toHaveBeenCalled()
      expect(hook.result.current.status.state).toBe('failed')
      expect(hook.result.current.status.message).toBe(
        'Старата снимка е махната, но новата не се качи. Снимай бележката пак.',
      )
      expect(hook.result.current.status.actions).toEqual([{ kind: 'camera' }])
    })

    it('on a full bill: uploads first, then makes room, then adds', async () => {
      store.receipts = Array.from({ length: 10 }, (_, i) => receipt(i + 1))
      const hook = renderScan()
      const camera = cameraInput(hook)
      act(() => hook.result.current.retakePhoto(rid(1)))
      uploadReceiptPhoto.mockClear()
      await upload(hook, 1, 11, camera)
      const [uploaded] = uploadReceiptPhoto.mock.invocationCallOrder
      const [removed] =
        mutations['billReceipts:removeReceipt'].mock.invocationCallOrder
      const [added] =
        mutations['billReceipts:addReceipt'].mock.invocationCallOrder
      expect(mutations['billReceipts:removeReceipt']).toHaveBeenCalledWith({
        receiptId: 'r1',
      })
      expect(uploaded).toBeLessThan(removed)
      expect(removed).toBeLessThan(added)
    })

    it('keeps the photo when the camera is closed without one', async () => {
      const hook = renderScan()
      const camera = cameraInput(hook)
      act(() => hook.result.current.retakePhoto(rid(1)))
      camera.dispatchEvent(new Event('cancel'))
      await upload(hook, 1, 2, camera)
      expect(mutations['billReceipts:removeReceipt']).not.toHaveBeenCalled()
    })

    it('keeps the photo when a later pick comes from the gallery', async () => {
      const hook = renderScan()
      cameraInput(hook)
      act(() => hook.result.current.retakePhoto(rid(1)))
      await upload(hook, 1, 2)
      expect(mutations['billReceipts:removeReceipt']).not.toHaveBeenCalled()
    })

    it('keeps a photo that has lines by now', async () => {
      const items = [
        {
          _id: 'i1',
          receiptId: rid(1),
          name: 'Бира',
          unitPriceCents: 300,
          quantity: 1,
        },
      ] as unknown as Parameters<typeof useReceiptScan>[0]['items']
      const hook = renderScan(items)
      const camera = cameraInput(hook)
      act(() => hook.result.current.retakePhoto(rid(1)))
      await upload(hook, 1, 2, camera)
      expect(mutations['billReceipts:removeReceipt']).not.toHaveBeenCalled()
    })
  })

  it('stops reading when the photo is removed on another phone mid-read', async () => {
    const hook = renderScan()
    await upload(hook, 1)
    await serve(hook, {
      latestScan: { ...doneScan(1, 1), status: 'processing' },
    })
    expect(hook.result.current.isReading).toBe(true)
    // Removing the photo deletes its scan too.
    await serve(hook, { receipts: [], latestScan: null })
    expect(hook.result.current.isScanning).toBe(false)
    expect(hook.result.current.isReading).toBe(false)
  })

  it('stops waiting when the photo goes before its scan was seen', async () => {
    const hook = renderScan()
    await upload(hook, 1)
    expect(hook.result.current.isScanning).toBe(true)
    await serve(hook, { receipts: [] })
    expect(hook.result.current.isScanning).toBe(false)
  })

  it('reopens a closed review in the mode it was opened with', async () => {
    const typed = [
      { _id: 'i0', name: 'Хляб', unitPriceCents: 200, quantity: 1 },
    ] as unknown as Parameters<typeof useReceiptScan>[0]['items']
    store.receipts = [receipt(1), receipt(2)]
    const hook = renderScan(typed)
    await act(async () => {
      await hook.result.current.scanReceipt(rid(1))
    })
    await act(async () => {
      await hook.result.current.handlePreScanChoice('replace')
    })
    await serve(hook, {
      latestScan: doneScan(1, 1, { receiptTotalCents: 9999 }),
    })
    expect(hook.result.current.importMode).toBe('replace')
    act(() => hook.result.current.setReviewSheetOpen(false))

    // Another photo is read meanwhile, in another mode.
    await act(async () => {
      await hook.result.current.scanReceipt(rid(2))
    })
    await act(async () => {
      await hook.result.current.handlePreScanChoice('add')
    })
    await serve(hook, {
      latestScan: { ...doneScan(2, 2), status: 'processing', createdAt: 5 },
    })
    // Its scan goes away; the first read is the latest again.
    await serve(hook, {
      latestScan: doneScan(1, 1, { receiptTotalCents: 9999 }),
    })
    act(() => hook.result.current.reopenReview())
    expect(hook.result.current.reviewSheetOpen).toBe(true)
    expect(hook.result.current.importMode).toBe('replace')
  })

  it('ignores an older failure of another photo while one is read', async () => {
    const hook = renderScan()
    await upload(hook, 3)
    await serve(hook, { latestScan: doneScan(1, 1) })
    await serve(hook, {
      latestScan: null,
      receipts: [receipt(1, { importedAt: 2 }), receipt(2), receipt(3)],
    })
    expect(startedFor()).toEqual(['r1', 'r2'])
    await serve(hook, {
      latestScan: {
        ...doneScan(9, 1),
        status: 'failed',
        createdAt: 0,
        extractedItems: undefined,
      },
    })
    expect(hook.result.current.isScanning).toBe(true)
    expect(hook.result.current.queuedReads).toBe(1)
  })

  it('counts a photo about to be read as reading, with no flash', async () => {
    const hook = renderScan()
    mutations['billReceipts:addReceipt'].mockResolvedValue(rid(1))
    const files = [new File(['x'], 'a.jpg', { type: 'image/jpeg' })]
    await act(async () => {
      await hook.result.current.handleReceiptChange({
        target: { files, value: 'x' },
      } as unknown as React.ChangeEvent<HTMLInputElement>)
    })
    // Uploaded, not listed yet, not started: still reading.
    expect(hook.result.current.isUploading).toBe(false)
    expect(startedFor()).toEqual([])
    expect(hook.result.current.isReading).toBe(true)
  })

  it('says so plainly when „Махни редовете“ finds nothing left to take off', async () => {
    mutations['receiptScan:undoImport'].mockResolvedValue({
      removed: 0,
      kept: 0,
    })
    const hook = renderScan()
    await upload(hook, 1)
    await serve(hook, { latestScan: doneScan(1, 1) })
    await imported(hook)
    await act(async () => {
      hook.result.current.undoLastImport?.()
      await Promise.resolve()
    })
    expect(toast.info).not.toHaveBeenCalled()
    expect(hook.result.current.status.message).toBe(
      'Редовете вече не са в сметката.',
    )
    expect(hook.result.current.undoLastImport).toBeNull()
  })

  describe('„Махни редовете“ goes once the Host touches that receipt', () => {
    const importedLines = [
      {
        _id: 'i1',
        receiptId: rid(1),
        name: 'Шопска',
        unitPriceCents: 700,
        quantity: 1,
      },
      {
        _id: 'i2',
        receiptId: rid(1),
        name: 'Бира',
        unitPriceCents: 300,
        quantity: 2,
      },
    ]

    async function importedBill() {
      const hook = renderScan()
      await upload(hook, 1)
      await serve(hook, { latestScan: doneScan(1, 1) })
      billLines = importedLines as unknown as Items
      hook.rerender()
      expect(hook.result.current.undoLastImport).not.toBeNull()
      return hook
    }

    it('when a line is added to it by hand', async () => {
      const hook = await importedBill()
      billLines = [
        ...importedLines,
        {
          _id: 'i3',
          receiptId: rid(1),
          name: 'Пропуснат ред',
          unitPriceCents: 300,
          quantity: 1,
        },
      ] as unknown as Items
      hook.rerender()
      expect(hook.result.current.undoLastImport).toBeNull()
    })

    it('when one of its lines is edited', async () => {
      const hook = await importedBill()
      billLines = [
        { ...importedLines[0], note: 'без лук' },
        importedLines[1],
      ] as unknown as Items
      hook.rerender()
      expect(hook.result.current.undoLastImport).toBeNull()
    })

    it('not when a line goes onto another receipt', async () => {
      const hook = await importedBill()
      billLines = [
        ...importedLines,
        {
          _id: 'i9',
          receiptId: rid(5),
          name: 'Вода',
          unitPriceCents: 200,
          quantity: 1,
        },
      ] as unknown as Items
      hook.rerender()
      expect(hook.result.current.undoLastImport).not.toBeNull()
    })
  })

  it('offers no „Махни редовете“ once the receipt is read again', async () => {
    const hook = renderScan()
    await upload(hook, 1)
    await serve(hook, { latestScan: doneScan(1, 1) })
    await serve(hook, {
      latestScan: null,
      receipts: [receipt(1, { importedAt: 2, receiptTotalCents: 1300 })],
    })
    expect(hook.result.current.undoLastImport).not.toBeNull()
    await act(async () => {
      await hook.result.current.scanReceipt(rid(1))
    })
    expect(startedFor()).toEqual(['r1', 'r1'])
    expect(hook.result.current.undoLastImport).toBeNull()
  })

  it('stops waiting when its read goes away while the photo stays', async () => {
    const hook = renderScan()
    await upload(hook, 1)
    await serve(hook, {
      latestScan: { ...doneScan(1, 1), status: 'processing' },
    })
    expect(hook.result.current.isReading).toBe(true)
    // Dismissed or consumed on another phone; the photo is still listed.
    await serve(hook, { latestScan: null })
    expect(hook.result.current.receipts.map((r) => r._id)).toEqual(['r1'])
    expect(hook.result.current.isScanning).toBe(false)
    expect(hook.result.current.isReading).toBe(false)
  })

  it('stops the batch when a read is refused (quota) and says why', async () => {
    mutations['receiptScan:startScan'].mockRejectedValueOnce(new Error('quota'))
    const hook = renderScan()
    await upload(hook, 2)
    await act(async () => {
      await Promise.resolve()
    })
    hook.rerender()
    expect(startedFor()).toEqual(['r1'])
    expect(toast.error).toHaveBeenCalled()
    expect(hook.result.current.queuedReads).toBe(0)
    expect(hook.result.current.isScanning).toBe(false)
    expect(hook.result.current.isReading).toBe(false)
  })

  it('keeps „Махни редовете“ under the photos until the next action', async () => {
    const hook = renderScan()
    await upload(hook, 1)
    await serve(hook, { latestScan: doneScan(1, 1) })
    expect(hook.result.current.undoLastImport).not.toBeNull()
    await upload(hook, 1, 2)
    expect(hook.result.current.undoLastImport).toBeNull()
  })

  it('never puts in by itself a read started on another phone', async () => {
    store.receipts = [receipt(1)]
    const hook = renderScan()
    await serve(hook, { latestScan: doneScan(1, 1) })
    expect(mutations['receiptScan:importScannedItems']).not.toHaveBeenCalled()
    expect(hook.result.current.reviewSheetOpen).toBe(true)
  })

  describe('„Махни редовете“ for another photo in every state but reading', () => {
    it('while photo 2 waits for its check', async () => {
      const hook = renderScan()
      await upload(hook, 2)
      await serve(hook, { latestScan: doneScan(1, 1) })
      await serve(hook, {
        latestScan: null,
        receipts: [
          receipt(1, { importedAt: 2, receiptTotalCents: 1300 }),
          receipt(2),
        ],
      })
      await serve(hook, {
        latestScan: doneScan(3, 2, { receiptTotalCents: 1800 }),
      })
      act(() => hook.result.current.setReviewSheetOpen(false))
      expect(hook.result.current.status.state).toBe('unreviewed')
      expect(hook.result.current.status.showUndo).toBe(true)
      expect(hook.result.current.undoLastImport).not.toBeNull()
    })

    it('after photo 1 failed', async () => {
      const hook = renderScan()
      await upload(hook, 1)
      const failed = {
        ...doneScan(1, 1),
        status: 'failed' as const,
        extractedItems: undefined,
        errorMessage: RECEIPT_IMAGE_MESSAGES.noLines,
      }
      await serve(hook, { latestScan: failed })
      await upload(hook, 1, 2)
      await serve(hook, { latestScan: doneScan(2, 2) })
      await serve(hook, {
        latestScan: failed,
        receipts: [
          receipt(1),
          receipt(2, { importedAt: 3, receiptTotalCents: 1300 }),
        ],
      })
      expect(hook.result.current.status.state).toBe('failed')
      expect(hook.result.current.status.showUndo).toBe(true)
    })
  })
})
