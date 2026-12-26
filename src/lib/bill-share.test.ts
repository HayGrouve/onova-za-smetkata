import { afterEach, describe, expect, it, vi } from 'vitest'
import { formatEur } from './format-currency'
import { formatBillShareText, shareOrCopyText } from './bill-share'
import { copyToClipboard } from './copy-to-clipboard'
import { EXTRA_SHARE_RULE_TEXT } from '../../shared/bill-extras'

vi.mock('./copy-to-clipboard', () => ({ copyToClipboard: vi.fn() }))

describe('formatBillShareText', () => {
  const breakdown = {
    participants: [
      { id: 'p1', sortOrder: 0 },
      { id: 'p2', sortOrder: 1 },
    ],
    items: [
      {
        id: 'i1',
        name: 'Салата',
        unitPriceCents: 1200,
        quantity: 1,
      },
      {
        id: 'i2',
        name: 'Пици',
        unitPriceCents: 2400,
        quantity: 1,
      },
    ],
    assignments: [
      { itemId: 'i1', participantId: 'p1', unitIndex: 0 },
      { itemId: 'i1', participantId: 'p2', unitIndex: 0 },
      { itemId: 'i2', participantId: 'p1', unitIndex: 0 },
    ],
    tipCents: 600,
  }

  it('includes items, assignees, per-person lines, and payment status', () => {
    const text = formatBillShareText({
      restaurantName: 'Механа',
      date: new Date('2026-07-07T12:00:00'),
      note: 'Вечеря с приятели',
      billTotalCents: 5400,
      breakdown,
      participants: [
        {
          id: 'p1',
          label: 'Иван',
          sortOrder: 0,
          totals: {
            owedCents: 3900,
            paidCents: 0,
            balanceCents: 3900,
            status: 'unpaid',
          },
        },
        {
          id: 'p2',
          label: 'Мария',
          sortOrder: 1,
          totals: {
            owedCents: 1500,
            paidCents: 1500,
            balanceCents: 0,
            status: 'paid',
          },
        },
      ],
    })

    expect(text).toContain('Сметка: Механа')
    expect(text).toContain('Бележка: Вечеря с приятели')
    expect(text).toContain('Редове')
    expect(text).toContain('Салата')
    expect(text).toContain(`Иван (${formatEur(600)})`)
    expect(text).toContain(`Мария (${formatEur(600)})`)
    expect(text).toContain(
      `Бакшиш: ${formatEur(600)} (${EXTRA_SHARE_RULE_TEXT})`,
    )
    expect(text).toContain('▸ Иван')
    expect(text).toContain('▸ Мария')
    expect(text).toContain(`Салата · споделено с Мария: ${formatEur(600)}`)
    expect(text).toContain('неплатено')
    expect(text).toContain('платено')
    expect(text).toContain(`Общо: ${formatEur(5400)}`)
  })

  it('shows unit-based item ownership in the items section', () => {
    const text = formatBillShareText({
      restaurantName: 'Бар',
      date: new Date('2026-07-07T12:00:00'),
      billTotalCents: 1600,
      breakdown: {
        participants: [
          { id: 'p1', sortOrder: 0 },
          { id: 'p2', sortOrder: 1 },
        ],
        items: [
          {
            id: 'i1',
            name: 'Бира',
            unitPriceCents: 400,
            quantity: 4,
          },
        ],
        assignments: [
          { itemId: 'i1', participantId: 'p1', unitIndex: 0 },
          { itemId: 'i1', participantId: 'p1', unitIndex: 1 },
          { itemId: 'i1', participantId: 'p1', unitIndex: 2 },
          { itemId: 'i1', participantId: 'p2', unitIndex: 3 },
        ],
      },
      participants: [
        {
          id: 'p1',
          label: 'Иван',
          sortOrder: 0,
          totals: {
            owedCents: 1200,
            paidCents: 0,
            balanceCents: 1200,
            status: 'unpaid',
          },
        },
        {
          id: 'p2',
          label: 'Мария',
          sortOrder: 1,
          totals: {
            owedCents: 400,
            paidCents: 0,
            balanceCents: 400,
            status: 'unpaid',
          },
        },
      ],
    })

    expect(text).toContain('Бира ×4')
    expect(text).toContain(`Иван 3 бр. (${formatEur(1200)})`)
    expect(text).toContain(`Мария 1 бр. (${formatEur(400)})`)
    expect(text).toContain(`Бира · 3 от 4: ${formatEur(1200)}`)
  })
})

describe('shareOrCopyText', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.clearAllMocks()
  })

  const failingShare = (error: Error) =>
    vi.stubGlobal('navigator', { share: () => Promise.reject(error) })

  it('copies when the phone cannot share', async () => {
    vi.stubGlobal('navigator', {})
    vi.mocked(copyToClipboard).mockResolvedValue(true)
    await expect(shareOrCopyText('суми', 'Сметка')).resolves.toBe('copied')
    expect(copyToClipboard).toHaveBeenCalledWith('суми')
  })

  it('copies when sharing fails, and throws when that fails too', async () => {
    failingShare(new DOMException('no', 'NotAllowedError'))
    vi.mocked(copyToClipboard).mockResolvedValueOnce(true)
    await expect(shareOrCopyText('суми', 'Сметка')).resolves.toBe('copied')
    vi.mocked(copyToClipboard).mockResolvedValueOnce(false)
    await expect(shareOrCopyText('суми', 'Сметка')).rejects.toThrow(
      'Copy failed',
    )
  })

  it('passes a closed share sheet on, and copies nothing', async () => {
    failingShare(new DOMException('closed', 'AbortError'))
    await expect(shareOrCopyText('суми', 'Сметка')).rejects.toMatchObject({
      name: 'AbortError',
    })
    expect(copyToClipboard).not.toHaveBeenCalled()
  })
})
