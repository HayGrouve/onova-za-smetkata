import { describe, expect, it } from 'vitest'
import {
  decideFailedScan,
  decideFinishedScan,
  failedReadOf,
  lineChangedSinceImport,
  nextQueueStep,
  queueStepReads,
  readStatus,
  undoStillFits,
} from './receipt-scan-status'
import type {
  QueueStep,
  ReadStatusInput,
  ReadStatusState,
  ScanImportMode,
} from './receipt-scan-status'
import { RECEIPT_IMAGE_MESSAGES } from './receipt-image'
import type { ScannedLine } from './receipt-scan-trust'

const plain = (text: string | null) => (text ?? '').replace(/\s/g, ' ')

// ---------------------------------------------------------------------------

describe('lineChangedSinceImport', () => {
  const went = { name: 'Бира', unitPriceCents: 300, quantity: 2 }
  it.each([
    ['as it went in', { ...went }, false],
    ['renamed', { ...went, name: 'Бира 0,5' }, true],
    ['repriced', { ...went, unitPriceCents: 350 }, true],
    ['more of it', { ...went, quantity: 3 }, true],
    ['with a note', { ...went, note: 'без лед' }, true],
    ['with an empty note', { ...went, note: '' }, false],
  ])('%s → %s', (_, line, changed) => {
    expect(lineChangedSinceImport(line, went)).toBe(changed)
  })
})

describe('undoStillFits', () => {
  const imported = [
    { itemId: 'i1', name: 'Шопска', unitPriceCents: 700, quantity: 1 },
    { itemId: 'i2', name: 'Бира', unitPriceCents: 300, quantity: 2 },
  ]
  const asIn = imported.map(({ itemId, ...line }) => ({
    _id: itemId,
    receiptId: 'r1',
    ...line,
  }))
  it.each([
    ['the lines as they went in', asIn, true],
    ['one of them edited', [{ ...asIn[0], quantity: 2 }, asIn[1]], false],
    [
      'a line added by hand to that receipt',
      [
        ...asIn,
        {
          _id: 'i3',
          receiptId: 'r1',
          name: 'Х',
          unitPriceCents: 1,
          quantity: 1,
        },
      ],
      false,
    ],
    [
      'a line on another receipt',
      [
        ...asIn,
        {
          _id: 'i9',
          receiptId: 'r2',
          name: 'Х',
          unitPriceCents: 1,
          quantity: 1,
        },
      ],
      true,
    ],
    ['one of them deleted', [asIn[0]], true],
  ])('%s → %s', (_, lines, fits) => {
    expect(undoStillFits({ imported, receiptId: 'r1', lines })).toBe(fits)
  })
})

// ---------------------------------------------------------------------------

const sure = (name: string, cents: number): ScannedLine => ({
  name,
  unitPriceCents: cents,
  quantity: 1,
  confidence: 'high',
})
const THREE = [sure('А', 500), sure('Б', 300), sure('В', 200)]

describe('decideFinishedScan', () => {
  const unread = { _id: 'r2' }
  const held = { _id: 'r1', importedAt: 1, receiptTotalCents: 1000 }
  const heldLines = [500, 300, 200].map((cents) => ({
    receiptId: 'r1',
    unitPriceCents: cents,
    quantity: 1,
  }))

  type Row = [
    string,
    { mine: boolean; mode: ScanImportMode; trusted: boolean; dup: boolean },
    string,
  ]
  const rows: Row[] = []
  for (const mine of [true, false])
    for (const mode of ['add', 'replace', 'replaceReceipt'] as const)
      for (const trusted of [true, false])
        for (const dup of [true, false]) {
          const goesIn = mine && mode === 'add' && trusted && !dup
          rows.push([
            `${mine ? 'mine' : 'another phone'}, ${mode}, ${trusted ? 'trusted' : 'unsure'}, ${dup ? 'like receipt 1' : 'new'}`,
            { mine, mode, trusted, dup },
            goesIn ? 'import' : 'review',
          ])
        }

  it.each(rows)('%s → %s', (_, { mine, mode, trusted, dup }, action) => {
    const decision = decideFinishedScan({
      scan: {
        receiptId: 'r2',
        createdAt: 5,
        items: trusted
          ? THREE
          : [...THREE.slice(0, 2), { ...THREE[2], confidence: 'low' }],
        receiptTotalCents: 1000,
      },
      request: mine ? { receiptId: 'r2', mode } : null,
      receipts: dup ? [held, unread] : [unread],
      lines: dup ? heldLines : [],
    })
    expect(decision.action).toBe(action)
    if (decision.action === 'review') {
      // A read nobody here asked for adds to an unread receipt.
      expect(decision.mode).toBe(mine ? mode : 'add')
      const lookedLike = dup && (mine ? mode === 'add' : true)
      expect(decision.duplicateOf).toBe(lookedLike ? 'r1' : null)
    }
  })

  it('never puts in by itself a read started on another phone', () => {
    expect(
      decideFinishedScan({
        scan: {
          receiptId: 'r2',
          createdAt: 5,
          items: THREE,
          receiptTotalCents: 1000,
        },
        request: { receiptId: 'r9', mode: 'add' },
        receipts: [unread],
        lines: [],
      }),
    ).toEqual({ action: 'review', mode: 'add', duplicateOf: null })
  })

  it('ignores an unasked read older than its receipt’s last import', () => {
    expect(
      decideFinishedScan({
        scan: {
          receiptId: 'r1',
          createdAt: 0,
          items: THREE,
          receiptTotalCents: 1000,
        },
        request: null,
        receipts: [held],
        lines: heldLines,
      }),
    ).toEqual({ action: 'ignore' })
  })
})

