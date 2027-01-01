// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { getFunctionName } from 'convex/server'
import { ConvexError } from 'convex/values'
import type { FunctionReference } from 'convex/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useReceiptScan } from './use-receipt-scan.ts'
import type { ImportedLine } from './use-receipt-scan.ts'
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
  linesByItself?: ImportedLine[]
}

type Scan = {
  _id: Id<'receiptScans'>
  billId: Id<'bills'>
  receiptId?: Id<'billReceipts'>
  status: 'pending' | 'processing' | 'done' | 'failed'
  createdAt: number
  receiptTotalCents?: number
  foreign?: boolean
  errorMessage?: string
  importIfUnchanged?: string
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
  scans: Scan[]
} = { receipts: [], latestScan: null, scans: [] }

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
  'receiptScan:undoImport': vi.fn(),
  'receiptScan:dismissScan': vi.fn(),
}

/** What the server has now, whatever the page last saw. */
const server: { receipts: Receipt[]; items: unknown[] } = {
  receipts: [],
  items: [],
}
const convexClient = {
  query: (fn: FunctionReference<'query'>) =>
    Promise.resolve(
      getFunctionName(fn) === 'bills:get'
        ? { items: server.items, assignments: [] }
        : server.receipts,
    ),
}

vi.mock('convex/react', () => ({
  useConvex: () => convexClient,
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
      money: {
        moves: () => false,
        allows: (_change, base) =>
          base ? confirmAction() : Promise.resolve(true),
      },
    }),
  )
}

type Hook = ReturnType<typeof renderScan>

function cameraInput(hook: Hook): HTMLInputElement {
  const input = document.createElement('input')
  hook.result.current.cameraInputRef.current = input
  return input
}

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

async function serve(hook: Hook, patch: Partial<typeof store>) {
  Object.assign(store, patch)
  await act(async () => {
    hook.rerender()
    await Promise.resolve()
  })
}

/** The lines of photo `n`, as the server puts a clean read of it on the bill. */
function linesOfPhoto(n: number): Items {
  return [
    { _id: `i${n}1`, name: 'Шопска', unitPriceCents: 700, quantity: 1 },
    { _id: `i${n}2`, name: 'Бира', unitPriceCents: 300, quantity: 2 },
  ].map((line) => ({ ...line, receiptId: rid(n) })) as unknown as Items
}

/** The server put photo `n`'s read on the bill by itself. */
async function goesIn(
  hook: Hook,
  n = 1,
  receipts = [receipt(n, { importedAt: 2, receiptTotalCents: 1300 })],
) {
  const lines = linesOfPhoto(n)
  billLines = [...billLines, ...lines]
  const linesByItself = lines.map((line) => ({
    itemId: line._id,
    name: line.name,
    unitPriceCents: line.unitPriceCents,
    quantity: line.quantity,
  }))
  await serve(hook, {
    latestScan: null,
    receipts: receipts.map((r) =>
      // The server keeps each photo's until they are undone.
      r._id === rid(n)
        ? { ...r, linesByItself }
        : {
            ...store.receipts?.find((held) => held._id === r._id),
            ...r,
          },
    ),
  })
}

async function readInARow(hook: Hook, count: number) {
  const read = (n: number) =>
    receipt(n, { importedAt: 2, receiptTotalCents: 1300 })
  const listed = (done: number) =>
    Array.from({ length: count }, (_, i) =>
      i < done ? read(i + 1) : receipt(i + 1),
    )
  await upload(hook, count)
  for (let n = 1; n <= count; n++) {
    await goesIn(hook, n, listed(n))
  }
  return { read }
}

const startedFor = () =>
  mutations['receiptScan:startScan'].mock.calls.map(
    (call) => (call[0] as { receiptId: string }).receiptId,
  )

const undoneReceipts = () =>
  mutations['receiptScan:undoImport'].mock.calls.map(
    (call) => (call[0] as { receiptId: string }).receiptId,
  )

function resetStore() {
  store.receipts = []
  store.latestScan = null
  store.scans = []
  listCache = null
  server.receipts = []
  server.items = []
}

beforeEach(() => {
  resetStore()
  for (const fn of Object.values(mutations)) fn.mockReset()
  mutations['files:generateUploadUrl'].mockResolvedValue('https://upload')
  mutations['billReceipts:removeReceipt'].mockResolvedValue(null)
  mutations['receiptScan:startScan'].mockResolvedValue(null)
  mutations['receiptScan:dismissScan'].mockResolvedValue(null)
  mutations['receiptScan:undoImport'].mockResolvedValue({
    removed: 2,
    kept: 0,
  })
  confirmAction.mockReset().mockResolvedValue(true)
  toast.success.mockReset()
  toast.error.mockReset()
  toast.warning.mockReset()
  toast.info.mockReset()
})

