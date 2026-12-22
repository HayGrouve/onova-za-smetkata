import { describe, expect, it } from 'vitest'
import {
  checkFirstCopy,
  decideFailedScan,
  decideFinishedScan,
  failedReadOf,
  isCheckFirstRefusal,
  lineChangedSinceImport,
  nextQueueStep,
  planRetake,
  queueStepReads,
  readHeldBy,
  readStatus,
  receiptTileView,
  undoStillFits,
  waitingReadOf,
} from './receipt-scan-status'
import type {
  QueueStep,
  ReadStatusInput,
  ReadStatusState,
  ReceiptTileView,
  ScanImportMode,
} from './receipt-scan-status'
import type { ReceiptState } from './bill-receipts'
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
    {
      mine: boolean
      wasUnread: boolean
      mode: ScanImportMode
      trusted: boolean
      dup: boolean
    },
    string,
  ]
  const rows: Row[] = []
  for (const mine of [true, false])
    for (const wasUnread of mine ? [true, false] : [true])
      for (const mode of ['add', 'replace', 'replaceReceipt'] as const)
        for (const trusted of [true, false])
          for (const dup of [true, false]) {
            const goesIn =
              mine && wasUnread && mode === 'add' && trusted && !dup
            const asked = mine
              ? `mine (photo ${wasUnread ? 'unread' : 'read'} when asked)`
              : 'another phone'
            rows.push([
              `${asked}, ${mode}, ${trusted ? 'trusted' : 'unsure'}, ${dup ? 'like receipt 1' : 'new'}`,
              { mine, wasUnread, mode, trusted, dup },
              goesIn ? 'import' : 'review',
            ])
          }

  it.each(rows)(
    '%s → %s',
    (_, { mine, wasUnread, mode, trusted, dup }, action) => {
      const decision = decideFinishedScan({
        scan: {
          receiptId: 'r2',
          createdAt: 5,
          items: trusted
            ? THREE
            : [...THREE.slice(0, 2), { ...THREE[2], confidence: 'low' }],
          receiptTotalCents: 1000,
        },
        request: mine
          ? { receiptId: 'r2', mode, receiptWasUnread: wasUnread }
          : null,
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
    },
  )

  it('never puts in by itself a read started on another phone', () => {
    expect(
      decideFinishedScan({
        scan: {
          receiptId: 'r2',
          createdAt: 5,
          items: THREE,
          receiptTotalCents: 1000,
        },
        request: { receiptId: 'r9', mode: 'add', receiptWasUnread: true },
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
        request: { receiptId: 'r1', mode: 'add', receiptWasUnread: true },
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

describe('waitingReadOf', () => {
  const done = (id: string, receiptId: string, createdAt: number) => ({
    _id: id,
    status: 'done',
    receiptId,
    createdAt,
  })
  type Row = [string, ReceiptState, ReturnType<typeof done>[], string | null]
  const rows: Row[] = [
    [
      'an unread photo’s finished read',
      { _id: 'r1' },
      [done('s1', 'r1', 5)],
      's1',
    ],
    [
      'a read photo read again since its import',
      { _id: 'r1', importedAt: 2 },
      [done('s1', 'r1', 5)],
      's1',
    ],
    [
      'an old read of a photo read since',
      { _id: 'r1', importedAt: 9 },
      [done('s1', 'r1', 5)],
      null,
    ],
    [
      'only the photo’s own read, the newest',
      { _id: 'r1' },
      [done('s3', 'r2', 7), done('s2', 'r1', 6), done('s1', 'r1', 5)],
      's2',
    ],
    [
      'a read still running or failed',
      { _id: 'r1' },
      [
        { ...done('s2', 'r1', 6), status: 'processing' },
        { ...done('s1', 'r1', 5), status: 'failed' },
      ],
      null,
    ],
    ['no read at all', { _id: 'r1' }, [], null],
  ]
  it.each(rows)('%s', (_, receipt, scans, waiting) => {
    expect(waitingReadOf({ receipt, scans })).toBe(waiting)
  })
})

describe('nextQueueStep', () => {
  const receipts = [
    { _id: 'r1' },
    { _id: 'r2', importedAt: 1 },
    { _id: 'r3', dismissedAt: 1 },
  ]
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
    ['next photo’s read turned down meanwhile', 'r3', {}, 'drop', false],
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

describe('planRetake', () => {
  const ten = Array.from({ length: 10 }, (_, i) => ({ _id: `r${i + 1}` }))
  type Row = [
    string,
    Parameters<typeof planRetake>[0],
    { replace: string | null; removeFirst: boolean },
  ]
  const rows: Row[] = [
    [
      'a camera photo replaces the failed one, added first',
      {
        retakeId: 'r1',
        fromCamera: true,
        receipts: [{ _id: 'r1' }],
        lines: [],
      },
      { replace: 'r1', removeFirst: false },
    ],
    [
      'on a full bill the old one goes just before the new one is added',
      { retakeId: 'r1', fromCamera: true, receipts: ten, lines: [] },
      { replace: 'r1', removeFirst: true },
    ],
    [
      'a gallery pick only adds',
      { retakeId: 'r1', fromCamera: false, receipts: ten, lines: [] },
      { replace: null, removeFirst: false },
    ],
    [
      'no retake asked',
      {
        retakeId: null,
        fromCamera: true,
        receipts: [{ _id: 'r1' }],
        lines: [],
      },
      { replace: null, removeFirst: false },
    ],
    [
      'a photo read meanwhile stays',
      {
        retakeId: 'r1',
        fromCamera: true,
        receipts: [{ _id: 'r1', importedAt: 1 }],
        lines: [],
      },
      { replace: null, removeFirst: false },
    ],
    [
      'a photo with lines by now stays',
      {
        retakeId: 'r1',
        fromCamera: true,
        receipts: [{ _id: 'r1' }],
        lines: [{ receiptId: 'r1' }],
      },
      { replace: null, removeFirst: false },
    ],
    [
      'a photo taken off meanwhile is not replaced',
      {
        retakeId: 'r1',
        fromCamera: true,
        receipts: [{ _id: 'r2' }],
        lines: [],
      },
      { replace: null, removeFirst: false },
    ],
  ]
  it.each(rows)('%s', (_, input, expected) => {
    expect(planRetake(input)).toEqual(expected)
  })
})

describe('readHeldBy', () => {
  const waiting = { waitingScanId: 's1' }
  type Row = [
    string,
    Array<{ _id: string; waitingScanId?: string }>,
    string,
    { receiptId: string; number: number } | null,
  ]
  const rows: Row[] = [
    ['nothing waits', [{ _id: 'r1' }, { _id: 'r2' }], 'r2', null],
    [
      'photo 1 waits: photo 2 is held',
      [{ _id: 'r1', ...waiting }, { _id: 'r2' }],
      'r2',
      { receiptId: 'r1', number: 1 },
    ],
    [
      'photo 1 waits: photo 1 itself may be read again',
      [{ _id: 'r1', ...waiting }, { _id: 'r2' }],
      'r1',
      null,
    ],
    [
      'photo 3 waits: photo 1 (read before) is held',
      [{ _id: 'r1' }, { _id: 'r2' }, { _id: 'r3', ...waiting }],
      'r1',
      { receiptId: 'r3', number: 3 },
    ],
    ['no photos', [], 'r1', null],
  ]
  it.each(rows)('%s', (_, receipts, receiptId, held) => {
    expect(readHeldBy({ receipts, receiptId })).toEqual(held)
  })

  it('makes a second closed check impossible: photo 2 cannot be read', () => {
    // Photo 1's read waits (closed); the list names it.
    const receipts = [{ _id: 'r1', waitingScanId: 's1' }, { _id: 'r2' }]
    const held = readHeldBy({ receipts, receiptId: 'r2' })
    expect(held).toEqual({ receiptId: 'r1', number: 1 })
    expect(checkFirstCopy(held?.number ?? null)).toBe(
      'Първо провери редовете на бележка 1.',
    )
  })
})

describe('isCheckFirstRefusal', () => {
  it.each([
    ['Първо провери редовете на бележка 3.', true],
    ['Първо провери редовете на бележката.', true],
    ['Бележката вече се разпознава.', false],
    [null, false],
  ])('%s → %s', (message, expected) => {
    expect(isCheckFirstRefusal(message)).toBe(expected)
  })
})

describe('receiptTileView', () => {
  const lines = [{ receiptId: 'r1', unitPriceCents: 1000, quantity: 1 }]
  type Row = [
    string,
    {
      receipts: Array<ReceiptState & { waitingScanId?: string }>
      index: number
      waiting?: string
      failed?: string
    },
    Pick<ReceiptTileView, 'caption' | 'action' | 'reviewDisabled' | 'badge'> & {
      label?: string
    },
  ]
  const read = { _id: 'r1', importedAt: 1, receiptTotalCents: 1000 }
  const rows: Row[] = [
    [
      'unread',
      { receipts: [read, { _id: 'r2' }], index: 1 },
      {
        label: 'Бележка 2 от 2',
        caption: 'Бележка 2 от 2. Още не е прочетена.',
        action: 'read',
        reviewDisabled: false,
        badge: null,
      },
    ],
    [
      'read, lines match',
      { receipts: [read, { _id: 'r2' }], index: 0 },
      {
        label: 'Бележка 1 от 2, редовете са добавени',
        caption: 'Бележка 1 от 2. Редовете от нея са добавени.',
        action: 'readAgain',
        reviewDisabled: false,
        badge: 'done',
      },
    ],
    [
      'read, lines short',
      {
        receipts: [{ ...read, receiptTotalCents: 1500 }, { _id: 'r2' }],
        index: 0,
      },
      {
        label: 'Бележка 1 от 2, сумата на редовете не съвпада',
        caption: 'Бележка 1 от 2. Редовете от нея са добавени.',
        action: 'readAgain',
        reviewDisabled: false,
        badge: 'warn',
      },
    ],
    [
      'failed',
      { receipts: [read, { _id: 'r2' }], index: 1, failed: 'r2' },
      {
        label: 'Бележка 2 от 2, не се прочете',
        caption: 'Бележка 2 от 2. Не се прочете.',
        action: 'read',
        reviewDisabled: false,
        badge: 'warn',
      },
    ],
    [
      'turned down',
      { receipts: [read, { _id: 'r2', dismissedAt: 2 }], index: 1 },
      {
        label: 'Бележка 2 от 2, редовете не са добавени',
        caption: 'Бележка 2 от 2. Редовете от нея не са добавени.',
        action: 'read',
        reviewDisabled: false,
        badge: null,
      },
    ],
    [
      'its read waits',
      {
        receipts: [read, { _id: 'r2', waitingScanId: 's2' }],
        index: 1,
        waiting: 'r2',
      },
      {
        label: 'Бележка 2 от 2, прочетена, чака проверка',
        caption: 'Бележка 2 от 2. Прочетена, чака проверка.',
        action: 'review',
        reviewDisabled: false,
        badge: 'waiting',
      },
    ],
    [
      'held by photo 2’s waiting read (a read photo)',
      {
        receipts: [read, { _id: 'r2', waitingScanId: 's2' }],
        index: 0,
        waiting: 'r2',
      },
      {
        caption: 'Бележка 1 от 2. Първо провери редовете на бележка 2.',
        action: 'review',
        reviewDisabled: false,
        badge: 'done',
      },
    ],
    [
      'held while photo 2’s own trusted read goes in (no „?“ yet)',
      {
        receipts: [read, { _id: 'r2', waitingScanId: 's2' }, { _id: 'r3' }],
        index: 2,
      },
      {
        caption: 'Бележка 3 от 3. Първо провери редовете на бележка 2.',
        action: 'review',
        reviewDisabled: true,
        badge: null,
      },
    ],
    [
      'photo 2 itself while its trusted read goes in: no „?“, its read (disabled while busy)',
      {
        receipts: [read, { _id: 'r2', waitingScanId: 's2' }],
        index: 1,
      },
      {
        caption: 'Бележка 2 от 2. Още не е прочетена.',
        action: 'read',
        reviewDisabled: false,
        badge: null,
      },
    ],
  ]
  it.each(rows)('%s', (_, { receipts, index, waiting, failed }, expected) => {
    const view = receiptTileView({
      receipts,
      index,
      lines,
      extras: {},
      waitingReceiptId: waiting ?? null,
      failedReceiptId: failed ?? null,
    })
    expect(view).toMatchObject(expected)
  })
})

// ---------------------------------------------------------------------------

describe('readStatus', () => {
  /**
   * typed: a line typed from the list (no receipt) is on the bill too; it
   * may be the missing one, so nothing counts as short.
   */
  type Variant = { short: boolean; noLines: boolean; typed: boolean }
  /**
   * The receipt on the bill for each variant: short means its tile shows the
   * warning badge (its lines miss its printed total).
   */
  function bill({
    short,
    noLines,
    typed,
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
    const own = short ? [line(700)] : [line(1000)]
    return {
      receipts: [{ _id: 'r1', importedAt: 1, receiptTotalCents: 1000 }],
      lines: typed ? [...own, { unitPriceCents: 300, quantity: 1 }] : own,
    }
  }

  const STATES = [
    'reading',
    'undoing',
    'unreviewed',
    'failed',
    'undone',
    'imported',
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
      extras: {},
      uploading: false,
      reading: state === 'reading',
      readingReceiptId: state === 'reading' ? 'r1' : null,
      unreviewedReceiptId: state === 'unreviewed' ? 'r1' : null,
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
        state === 'undone' ? { receiptIds: ['r2'], removed: 2, kept: 0 } : null,
      importNote:
        state === 'imported'
          ? { receiptIds: ['r1'], count: 1, mode: 'add' }
          : null,
      canUndo,
      undoing: state === 'undoing',
      lostRetake: false,
    }
  }
  function expectedState(
    state: (typeof STATES)[number],
    { noLines, typed }: Variant,
  ): ReadStatusState {
    if (state !== 'settled') return state
    // Settled fixtures read nothing new: lines ask for a check, none ask to
    // start; a typed line leaves the totals unchecked.
    if (noLines) return 'none'
    return typed ? 'added' : 'check'
  }

  const rows: Array<[string, (typeof STATES)[number], Variant, boolean]> = []
  for (const state of STATES)
    for (const canUndo of [true, false])
      for (const short of [true, false])
        for (const noLines of [true, false])
          for (const typed of noLines ? [false] : [true, false])
            rows.push([
              `${state}${canUndo ? ' + undo' : ''}${short ? ' + short receipt' : ''}${noLines ? ' + no lines' : ''}${typed ? ' + typed line' : ''}`,
              state,
              { short, noLines, typed },
              canUndo,
            ])

  it.each(rows)('%s', (_, state, variant, canUndo) => {
    const status = readStatus(input(state, variant, canUndo))
    expect(status.state).toBe(expectedState(state, variant))
    // „Махни редовете“ in every state but reading (and while it works).
    expect(status.showUndo).toBe(
      canUndo && state !== 'reading' && state !== 'undoing',
    )
    // The add-missing buttons follow the badge, whatever the state, and
    // go while a typed line may be the missing one.
    expect(status.addMissing.map((a) => a.receiptId)).toEqual(
      variant.short && !variant.typed ? ['r1'] : [],
    )
    expect(status.manualLine).toBe(variant.noLines && state !== 'reading')
    // „Към хората“ steps back only while photos need the Host.
    expect(status.quietDock).toBe(
      state === 'reading' || state === 'unreviewed' || state === 'failed',
    )
  })

  it('lets one state win: reading, undoing, check, failures, undo, unread, totals', () => {
    const all = {
      ...input(
        'settled',
        { short: false, noLines: false, typed: false },
        false,
      ),
      receipts: [
        { _id: 'r1', importedAt: 1, receiptTotalCents: 1000 },
        { _id: 'r2' },
      ],
      reading: true,
      undoing: true,
      unreviewedReceiptId: 'r1',
      lostRetake: true,
      failedRead: { receiptId: 'r2', message: 'x', kind: 'transient' as const },
      undoNote: { receiptIds: ['r2'], removed: 1, kept: 0 },
      importNote: { receiptIds: ['r1'], count: 1, mode: 'add' as const },
    }
    const order: string[] = []
    let current: ReadStatusInput = all
    for (const drop of [
      'reading',
      'undoing',
      'unreviewed',
      'lostRetake',
      'failedRead',
      'undoNote',
      'importNote',
      'unread',
    ] as const) {
      const now = readStatus(current)
      order.push(
        now.actions.some((a) => a.kind === 'camera') ? 'lost' : now.state,
      )
      current =
        drop === 'reading'
          ? { ...current, reading: false }
          : drop === 'undoing'
            ? { ...current, undoing: false }
            : drop === 'lostRetake'
              ? { ...current, lostRetake: false }
              : drop === 'unreviewed'
                ? { ...current, unreviewedReceiptId: null }
                : drop === 'failedRead'
                  ? { ...current, failedRead: null }
                  : drop === 'undoNote'
                    ? { ...current, undoNote: null }
                    : drop === 'importNote'
                      ? { ...current, importNote: null }
                      : { ...current, receipts: current.receipts.slice(0, 1) }
    }
    order.push(readStatus(current).state)
    expect(order).toEqual([
      'reading',
      'undoing',
      'unreviewed',
      'lost',
      'failed',
      'undone',
      'imported',
      'unread',
      'check',
    ])
  })

  it('says what a read just put in, and how it compares when it is off', () => {
    const settled = input(
      'settled',
      { short: true, noLines: false, typed: false },
      true,
    )
    const added = readStatus({
      ...settled,
      importNote: { receiptIds: ['r1'], count: 11, mode: 'add' },
    })
    expect(added.message).toBe('11 реда добавени.')
    expect(added.showUndo).toBe(true)
    expect(added.undoLabel).toBe('Махни редовете')
    expect(plain(added.hint)).toBe(
      'Липсват 3,00 € до сумата на бележката. Има ли пропуснат ред или такса?',
    )
    expect(
      readStatus({
        ...settled,
        importNote: { receiptIds: [undefined], count: 1, mode: 'add' },
      }).message,
    ).toBe('1 ред добавен.')
    const replaced = readStatus({
      ...input(
        'settled',
        { short: false, noLines: false, typed: false },
        false,
      ),
      importNote: { receiptIds: [undefined], count: 4, mode: 'replace' },
    })
    expect(replaced.message).toBe('Редовете са заменени с 4 реда.')
    expect(replaced.hint).toBeNull()
    expect(replaced.showUndo).toBe(false)
  })

  it('names the photo the lines came from, or how many photos', () => {
    const settled = input(
      'settled',
      { short: false, noLines: false, typed: false },
      true,
    )
    const receipts = [
      { _id: 'r1', importedAt: 1, receiptTotalCents: 1000 },
      { _id: 'r2', importedAt: 2 },
      { _id: 'r3', importedAt: 3 },
    ]
    const one = readStatus({
      ...settled,
      receipts,
      importNote: { receiptIds: ['r2'], count: 2, mode: 'add' },
    })
    expect(one.message).toBe('2 реда от бележка 2 добавени.')
    expect(one.undoLabel).toBe('Махни редовете на бележка 2')
    expect(
      readStatus({
        ...settled,
        receipts,
        importNote: { receiptIds: ['r3'], count: 1, mode: 'add' },
      }).message,
    ).toBe('1 ред от бележка 3 добавен.')
    const two = readStatus({
      ...settled,
      receipts,
      importNote: { receiptIds: ['r2', 'r3'], count: 11, mode: 'add' },
    })
    expect(two.message).toBe('11 реда от 2 бележки добавени.')
    expect(two.undoLabel).toBe('Махни редовете')
    expect(two.showUndo).toBe(true)
  })

  it('says „Махни редовете“ is at work, with no second tap', () => {
    const status = readStatus({
      ...input('settled', { short: false, noLines: false, typed: false }, true),
      importNote: { receiptIds: ['r1'], count: 2, mode: 'add' },
      undoing: true,
    })
    expect(status.state).toBe('undoing')
    expect(status.tone).toBe('busy')
    expect(status.message).toBe('Махаме редовете…')
    expect(status.showUndo).toBe(false)
  })

  it('says plainly when a retake lost the old photo and the new one did not go up', () => {
    const status = readStatus({
      ...input(
        'settled',
        { short: false, noLines: false, typed: false },
        false,
      ),
      lostRetake: true,
    })
    expect(status.state).toBe('failed')
    expect(status.message).toBe(
      'Старата снимка е махната, но новата не се качи. Снимай бележката пак.',
    )
    expect(status.actions).toEqual([{ kind: 'camera' }])
  })

  it('leaves photos whose read was turned down out of the unread ones', () => {
    const settled = input(
      'settled',
      { short: false, noLines: false, typed: false },
      false,
    )
    const withDismissed = (more: ReceiptState[]) =>
      readStatus({ ...settled, receipts: [...settled.receipts, ...more] })
    expect(
      withDismissed([{ _id: 'r2', dismissedAt: 1 }, { _id: 'r3' }]).message,
    ).toBe('Още една бележка не е прочетена.')
    expect(withDismissed([{ _id: 'r2', dismissedAt: 1 }]).state).toBe('check')
  })

  it('undoes the lines of several photos at once', () => {
    const status = readStatus({
      ...input('undone', { short: false, noLines: false, typed: false }, false),
      receipts: [{ _id: 'r1' }, { _id: 'r2', importedAt: 1 }, { _id: 'r3' }],
      undoNote: { receiptIds: ['r2', 'r3'], removed: 5, kept: 0 },
    })
    expect(status.message).toBe('Редовете на 2 бележки са махнати.')
    expect(status.actions).toEqual([{ kind: 'readAgain', receiptId: 'r3' }])
  })

  it('keeps „Махни редовете“ for photo 2 while photo 1 waits for its check or failed', () => {
    const settled = input(
      'settled',
      { short: false, noLines: false, typed: false },
      true,
    )
    expect(readStatus({ ...settled, unreviewedReceiptId: 'r1' }).showUndo).toBe(
      true,
    )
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
      ...input(
        'settled',
        { short: false, noLines: false, typed: false },
        false,
      ),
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
  ])('says what „Махни редовете“ did: %o', (note, message, actions) => {
    const status = readStatus({
      ...input('undone', { short: false, noLines: false, typed: false }, false),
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
      undoNote: { receiptIds: ['r2'], ...note },
    })
    expect(status.message).toBe(message)
    expect(status.actions.map((a) => a.kind)).toEqual(actions)
  })

  it('names the photo being read and what happens to its lines', () => {
    const status = readStatus({
      ...input(
        'reading',
        { short: false, noLines: false, typed: false },
        false,
      ),
      receipts: [
        { _id: 'r1', importedAt: 1, receiptTotalCents: 1000 },
        { _id: 'r2' },
      ],
      readingReceiptId: 'r2',
    })
    expect(status.message).toBe('Четем бележка 2 от 2…')
    expect(status.hint).toBe('Редовете ѝ ще се добавят под другите.')
  })

  it('says to check photo 1 first while other photos wait to be read', () => {
    const base = input(
      'settled',
      { short: false, noLines: false, typed: false },
      false,
    )
    const status = (patch: Partial<ReadStatusInput>) =>
      readStatus({ ...base, unreviewedReceiptId: 'r1', ...patch }).message
    // Alone, or with every other photo read or turned down: the plain ask.
    expect(status({})).toBe(
      'Прочетохме бележката. Провери редовете, преди да ги добавим.',
    )
    expect(
      status({
        receipts: [
          { _id: 'r1' },
          { _id: 'r2', importedAt: 1 },
          { _id: 'r3', dismissedAt: 1 },
        ],
      }),
    ).toBe('Прочетохме бележката. Провери редовете, преди да ги добавим.')
    // Another photo unread, or queued here: it waits for this check.
    expect(status({ receipts: [{ _id: 'r1' }, { _id: 'r2' }] })).toBe(
      'Първо провери редовете на бележка 1.',
    )
    expect(
      status({
        receipts: [{ _id: 'r0', importedAt: 1 }, { _id: 'r1' }],
        queuedReads: 1,
      }),
    ).toBe('Първо провери редовете на бележка 2.')
    expect(checkFirstCopy(null)).toBe('Първо провери редовете на бележката.')
  })

  it('offers the right buttons for each failure and for a read waiting', () => {
    const settled = input(
      'settled',
      { short: false, noLines: false, typed: false },
      false,
    )
    const kinds = (patch: Partial<ReadStatusInput>) =>
      readStatus({ ...settled, ...patch }).actions.map((a) => a.kind)
    expect(kinds({ unreviewedReceiptId: 'r1' })).toEqual(['review', 'dismiss'])
    // No „Прочети следващата“: photos waiting to be read wait for the check.
    expect(kinds({ unreviewedReceiptId: 'r1', queuedReads: 1 })).toEqual([
      'review',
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
      ...input('settled', { short: false, noLines: false, typed: false }, true),
      receipts: [{ _id: 'r1', importedAt: 1 }],
    })
    expect(status.state).toBe('added')
    expect(status.showUndo).toBe(true)
  })

  it('compares the lines with the printed totals', () => {
    expect(
      plain(
        readStatus(
          input(
            'settled',
            { short: true, noLines: false, typed: false },
            false,
          ),
        ).message,
      ),
    ).toBe(
      'Липсват 3,00 € до сумата на бележката. Има ли пропуснат ред или такса?',
    )
    expect(
      plain(
        readStatus(
          input(
            'settled',
            { short: false, noLines: false, typed: false },
            false,
          ),
        ).message,
      ),
    ).toBe('Редовете дават 10,00 €, колкото е и на бележката.')
  })

  it('asks for a larger discount or fee when the bill already has one', () => {
    const settled = (
      short: boolean,
      extras: ReadStatusInput['extras'],
    ): string =>
      plain(
        readStatus({
          ...input('settled', { short, noLines: false, typed: false }, false),
          extras,
        }).message,
      )
    expect(settled(true, { serviceCents: 100 })).toBe(
      'Липсват 2,00 € до сумата на бележката. Има ли пропуснат ред или по-голяма такса?',
    )
    expect(settled(false, { discountCents: 100, serviceCents: 200 })).toBe(
      'Сметката е с 1,00 € повече от сумата на бележката. Има ли излишен ред или по-голяма отстъпка?',
    )
    expect(settled(false, { serviceCents: 100 })).toBe(
      'Сметката е с 1,00 € повече от сумата на бележката. Има ли излишен ред или отстъпка?',
    )
  })
})