describe('decideFailedScan', () => {
  it.each([
    ['mine, unread photo', 'r1', {}, { mine: true, toast: false }],
    [
      'mine, photo read before',
      'r1',
      { importedAt: 1 },
      { mine: true, toast: true },
    ],
    [
      'an older failure of another photo',
      'r2',
      {},
      { mine: false, toast: false },
    ],
  ])('%s', (_, receiptId, extra, expected) => {
    expect(
      decideFailedScan({
        scanReceiptId: receiptId,
        request: { receiptId: 'r1', mode: 'add' },
        receipts: [
          { _id: 'r1', ...extra },
          { _id: 'r2', importedAt: 1 },
        ],
      }),
    ).toEqual(expected)
  })

  it('is not mine with no request at all', () => {
    expect(
      decideFailedScan({
        scanReceiptId: 'r1',
        request: null,
        receipts: [{ _id: 'r1' }],
      }),
    ).toEqual({ mine: false, toast: false })
  })
})

describe('failedReadOf', () => {
  const receipts = [{ _id: 'r1' }, { _id: 'r2', importedAt: 1 }]
  const failed = (receiptId: string, errorMessage?: string) => ({
    status: 'failed',
    receiptId,
    errorMessage,
  })

  it('shows a failed read of an unread photo, by kind', () => {
    expect(
      failedReadOf({
        scanning: false,
        latestScan: failed('r1', RECEIPT_IMAGE_MESSAGES.noLines),
        receipts,
        unreadable: new Map(),
      }),
    ).toEqual({
      receiptId: 'r1',
      message: RECEIPT_IMAGE_MESSAGES.noLines,
      kind: 'photo',
    })
  })

  it('shows nothing while reading, or for a photo read since', () => {
    const input = { receipts, unreadable: new Map<string, string>() }
    expect(
      failedReadOf({ ...input, scanning: true, latestScan: failed('r1') }),
    ).toBeNull()
    expect(
      failedReadOf({ ...input, scanning: false, latestScan: failed('r2') }),
    ).toBeNull()
  })

  it('shows a photo too small to send', () => {
    expect(
      failedReadOf({
        scanning: false,
        latestScan: null,
        receipts,
        unreadable: new Map([['r1', RECEIPT_IMAGE_MESSAGES.tooSmall]]),
      }),
    ).toMatchObject({ receiptId: 'r1', kind: 'photo' })
  })
})

// ---------------------------------------------------------------------------

describe('nextQueueStep', () => {
  const receipts = [{ _id: 'r1' }, { _id: 'r2', importedAt: 1 }]
  type Row = [
    string,
    string | undefined,
    { busy?: boolean; held?: boolean; listed?: boolean },
    QueueStep,
    boolean,
  ]
  const rows: Row[] = [
    ['nothing waits', undefined, {}, 'idle', false],
    ['next photo listed and unread', 'r1', {}, 'read', true],
    ['…while something is read', 'r1', { busy: true }, 'busy', true],
    ['…while a review holds it', 'r1', { held: true }, 'hold', false],
    ['next photo not listed yet', 'r9', {}, 'wait', true],
    ['…and held', 'r9', { held: true }, 'hold', false],
    ['next photo taken off the bill', 'r9', { listed: true }, 'skip', false],
    ['…even while held', 'r9', { listed: true, held: true }, 'skip', false],
    ['next photo read meanwhile', 'r2', {}, 'drop', false],
  ]
  it.each(rows)(
    '%s → %s',
    (_, head, { busy = false, held = false, listed = false }, step, reads) => {
      const result = nextQueueStep({
        head,
        receipts,
        wasListed: () => listed,
        busy,
        held,
      })
      expect(result).toBe(step)
      expect(queueStepReads(result)).toBe(reads)
    },
  )
})

