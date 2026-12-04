// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { getFunctionName } from 'convex/server'
import type { FunctionReference } from 'convex/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useReceiptScan } from './use-receipt-scan.ts'
import { RECEIPT_IMAGE_MESSAGES } from '../../shared/receipt-image.ts'
import type { Id } from '../../convex/_generated/dataModel'

const billId = 'bill1' as Id<'bills'>

type Receipt = {
  _id: Id<'billReceipts'>
  url: string
  importedAt?: number
  receiptTotalCents?: number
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
} = { receipts: [], latestScan: null }

const mutations = {
  'files:generateUploadUrl': vi.fn(),
  'billReceipts:addReceipt': vi.fn(),
  'billReceipts:removeReceipt': vi.fn(),
  'receiptScan:startScan': vi.fn(),
  'receiptScan:importScannedItems': vi.fn(),
  'receiptScan:undoImport': vi.fn(),
}

vi.mock('convex/react', () => ({
  useQuery: (fn: FunctionReference<'query'>) =>
    getFunctionName(fn) === 'billReceipts:listReceipts'
      ? store.receipts
      : store.latestScan,
  useMutation: (fn: FunctionReference<'mutation'>) =>
    mutations[getFunctionName(fn) as keyof typeof mutations],
}))

vi.mock('#/components/confirm-action-provider.tsx', () => ({
  useConfirmAction: () => ({ confirm: () => Promise.resolve(true) }),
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

vi.mock('#/lib/upload-receipt-photo.ts', () => ({
  uploadReceiptPhoto: () => Promise.resolve('storage1'),
}))

const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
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

function renderScan(items: Parameters<typeof useReceiptScan>[0]['items'] = []) {
  return renderHook(() => useReceiptScan({ billId, items, assignments: [] }))
}

type Hook = ReturnType<typeof renderScan>

/** Pick `count` photos; the list then shows them as the server would. */
async function upload(hook: Hook, count: number, firstN = 1) {
  let next = firstN
  mutations['billReceipts:addReceipt'].mockImplementation(() =>
    Promise.resolve(rid(next++)),
  )
  const files = Array.from(
    { length: count },
    (_, i) => new File(['x'], `${i}.jpg`, { type: 'image/jpeg' }),
  )
  const input = { files, value: 'x' } as unknown as HTMLInputElement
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

const startedFor = () =>
  mutations['receiptScan:startScan'].mock.calls.map(
    (call) => (call[0] as { receiptId: string }).receiptId,
  )

beforeEach(() => {
  store.receipts = []
  store.latestScan = null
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
  toast.success.mockReset()
  toast.error.mockReset()
  toast.warning.mockReset()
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

  it('puts a read it trusts straight on the bill, with „Отмени“', async () => {
    const hook = renderScan()
    await upload(hook, 1)
    await serve(hook, { latestScan: doneScan(1, 1) })

    expect(mutations['receiptScan:importScannedItems']).toHaveBeenCalledWith(
      expect.objectContaining({ scanId: 's1', mode: 'add' }),
    )
    expect(hook.result.current.reviewSheetOpen).toBe(false)
    const [message, options] = toast.success.mock.calls[0] as [
      string,
      { action: { label: string; onClick: () => void } },
    ]
    expect(message).toBe('2 реда добавени')
    expect(options.action.label).toBe('Отмени')

    await act(async () => {
      options.action.onClick()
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
    expect(hook.result.current.undoneReceiptIds.has(rid(1))).toBe(true)
  })

  it('says which lines „Отмени“ left because guests took them', async () => {
    mutations['receiptScan:undoImport'].mockResolvedValue({
      removed: 0,
      kept: 2,
    })
    const hook = renderScan()
    await upload(hook, 1)
    await serve(hook, { latestScan: doneScan(1, 1) })
    const [, options] = toast.success.mock.calls[0] as [
      string,
      { action: { onClick: () => void } },
    ]
    await act(async () => {
      options.action.onClick()
      await Promise.resolve()
    })
    expect(toast.warning).toHaveBeenCalledWith(
      '2 реда останаха: вече са взети или променени.',
    )
    expect(hook.result.current.undoneReceiptIds.size).toBe(0)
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

  it('checks a read that repeats a receipt already on the bill', async () => {
    const items = TRUSTED_ITEMS.map((item, i) => ({
      _id: `i${i}`,
      receiptId: rid(1),
      ...item,
    })) as unknown as Parameters<typeof useReceiptScan>[0]['items']
    store.receipts = [receipt(1, { importedAt: 1, receiptTotalCents: 1300 })]
    const hook = renderScan(items)
    await upload(hook, 1, 2)
    await serve(hook, { latestScan: doneScan(2, 2) })
    expect(mutations['receiptScan:importScannedItems']).not.toHaveBeenCalled()
    expect(hook.result.current.reviewSheetOpen).toBe(true)
    expect(hook.result.current.reviewIsDuplicate).toBe(true)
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

  it('holds the next photo while a closed check waits, until asked', async () => {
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

    act(() => hook.result.current.readNextQueued())
    expect(startedFor()).toEqual(['r1', 'r2'])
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
})
