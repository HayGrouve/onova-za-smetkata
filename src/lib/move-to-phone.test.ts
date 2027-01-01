// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createQuickBill } from '../../shared/quick-bill.ts'
import { copyDraftToPhone, finishMove } from './move-to-phone.ts'
import {
  QUICK_BILL_STORAGE_KEY,
  editQuickBill,
  readQuickBill,
  writeQuickBill,
} from './quick-bill-storage.ts'

const draft = (): Parameters<typeof copyDraftToPhone>[1] => ({
  bill: { restaurantName: 'Механа', date: Date.now(), tipCents: 200 },
  participants: [],
  items: [
    { _id: 'i1', name: 'Бира', unitPriceCents: 500, quantity: 4, sortOrder: 0 },
  ],
  receipts: [],
})
const running = () => ({
  bill: { ...createQuickBill({ now: Date.now() }), restaurantName: 'Стара' },
  scan: { phase: 'read' as const },
})
const nameOnPhone = () => readQuickBill()?.bill.restaurantName

afterEach(() => {
  vi.restoreAllMocks()
  writeQuickBill(null)
})

describe('„Без линк“ on the phone', () => {
  it('asks for the draft to go once, and forgets it when it is gone', async () => {
    expect(copyDraftToPhone('b1', draft())).toBe(true)
    const finish = vi.fn(() => Promise.resolve({ ok: true as const }))
    await Promise.all([finishMove(finish), finishMove(finish)])
    await finishMove(finish)
    expect(finish).toHaveBeenCalledTimes(1)
    expect(nameOnPhone()).toBe('Механа')
  })

  it('keeps asking after an error, also once the page was reloaded', async () => {
    copyDraftToPhone('b1', draft())
    await expect(
      finishMove(() => Promise.reject(new Error('offline'))),
    ).rejects.toThrow('offline')
    const stored = localStorage.getItem(QUICK_BILL_STORAGE_KEY)
    expect(stored).toContain('"movedFrom"')
    const finish = vi.fn(() => Promise.resolve({ ok: true as const }))
    await finishMove(finish)
    expect(finish).toHaveBeenCalledTimes(1)
  })

  it('puts back what it replaced when the draft must stay', async () => {
    writeQuickBill(running())
    copyDraftToPhone('b1', draft())
    const refused = await finishMove(() =>
      Promise.resolve({ ok: false, reason: 'joined' }),
    )
    expect(refused).toEqual({ billId: 'b1', reason: 'joined', kept: false })
    expect(nameOnPhone()).toBe('Стара')
  })

  it('puts it back just the same after a reload between the two halves', async () => {
    writeQuickBill(running())
    copyDraftToPhone('b1', draft())
    await expect(
      finishMove(() => Promise.reject(new Error('offline'))),
    ).rejects.toThrow('offline')

    // A new page load: nothing but the phone's storage is left.
    vi.resetModules()
    const reloaded = await import('./move-to-phone.ts')
    const refused = await reloaded.finishMove(() =>
      Promise.resolve({ ok: false, reason: 'joined' }),
    )
    expect(refused).toEqual({ billId: 'b1', reason: 'joined', kept: false })
    const storage = await import('./quick-bill-storage.ts')
    expect(storage.readQuickBill()?.bill.restaurantName).toBe('Стара')
    expect(localStorage.getItem(QUICK_BILL_STORAGE_KEY)).not.toContain(
      'movedFrom',
    )
  })

  it('never throws away a copy people already marked on', async () => {
    copyDraftToPhone('b1', draft())
    editQuickBill((bill) => ({ ...bill, restaurantName: 'Сменена' }))
    const refused = await finishMove(() =>
      Promise.resolve({ ok: false, reason: 'changed' }),
    )
    expect(refused?.kept).toBe(true)
    expect(nameOnPhone()).toBe('Сменена')
    expect(readQuickBill()?.movedFrom).toBeUndefined()
  })

  it('changes nothing when the phone cannot keep it', () => {
    writeQuickBill(running())
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('full')
    })
    expect(copyDraftToPhone('b1', draft())).toBe(false)
    expect(nameOnPhone()).toBe('Стара')
  })
})