// ---------------------------------------------------------------------------

describe('readStatus', () => {
  type Variant = { short: boolean; noLines: boolean }
  /**
   * The receipt on the bill for each variant: short means its tile shows the
   * warning badge (its lines miss its printed total).
   */
  function bill({
    short,
    noLines,
  }: Variant): Pick<ReadStatusInput, 'receipts' | 'lines'> {
    const line = (cents: number) => ({
      receiptId: 'r1',
      unitPriceCents: cents,
      quantity: 1,
    })
    if (noLines) {
      return {
        receipts: [
          short
            ? { _id: 'r1', importedAt: 1, receiptTotalCents: 1000 }
            : { _id: 'r1', importedAt: 1 },
        ],
        lines: [],
      }
    }
    return {
      receipts: [{ _id: 'r1', importedAt: 1, receiptTotalCents: 1000 }],
      lines: short ? [line(700)] : [line(1000)],
    }
  }

  const STATES = [
    'reading',
    'unreviewed',
    'failed',
    'undone',
    'unread',
    'settled',
  ] as const
  function input(
    state: (typeof STATES)[number],
    variant: Variant,
    canUndo: boolean,
  ): ReadStatusInput {
    const { receipts, lines } = bill(variant)
    const withUnread =
      state === 'unread' || state === 'undone' || state === 'failed'
    return {
      receipts: withUnread ? [...receipts, { _id: 'r2' }] : receipts,
      lines,
      uploading: false,
      reading: state === 'reading',
      readingReceiptId: state === 'reading' ? 'r1' : null,
      unreviewed: state === 'unreviewed',
      queuedReads: 0,
      failedRead:
        state === 'failed'
          ? {
              receiptId: 'r2',
              message: RECEIPT_IMAGE_MESSAGES.noLines,
              kind: 'photo',
            }
          : null,
      undoNote:
        state === 'undone' ? { receiptId: 'r2', removed: 2, kept: 0 } : null,
      canUndo,
    }
  }
  function expectedState(
    state: (typeof STATES)[number],
    { noLines }: Variant,
  ): ReadStatusState {
    if (state !== 'settled') return state
    // Settled fixtures read nothing new: lines ask for a check, none ask to start.
    return noLines ? 'none' : 'check'
  }

  const rows: Array<[string, (typeof STATES)[number], Variant, boolean]> = []
  for (const state of STATES)
    for (const canUndo of [true, false])
      for (const short of [true, false])
        for (const noLines of [true, false])
          rows.push([
            `${state}${canUndo ? ' + undo' : ''}${short ? ' + short receipt' : ''}${noLines ? ' + no lines' : ''}`,
            state,
            { short, noLines },
            canUndo,
          ])

  it.each(rows)('%s', (_, state, variant, canUndo) => {
    const status = readStatus(input(state, variant, canUndo))
    expect(status.state).toBe(expectedState(state, variant))
    // „Отмени“ in every state but reading.
    expect(status.showUndo).toBe(canUndo && state !== 'reading')
    // The add-missing buttons follow the badge, whatever the state.
    expect(status.addMissing.map((a) => a.receiptId)).toEqual(
      variant.short ? ['r1'] : [],
    )
    expect(status.manualLine).toBe(variant.noLines && state !== 'reading')
  })

  it('lets one state win: reading, check, failure, undo, unread, totals', () => {
    const all = {
      ...input('settled', { short: false, noLines: false }, false),
      receipts: [
        { _id: 'r1', importedAt: 1, receiptTotalCents: 1000 },
        { _id: 'r2' },
      ],
      reading: true,
      unreviewed: true,
      failedRead: { receiptId: 'r2', message: 'x', kind: 'transient' as const },
      undoNote: { receiptId: 'r2', removed: 1, kept: 0 },
    }
    const order: ReadStatusState[] = []
    let current: ReadStatusInput = all
    for (const drop of [
      'reading',
      'unreviewed',
      'failedRead',
      'undoNote',
      'unread',
    ] as const) {
      order.push(readStatus(current).state)
      current =
        drop === 'reading'
          ? { ...current, reading: false }
          : drop === 'unreviewed'
            ? { ...current, unreviewed: false }
            : drop === 'failedRead'
              ? { ...current, failedRead: null }
              : drop === 'undoNote'
                ? { ...current, undoNote: null }
                : { ...current, receipts: current.receipts.slice(0, 1) }
    }
    order.push(readStatus(current).state)
    expect(order).toEqual([
      'reading',
      'unreviewed',
      'failed',
      'undone',
      'unread',
      'check',
    ])
  })

  it('keeps „Отмени“ for photo 2 while photo 1 waits for its check or failed', () => {
    const settled = input('settled', { short: false, noLines: false }, true)
    expect(readStatus({ ...settled, unreviewed: true }).showUndo).toBe(true)
    expect(
      readStatus({
        ...settled,
        receipts: [...settled.receipts, { _id: 'r2' }],
        failedRead: { receiptId: 'r2', message: 'x', kind: 'photo' },
      }).showUndo,
    ).toBe(true)
  })

  it('offers one add-missing button per short receipt, numbered', () => {
    const status = readStatus({
      ...input('settled', { short: false, noLines: false }, false),
      receipts: [
        { _id: 'r1', importedAt: 1, receiptTotalCents: 1500 },
        { _id: 'r2', importedAt: 1, receiptTotalCents: 900 },
        { _id: 'r3', importedAt: 1, receiptTotalCents: 100 },
      ],
      lines: [
        { receiptId: 'r1', unitPriceCents: 750, quantity: 1 },
        { receiptId: 'r2', unitPriceCents: 210, quantity: 1 },
        { receiptId: 'r3', unitPriceCents: 100, quantity: 1 },
      ],
    })
    expect(status.addMissing).toEqual([
      { receiptId: 'r1', missingCents: 750, number: 1 },
      { receiptId: 'r2', missingCents: 690, number: 2 },
    ])
  })

  it.each([
    [
      { removed: 2, kept: 0 },
      'Редовете на бележка 2 са махнати.',
      ['readAgain'],
    ],
    [
      { removed: 1, kept: 2 },
      '2 реда останаха: вече са взети или променени.',
      [],
    ],
    [{ removed: 0, kept: 0 }, 'Редовете вече не са в сметката.', []],
  ])('says what „Отмени“ did: %o', (note, message, actions) => {
    const status = readStatus({
      ...input('undone', { short: false, noLines: false }, false),
      receipts:
        note.kept === 0 && note.removed > 0
          ? [
              { _id: 'r1', importedAt: 1, receiptTotalCents: 1000 },
              { _id: 'r2' },
            ]
          : [
              { _id: 'r1', importedAt: 1, receiptTotalCents: 1000 },
              { _id: 'r2', importedAt: 2, receiptTotalCents: 500 },
            ],
      undoNote: { receiptId: 'r2', ...note },
    })
    expect(status.message).toBe(message)
    expect(status.actions.map((a) => a.kind)).toEqual(actions)
  })

  it('names the photo being read and what happens to its lines', () => {
    const status = readStatus({
      ...input('reading', { short: false, noLines: false }, false),
      receipts: [
        { _id: 'r1', importedAt: 1, receiptTotalCents: 1000 },
        { _id: 'r2' },
      ],
      readingReceiptId: 'r2',
    })
    expect(status.message).toBe('Четем бележка 2 от 2…')
    expect(status.hint).toBe('Редовете ѝ ще се добавят под другите.')
  })

  it('offers the right buttons for each failure and for a read waiting', () => {
    const settled = input('settled', { short: false, noLines: false }, false)
    const kinds = (patch: Partial<ReadStatusInput>) =>
      readStatus({ ...settled, ...patch }).actions.map((a) => a.kind)
    expect(kinds({ unreviewed: true })).toEqual(['review', 'dismiss'])
    expect(kinds({ unreviewed: true, queuedReads: 1 })).toEqual([
      'review',
      'readNext',
      'dismiss',
    ])
    expect(
      kinds({ failedRead: { receiptId: 'r1', message: 'x', kind: 'photo' } }),
    ).toEqual(['retake', 'removePhoto'])
    expect(
      kinds({
        failedRead: { receiptId: 'r1', message: 'x', kind: 'transient' },
      }),
    ).toEqual(['retry'])
  })

  it('says the lines are in when no printed total can be compared', () => {
    const status = readStatus({
      ...input('settled', { short: false, noLines: false }, true),
      receipts: [{ _id: 'r1', importedAt: 1 }],
    })
    expect(status.state).toBe('added')
    expect(status.showUndo).toBe(true)
  })

  it('compares the lines with the printed totals', () => {
    expect(
      plain(
        readStatus(input('settled', { short: true, noLines: false }, false))
          .message,
      ),
    ).toBe('Липсват 3,00 € до сумата на бележката. Има ли пропуснат ред?')
    expect(
      plain(
        readStatus(input('settled', { short: false, noLines: false }, false))
          .message,
      ),
    ).toBe('Редовете дават 10,00 €, колкото е и на бележката.')
  })
})