afterEach(cleanup)

describe('useReceiptScan', () => {
  it('says a read went in by itself, and opens the review for one the server left to check', async () => {
    const hook = renderScan()
    await upload(hook, 1)
    expect(mutations['receiptScan:startScan']).toHaveBeenCalledWith({
      billId,
      receiptId: 'r1',
      byItself: true,
    })
    expect(hook.result.current.isScanning).toBe(true)
    await goesIn(hook)
    expect(hook.result.current.isScanning).toBe(false)
    expect(hook.result.current.reviewSheetOpen).toBe(false)
    expect(hook.result.current.status.state).toBe('imported')
    expect(hook.result.current.status.message).toBe('2 реда добавени.')
    expect(hook.result.current.status.showUndo).toBe(true)
    expect(toast.success).not.toHaveBeenCalled()
    hook.unmount()

    // Reloaded while it was being read: the same, with no request of its own.
    resetStore()
    store.receipts = [receipt(1)]
    store.latestScan = {
      ...doneScan(1, 1),
      status: 'processing',
      importIfUnchanged: 'key',
    }
    const reloaded = renderScan()
    expect(reloaded.result.current.status.state).toBe('reading')
    await goesIn(reloaded)
    expect(reloaded.result.current.status.message).toBe('2 реда добавени.')
    expect(reloaded.result.current.reviewSheetOpen).toBe(false)
    reloaded.unmount()

    // Went in with the page closed: still said, and still taken off in a tap.
    const back = renderScan(billLines)
    expect(back.result.current.status).toMatchObject({
      message: '2 реда добавени.',
      showUndo: true,
    })
    await act(async () => {
      back.result.current.undoLastImport?.()
      await Promise.resolve()
    })
    expect(undoneReceipts()).toEqual(['r1'])
    back.unmount()
    // A line changed or deleted by hand since: nothing to take back whole.
    const changed = renderScan([{ ...billLines[0], unitPriceCents: 1 }])
    expect(changed.result.current.status.showUndo).toBe(false)
    changed.unmount()

    // Untrusted read opens review instead of auto-importing.
    resetStore()
    const untrusted = renderScan()
    await upload(untrusted, 1)
    await serve(untrusted, {
      latestScan: doneScan(2, 1, { receiptTotalCents: 1800 }),
    })
    expect(untrusted.result.current.reviewSheetOpen).toBe(true)
    expect(untrusted.result.current.activeScanId).toBe('s2')
    expect(untrusted.result.current.reviewReceiptUrl).toBe('https://img/1')
    untrusted.unmount()

    // A read another phone asked for is checked here too; stale scan older than importedAt is ignored.
    resetStore()
    store.receipts = [receipt(1)]
    const otherPhone = renderScan()
    await serve(otherPhone, { latestScan: doneScan(3, 1) })
    expect(otherPhone.result.current.reviewSheetOpen).toBe(true)
    otherPhone.unmount()

    resetStore()
    store.receipts = [receipt(1, { importedAt: 9, receiptTotalCents: 1300 })]
    const stale = renderScan()
    await serve(stale, { latestScan: doneScan(5, 1) })
    expect(stale.result.current.reviewSheetOpen).toBe(false)
    expect(stale.result.current.unreviewedScan).toBeUndefined()
  })

  it('says a slow upload, lets the Host type or cancel it, and takes off a photo that lands late', async () => {
    vi.useFakeTimers()
    try {
      const hook = renderScan()
      let land = (_id: string) => {}
      mutations['billReceipts:addReceipt'].mockReturnValue(
        new Promise((resolve) => {
          land = resolve
        }),
      )
      let done: Promise<void> | undefined
      await act(async () => {
        done = hook.result.current.handleReceiptChange({
          target: { files: [new File(['x'], 'a.jpg')], value: 'x' },
        } as unknown as React.ChangeEvent<HTMLInputElement>)
        await vi.advanceTimersByTimeAsync(5000)
      })
      expect(hook.result.current.status.actions).toEqual([])
      await act(() => vi.advanceTimersByTimeAsync(2000))
      expect(hook.result.current.status.actions.map((a) => a.kind)).toEqual([
        'typeMeanwhile',
        'cancelUpload',
      ])
      await act(async () => {
        hook.result.current.cancelUpload()
        await done
      })
      expect(hook.result.current.status.state).toBe('none')
      expect(toast.error).not.toHaveBeenCalled()
      await act(async () => {
        land('r1')
        await Promise.resolve()
      })
      expect(mutations['billReceipts:removeReceipt']).toHaveBeenCalledWith({
        receiptId: 'r1',
      })
      expect(startedFor()).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })

  it('reads the photos that went up after the Host left, once they are back', async () => {
    const hook = renderScan()
    let next = 1
    mutations['billReceipts:addReceipt'].mockImplementation(() =>
      Promise.resolve(rid(next++)),
    )
    const going = hook.result.current.handleReceiptChange({
      target: {
        files: ['a.jpg', 'b.jpg', 'c.jpg'].map((n) => new File(['x'], n)),
        value: 'x',
      },
    } as unknown as React.ChangeEvent<HTMLInputElement>)
    hook.unmount()
    server.receipts = [receipt(1), receipt(2), receipt(3)]
    await going
    expect(startedFor()).toEqual(['r1'])

    store.receipts = [
      receipt(1, { importedAt: 2, receiptTotalCents: 1300 }),
      receipt(2),
      receipt(3),
    ]
    const back = renderScan(linesOfPhoto(1))
    await serve(back, {})
    expect(startedFor()).toEqual(['r1', 'r2'])
    await goesIn(back, 2, [
      receipt(1, { importedAt: 2, receiptTotalCents: 1300 }),
      receipt(2, { importedAt: 3, receiptTotalCents: 1300 }),
      receipt(3),
    ])
    expect(startedFor()).toEqual(['r1', 'r2', 'r3'])
  })

  it('asks about lines typed while the photo went up, also once the Host left and is back', async () => {
    const typed = [
      { _id: 'i0', name: 'Хляб', unitPriceCents: 200, quantity: 1 },
    ] as unknown as Items
    const hook = renderScan()
    mutations['billReceipts:addReceipt'].mockResolvedValue(rid(1))
    const going = hook.result.current.handleReceiptChange({
      target: { files: [new File(['x'], 'a.jpg')], value: 'x' },
    } as unknown as React.ChangeEvent<HTMLInputElement>)
    hook.unmount()
    // Typed since the upload began: the page that is gone never saw it.
    server.receipts = [receipt(1)]
    server.items = typed
    await going
    expect(startedFor()).toEqual([])

    store.receipts = [receipt(1)]
    const back = renderScan(typed)
    await serve(back, {})
    expect(startedFor()).toEqual([])
    expect(back.result.current.preScanDialogOpen).toBe(true)
    await act(() => back.result.current.handlePreScanChoice('add'))
    expect(mutations['receiptScan:startScan']).toHaveBeenLastCalledWith({
      billId,
      receiptId: 'r1',
      byItself: true,
      besideLines: ['i0'],
    })
    await goesIn(back)
    expect(back.result.current.status).toMatchObject({
      state: 'imported',
      onTop: true,
    })

    // The next photo: the Host chose about that line already.
    store.receipts = [receipt(1, { importedAt: 2, receiptTotalCents: 1300 })]
    await upload(back, 1, 2)
    expect(mutations['receiptScan:startScan']).toHaveBeenLastCalledWith({
      billId,
      receiptId: 'r2',
      byItself: true,
      besideLines: ['i0'],
    })

    // A line typed while that one is read: the server leaves it for the check.
    billLines = [
      ...billLines,
      { _id: 'i9', name: 'Вода', unitPriceCents: 150, quantity: 1 },
    ] as unknown as Items
    expect(back.result.current.reviewBesideOwnLines).toBe(false)
    await serve(back, { latestScan: doneScan(7, 2) })
    expect(back.result.current.reviewSheetOpen).toBe(true)
    expect(back.result.current.reviewBesideOwnLines).toBe(true)
    back.unmount()

    // Left again with only a receipt's lines there: nothing to ask about.
    resetStore()
    store.receipts = [receipt(1, { importedAt: 2, receiptTotalCents: 1300 })]
    const second = renderScan(linesOfPhoto(1))
    mutations['billReceipts:addReceipt'].mockResolvedValue(rid(2))
    const landing = second.result.current.handleReceiptChange({
      target: { files: [new File(['x'], 'b.jpg')], value: 'x' },
    } as unknown as React.ChangeEvent<HTMLInputElement>)
    second.unmount()
    server.receipts = [...store.receipts, receipt(2)]
    server.items = linesOfPhoto(1)
    mutations['receiptScan:startScan'].mockClear()
    await landing
    expect(startedFor()).toEqual(['r2'])
  })

  it('reads multi-photo uploads sequentially, skips already-read or removed photos, and stops if active read vanishes', async () => {
    const hook = renderScan()
    await upload(hook, 3)
    expect(startedFor()).toEqual(['r1'])

    await serve(hook, {
      latestScan: { ...doneScan(1, 1), status: 'processing' },
    })
    expect(startedFor()).toEqual(['r1'])

    // Photo 2 removed on another phone while photo 1 is reading -> jumps to photo 3.
    await serve(hook, { receipts: [receipt(1), receipt(3)] })
    await goesIn(hook, 1, [receipt(1, { importedAt: 2 }), receipt(3)])
    expect(startedFor()).toEqual(['r1', 'r3'])

    // Active photo/scan vanishes mid-read -> stops waiting cleanly.
    await serve(hook, {
      latestScan: { ...doneScan(3, 3), status: 'processing' },
    })
    expect(hook.result.current.isReading).toBe(true)
    await serve(hook, { latestScan: null })
    expect(hook.result.current.isScanning).toBe(false)
    expect(hook.result.current.isReading).toBe(false)
  })

  it('blocks reads and holds the queue while a review waits, on server check-first refusal, and during replace confirm', async () => {
    const hook = renderScan()
    await upload(hook, 2)
    await serve(hook, {
      latestScan: doneScan(1, 1, { receiptTotalCents: 1800 }),
    })
    act(() => hook.result.current.setReviewSheetOpen(false))
    expect(hook.result.current.waitingReceiptId).toBe('r1')
    expect(hook.result.current.queuedReads).toBe(1)
    expect(hook.result.current.status.message).toBe(
      'Първо провери редовете на бележка 1.',
    )

    // Trying to scan photo 2 while photo 1 waits does not start a second scan.
    await act(async () => {
      await hook.result.current.scanReceipt(rid(2))
    })
    expect(startedFor()).toEqual(['r1'])

    // Removing the waiting photo unblocks the queue.
    await act(async () => {
      await hook.result.current.removeReceiptPhoto(rid(1))
    })
    expect(mutations['billReceipts:removeReceipt']).toHaveBeenCalledWith({
      receiptId: 'r1',
    })
    await serve(hook, { latestScan: null, receipts: [receipt(2)] })
    expect(startedFor()).toEqual(['r1', 'r2'])
    hook.unmount()

    // Server check-first refusal pauses queue quietly without toast until waiting read clears.
    resetStore()
    mutations['receiptScan:startScan'].mockReset()
    let waitsElsewhere = true
    mutations['receiptScan:startScan'].mockImplementation(() =>
      waitsElsewhere
        ? Promise.reject(
            new ConvexError('Първо провери редовете на бележка 1.'),
          )
        : Promise.resolve(null),
    )
    store.receipts = [receipt(0)]
    const paused = renderScan()
    await upload(paused, 1)
    await act(async () => {
      await Promise.resolve()
    })
    expect(toast.error).not.toHaveBeenCalled()
    expect(paused.result.current.queuedReads).toBe(1)
    await serve(paused, { scans: [doneScan(9, 0)] })
    const tried = startedFor().length
    waitsElsewhere = false
    await serve(paused, {
      scans: [],
      receipts: [receipt(0, { dismissedAt: 10 }), receipt(1)],
    })
    expect(startedFor()).toHaveLength(tried + 1)
    paused.unmount()

    // Pre-scan replace confirmation with existing guest claims holds the queue until answered.
    resetStore()
    mutations['receiptScan:startScan'].mockReset().mockResolvedValue(null)
    let answerConfirm: (yes: boolean) => void = () => {}
    confirmAction.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          answerConfirm = resolve
        }),
    )
    const typed = [
      { _id: 'i0', name: 'Хляб', unitPriceCents: 200, quantity: 1 },
    ] as unknown as Items
    const claims = [
      { _id: 'a0', itemId: 'i0', participantId: 'p1' },
    ] as unknown as Assignments
    const replacing = renderScan(typed, claims)
    await upload(replacing, 2)
    expect(replacing.result.current.preScanDialogOpen).toBe(true)
    let choice: Promise<void> = Promise.resolve()
    act(() => {
      choice = replacing.result.current.handlePreScanChoice('replace')
    })
    await act(async () => {
      replacing.rerender()
      await Promise.resolve()
    })
    expect(startedFor()).toEqual([])
    expect(replacing.result.current.queuedReads).toBe(1)
    await act(async () => {
      answerConfirm(true)
      await choice
    })
    expect(startedFor()).toEqual(['r1'])
  })

  it('flags duplicate receipts on review and re-checks when reopened after undo', async () => {
    const three: NonNullable<Scan['extractedItems']> = [
      ...TRUSTED_ITEMS,
      { name: 'Хляб', unitPriceCents: 200, quantity: 1, confidence: 'high' },
    ]
    const same = { receiptTotalCents: 1500, extractedItems: three }
    const hook = renderScan()
    await upload(hook, 2)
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

    // Photo 2 duplicates photo 1: warns instead of auto-importing.
    await serve(hook, { latestScan: doneScan(3, 2, same) })
    expect(hook.result.current.reviewSheetOpen).toBe(true)
    expect(hook.result.current.reviewDuplicateNumber).toBe(1)
    act(() => hook.result.current.setReviewSheetOpen(false))

    // Undoing photo 1 clears the duplicate warning when photo 2 is reopened.
    await act(async () => {
      hook.result.current.undoLastImport?.()
      await Promise.resolve()
    })
    billLines = []
    await serve(hook, { receipts: [receipt(1), receipt(2)] })
    act(() => hook.result.current.reopenReview())
    await serve(hook, {})
    expect(hook.result.current.importMode).toBe('add')
    expect(hook.result.current.reviewDuplicateNumber).toBeNull()
  })

  it('opens review for foreign receipts and preserves currency prompt on not-in-euro rescans', async () => {
    const hook = renderScan()
    await upload(hook, 1)
    await serve(hook, { latestScan: doneScan(1, 1, { foreign: true }) })
    expect(hook.result.current.reviewSheetOpen).toBe(true)
    hook.unmount()

    // Rescanning an imported receipt with notInEuro asks for currency and keeps it across reopen.
    resetStore()
    store.receipts = [receipt(1, { importedAt: 2, receiptTotalCents: 1300 })]
    const rescan = renderScan()
    await act(async () => {
      await rescan.result.current.scanReceipt(rid(1), { notInEuro: true })
    })
    await serve(rescan, { latestScan: doneScan(5, 1) })
    expect(rescan.result.current.reviewSheetOpen).toBe(true)
    expect(rescan.result.current.reviewAsksCurrency).toBe(true)
    expect(rescan.result.current.importMode).toBe('replaceReceipt')
    act(() => rescan.result.current.setReviewSheetOpen(false))
    act(() => rescan.result.current.reopenReview())
    expect(rescan.result.current.reviewAsksCurrency).toBe(true)
  })

  it('dismisses an unreviewed scan only after confirmation and advances the queue', async () => {
    const hook = renderScan()
    await upload(hook, 2)
    await serve(hook, {
      latestScan: doneScan(1, 1, { receiptTotalCents: 1800 }),
    })
    act(() => hook.result.current.setReviewSheetOpen(false))
    expect(hook.result.current.unreviewedScan?._id).toBe('s1')
    expect(hook.result.current.queuedReads).toBe(1)

    confirmAction.mockResolvedValueOnce(false)
    await act(async () => {
      await hook.result.current.dismissUnreviewed()
    })
    expect(mutations['receiptScan:dismissScan']).not.toHaveBeenCalled()

    await act(async () => {
      await hook.result.current.dismissUnreviewed()
    })
    expect(mutations['receiptScan:dismissScan']).toHaveBeenCalledWith({
      scanId: 's1',
    })

    await serve(hook, {
      latestScan: null,
      receipts: [receipt(1, { dismissedAt: 3 }), receipt(2)],
    })
    expect(startedFor()).toEqual(['r1', 'r2'])
  })

  it('undoes a single import with failure/kept/gone feedback, and clears undo on edit or replace', async () => {
    // 1. In-flight undoing -> network error keeps undo -> retry succeeds.
    let rejectUndo: (error: Error) => void = () => undefined
    mutations['receiptScan:undoImport'].mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          rejectUndo = reject
        }),
    )
    const hook = renderScan()
    await upload(hook, 1)
    await goesIn(hook)

    act(() => hook.result.current.undoLastImport?.())
    expect(hook.result.current.status.state).toBe('undoing')
    expect(hook.result.current.status.showUndo).toBe(false)
    await act(async () => {
      rejectUndo(new Error('net'))
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(toast.error).toHaveBeenCalled()
    expect(hook.result.current.status.showUndo).toBe(true)

    await act(async () => {
      hook.result.current.undoLastImport?.()
      await Promise.resolve()
    })
    await serve(hook, { receipts: [receipt(1)] })
    expect(hook.result.current.status.state).toBe('undone')
    expect(hook.result.current.status.actions).toEqual([
      { kind: 'readAgain', receiptId: 'r1' },
    ])
    hook.unmount()

    // Taken off in another tab: nothing left to offer here.
    resetStore()
    billLines = []
    const otherTab = renderScan()
    await upload(otherTab, 1)
    await goesIn(otherTab)
    expect(otherTab.result.current.status.showUndo).toBe(true)
    billLines = []
    await serve(otherTab, { receipts: [receipt(1)] })
    expect(otherTab.result.current.status.showUndo).toBe(false)
    otherTab.unmount()

    // There it kept a taken line: that is settled here too.
    resetStore()
    billLines = []
    const keptThere = renderScan()
    await upload(keptThere, 1)
    await goesIn(keptThere)
    expect(keptThere.result.current.status.showUndo).toBe(true)
    billLines = billLines.slice(1)
    await serve(keptThere, {
      receipts: [receipt(1, { importedAt: 2, receiptTotalCents: 1300 })],
    })
    expect(keptThere.result.current.status.showUndo).toBe(false)
    keptThere.unmount()

    // 2. Partial-kept and nothing-left feedback.
    for (const [result, expectedMessage] of [
      [
        { removed: 0, kept: 2 },
        '2 реда останаха: вече са взети или променени.',
      ],
      [{ removed: 1, kept: 1 }, '1 ред остана: вече е взет или променен.'],
      [{ removed: 0, kept: 0 }, 'Редовете вече не са в сметката.'],
    ] as const) {
      resetStore()
      mutations['receiptScan:undoImport'].mockResolvedValueOnce(result)
      const h = renderScan()
      await upload(h, 1)
      await goesIn(h)
      await act(async () => {
        h.result.current.undoLastImport?.()
        await Promise.resolve()
      })
      expect(h.result.current.status.message).toBe(expectedMessage)
      h.unmount()
    }

    // 3. Editing a line on that receipt drops undo, editing another receipt keeps it, and replace offers no undo.
    resetStore()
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
    const editHook = renderScan()
    await upload(editHook, 1)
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
    await serve(editHook, {
      receipts: [
        receipt(1, {
          importedAt: 1,
          receiptTotalCents: 1300,
          linesByItself: importedLines.map(({ _id: itemId, ...line }) => ({
            itemId,
            ...line,
          })) as unknown as ImportedLine[],
        }),
      ],
    })
    expect(editHook.result.current.undoLastImport).not.toBeNull()

    billLines = [
      { ...importedLines[0], note: 'без лук' },
      importedLines[1],
    ] as unknown as Items
    editHook.rerender()
    expect(editHook.result.current.undoLastImport).toBeNull()

    // Replace import mode offers no undo.
    await act(async () => {
      await editHook.result.current.scanReceipt(rid(1))
    })
    await serve(editHook, { latestScan: doneScan(9, 1, { createdAt: 9 }) })
    expect(editHook.result.current.importMode).toBe('replaceReceipt')
    act(() =>
      editHook.result.current.handleReviewImported([
        { itemId: 'i1', name: 'Шопска', unitPriceCents: 700, quantity: 1 },
      ] as never),
    )
    expect(editHook.result.current.status.showUndo).toBe(false)
    expect(editHook.result.current.undoLastImport).toBeNull()
  })

  it('batches consecutive imports under one undo, retries partial failure, and drops stale in-flight undo after new import', async () => {
    const hook = renderScan()
    await readInARow(hook, 3)
    expect(hook.result.current.status.message).toBe(
      '6 реда от 3 бележки добавени.',
    )

    // Partial failure on r2: r1 undone, r2 & r3 stay offered for retry.
    mutations['receiptScan:undoImport']
      .mockResolvedValueOnce({ removed: 2, kept: 0 })
      .mockRejectedValueOnce(new Error('net'))
    await act(async () => {
      hook.result.current.undoLastImport?.()
      for (let i = 0; i < 4; i++) await Promise.resolve()
    })
    expect(undoneReceipts()).toEqual(['r1', 'r2'])
    expect(toast.error).toHaveBeenCalled()
    await serve(hook, {
      receipts: [receipt(1), ...(store.receipts ?? []).slice(1)],
    })
    expect(hook.result.current.status.state).toBe('undone')
    expect(hook.result.current.status.showUndo).toBe(true)

    mutations['receiptScan:undoImport'].mockClear()
    await act(async () => {
      hook.result.current.undoLastImport?.()
      for (let i = 0; i < 4; i++) await Promise.resolve()
    })
    expect(undoneReceipts()).toEqual(['r2', 'r3'])
    hook.unmount()

    // Race safety: a new review import during an in-flight undo is not overwritten when undo settles.
    resetStore()
    let finishUndo: (res: { removed: number; kept: number }) => void = () => {}
    mutations['receiptScan:undoImport'].mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishUndo = resolve
        }),
    )
    const race = renderScan()
    await readInARow(race, 1)
    act(() => race.result.current.undoLastImport?.())
    act(() =>
      race.result.current.handleReviewImported([
        { itemId: 'i9', name: 'Вода', unitPriceCents: 200, quantity: 1 },
      ] as never),
    )
    await act(async () => {
      finishUndo({ removed: 2, kept: 0 })
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(race.result.current.status.message).toBe('1 ред добавен.')
    mutations['receiptScan:undoImport']
      .mockClear()
      .mockResolvedValue({ removed: 1, kept: 0 })
    await act(async () => {
      race.result.current.undoLastImport?.()
      await Promise.resolve()
    })
    expect(mutations['receiptScan:undoImport']).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        lines: [expect.objectContaining({ itemId: 'i9' })],
      }),
    )
  })

  it('retakes safely: adds before removing normally, removes after upload on a full bill, and cancels cleanly', async () => {
    // 1. Normal bill: adds r2 before removing r1.
    store.receipts = [receipt(1)]
    const normal = renderScan()
    const cam1 = cameraInput(normal)
    act(() => normal.result.current.retakePhoto(rid(1)))
    await upload(normal, 1, 2, cam1)
    expect(mutations['billReceipts:removeReceipt']).toHaveBeenCalledWith({
      receiptId: 'r1',
    })
    expect(
      mutations['billReceipts:addReceipt'].mock.invocationCallOrder[0],
    ).toBeLessThan(
      mutations['billReceipts:removeReceipt'].mock.invocationCallOrder[0],
    )
    normal.unmount()

    // 2. Failed add keeps old photo; failed remove still scans new photo.
    resetStore()
    mutations['billReceipts:removeReceipt'].mockClear()
    store.receipts = [receipt(1)]
    const failedAdd = renderScan()
    const cam2 = cameraInput(failedAdd)
    act(() => failedAdd.result.current.retakePhoto(rid(1)))
    mutations['billReceipts:addReceipt'].mockRejectedValueOnce(new Error('net'))
    Object.defineProperty(cam2, 'files', {
      value: [new File(['x'], 'a.jpg', { type: 'image/jpeg' })],
      configurable: true,
    })
    await act(async () => {
      await failedAdd.result.current.handleReceiptChange({
        target: cam2,
      } as unknown as React.ChangeEvent<HTMLInputElement>)
    })
    expect(mutations['billReceipts:removeReceipt']).not.toHaveBeenCalled()
    failedAdd.unmount()

    // 3. Full bill (10 receipts): uploads blob -> removes old -> adds new.
    resetStore()
    uploadReceiptPhoto.mockClear()
    mutations['billReceipts:removeReceipt'].mockClear()
    mutations['billReceipts:addReceipt'].mockClear()
    store.receipts = Array.from({ length: 10 }, (_, i) => receipt(i + 1))
    const full = renderScan()
    const cam3 = cameraInput(full)
    act(() => full.result.current.retakePhoto(rid(1)))
    await upload(full, 1, 11, cam3)
    const uploaded = uploadReceiptPhoto.mock.invocationCallOrder[0]
    const removed =
      mutations['billReceipts:removeReceipt'].mock.invocationCallOrder[0]
    const added =
      mutations['billReceipts:addReceipt'].mock.invocationCallOrder[0]
    expect(uploaded).toBeLessThan(removed)
    expect(removed).toBeLessThan(added)
    full.unmount()

    // 4. Camera cancel or gallery pick keeps old photo untouched.
    resetStore()
    mutations['billReceipts:removeReceipt'].mockClear()
    store.receipts = [receipt(1)]
    const cancelled = renderScan()
    const cam4 = cameraInput(cancelled)
    act(() => cancelled.result.current.retakePhoto(rid(1)))
    cam4.dispatchEvent(new Event('cancel'))
    await upload(cancelled, 1, 2, cam4)
    expect(mutations['billReceipts:removeReceipt']).not.toHaveBeenCalled()
  })

  it('surfaces lost-retake state when a full-bill retake removes the old photo and adding the new one fails', async () => {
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

  it('distinguishes photo failures (noLines / too small) from transient startScan/quota failures', async () => {
    // 1. Photo failure stops queue and marks failedRead as kind: 'photo'.
    const photoFail = renderScan()
    await upload(photoFail, 2)
    await serve(photoFail, {
      latestScan: {
        ...doneScan(1, 1),
        status: 'failed',
        extractedItems: undefined,
        errorMessage: RECEIPT_IMAGE_MESSAGES.noLines,
      },
    })
    expect(startedFor()).toEqual(['r1'])
    expect(photoFail.result.current.failedRead).toEqual({
      receiptId: 'r1',
      message: RECEIPT_IMAGE_MESSAGES.noLines,
      kind: 'photo',
    })
    expect(photoFail.result.current.queuedReads).toBe(0)
    photoFail.unmount()

    // 2. Too-small photo skips OCR completely and sets photo failure.
    resetStore()
    mutations['receiptScan:startScan'].mockClear()
    const prepare = await import('#/lib/prepare-receipt-image.ts')
    vi.spyOn(prepare, 'prepareReceiptImage').mockResolvedValueOnce({
      blob: new Blob([new Uint8Array(10)]),
      contentType: 'image/jpeg',
    })
    const tooSmall = renderScan()
    await upload(tooSmall, 1)
    expect(startedFor()).toEqual([])
    expect(tooSmall.result.current.failedRead).toMatchObject({
      receiptId: 'r1',
      kind: 'photo',
    })
    tooSmall.unmount()

    // 3. Transient/quota startScan error toasts and stops the batch cleanly.
    resetStore()
    mutations['receiptScan:startScan']
      .mockClear()
      .mockRejectedValueOnce(new Error('quota'))
    const quota = renderScan()
    await upload(quota, 2)
    await act(async () => {
      await Promise.resolve()
    })
    quota.rerender()
    expect(startedFor()).toEqual(['r1'])
    expect(toast.error).toHaveBeenCalled()
    expect(quota.result.current.queuedReads).toBe(0)
    expect(quota.result.current.isScanning).toBe(false)
    expect(quota.result.current.isReading).toBe(false)
  })

  it('preserves earlier unreviewed scan and undo availability alongside later or older failures', async () => {
    // Earlier unreviewed read stays surfaced under a later failed read.
    store.receipts = [receipt(1), receipt(2)]
    store.scans = [doneScan(1, 1)]
    const underFail = renderScan()
    await serve(underFail, {
      latestScan: {
        ...doneScan(2, 2),
        status: 'failed',
        extractedItems: undefined,
        errorMessage: RECEIPT_IMAGE_MESSAGES.noLines,
      },
    })
    expect(underFail.result.current.status.state).toBe('unreviewed')
    expect(underFail.result.current.waitingReceiptId).toBe('r1')
    expect(underFail.result.current.failedReceiptId).toBe('r2')
    underFail.unmount()

    // Imported photo 1 keeps undo while photo 2 waits for review; older failures do not stall reading.
    resetStore()
    const batch = renderScan()
    await upload(batch, 3)
    await goesIn(batch, 1, [
      receipt(1, { importedAt: 2, receiptTotalCents: 1300 }),
      receipt(2),
      receipt(3),
    ])
    await serve(batch, {
      latestScan: {
        ...doneScan(9, 1),
        status: 'failed',
        createdAt: 0,
        extractedItems: undefined,
      },
    })
    expect(batch.result.current.isScanning).toBe(true)
    expect(batch.result.current.queuedReads).toBe(1)

    await serve(batch, {
      latestScan: doneScan(3, 2, { receiptTotalCents: 1800 }),
    })
    act(() => batch.result.current.setReviewSheetOpen(false))
    expect(batch.result.current.status.state).toBe('unreviewed')
    expect(batch.result.current.status.showUndo).toBe(true)
    expect(batch.result.current.undoLastImport).not.toBeNull()
  })
})
