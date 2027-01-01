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
  readNeedsNoCheck,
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

const sure = (name: string, cents: number): ScannedLine => ({
  name,
  unitPriceCents: cents,
  quantity: 1,
  confidence: 'high',
})
const THREE = [sure('А', 500), sure('Б', 300), sure('В', 200)]

describe('receipt-scan-status', () => {
  it('detects line changes and checks whether undo still fits', () => {
    const went = { name: 'Бира', unitPriceCents: 300, quantity: 2 }
    expect(lineChangedSinceImport({ ...went }, went)).toBe(false)
    expect(lineChangedSinceImport({ ...went, note: '' }, went)).toBe(false)
    expect(lineChangedSinceImport({ ...went, name: 'Бира 0,5' }, went)).toBe(
      true,
    )
    expect(lineChangedSinceImport({ ...went, unitPriceCents: 350 }, went)).toBe(
      true,
    )
    expect(lineChangedSinceImport({ ...went, quantity: 3 }, went)).toBe(true)
    expect(lineChangedSinceImport({ ...went, note: 'без лед' }, went)).toBe(
      true,
    )

    const imported = [
      { itemId: 'i1', name: 'Шопска', unitPriceCents: 700, quantity: 1 },
      { itemId: 'i2', name: 'Бира', unitPriceCents: 300, quantity: 2 },
    ]
    const asIn = imported.map(({ itemId, ...line }) => ({
      _id: itemId,
      receiptId: 'r1',
      ...line,
    }))
    expect(undoStillFits({ imported, receiptId: 'r1', lines: asIn })).toBe(true)
    expect(
      undoStillFits({
        imported,
        receiptId: 'r1',
        lines: [{ ...asIn[0], quantity: 2 }, asIn[1]],
      }),
    ).toBe(false)
    expect(
      undoStillFits({
        imported,
        receiptId: 'r1',
        lines: [
          ...asIn,
          {
            _id: 'i3',
            receiptId: 'r1',
            name: 'Х',
            unitPriceCents: 1,
            quantity: 1,
          },
        ],
      }),
    ).toBe(false)
    expect(
      undoStillFits({
        imported,
        receiptId: 'r1',
        lines: [
          ...asIn,
          {
            _id: 'i9',
            receiptId: 'r2',
            name: 'Х',
            unitPriceCents: 1,
            quantity: 1,
          },
        ],
      }),
    ).toBe(true)
    expect(undoStillFits({ imported, receiptId: 'r1', lines: [asIn[0]] })).toBe(
      true,
    )
    // None of them is left: nothing to take off.
    expect(undoStillFits({ imported, receiptId: 'r1', lines: [] })).toBe(false)
  })

  it('needs no check only for a trusted read of an unread photo that repeats none, and reviews the rest in its mode', () => {
    const unread = { _id: 'r2' }
    const held = { _id: 'r1', importedAt: 1, receiptTotalCents: 1000 }
    const heldLines = [500, 300, 200].map((cents) => ({
      receiptId: 'r1',
      unitPriceCents: cents,
      quantity: 1,
    }))

    const read = { receiptId: 'r2', items: THREE, receiptTotalCents: 1000 }
    const alone = { receipts: [unread], lines: [] }
    expect(readNeedsNoCheck({ scan: read, ...alone })).toBe(true)
    expect(
      readNeedsNoCheck({ scan: { ...read, receiptTotalCents: 900 }, ...alone }),
    ).toBe(false)
    expect(
      readNeedsNoCheck({
        scan: read,
        receipts: [{ _id: 'r2', importedAt: 1 }],
        lines: [],
      }),
    ).toBe(false)
    expect(readNeedsNoCheck({ scan: read, receipts: [], lines: [] })).toBe(
      false,
    )
    expect(
      readNeedsNoCheck({
        scan: read,
        receipts: [held, unread],
        lines: heldLines,
      }),
    ).toBe(false)

    const decide = (mode: ScanImportMode | null) =>
      decideFinishedScan({
        scan: { ...read, createdAt: 5 },
        request: mode && { receiptId: 'r2', mode },
        receipts: [held, unread],
        lines: heldLines,
      })
    expect(decide('add')).toEqual({
      action: 'review',
      mode: 'add',
      duplicateOf: 'r1',
    })
    expect(decide(null)).toEqual(decide('add'))
    expect(decide('replace')).toEqual({
      action: 'review',
      mode: 'replace',
      duplicateOf: null,
    })
    // Request for another receipt is not mine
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
    // Stale unasked read older than last import is ignored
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

  it('decideFailedScan and failedReadOf report failures by ownership and photo state', () => {
    const req = {
      receiptId: 'r1',
      mode: 'add' as const,
    }
    expect(
      decideFailedScan({
        scanReceiptId: 'r1',
        request: req,
        receipts: [{ _id: 'r1' }],
      }),
    ).toEqual({ mine: true, toast: false })
    expect(
      decideFailedScan({
        scanReceiptId: 'r1',
        request: req,
        receipts: [{ _id: 'r1', importedAt: 1 }],
      }),
    ).toEqual({ mine: true, toast: true })
    expect(
      decideFailedScan({
        scanReceiptId: 'r2',
        request: req,
        receipts: [{ _id: 'r1' }, { _id: 'r2', importedAt: 1 }],
      }),
    ).toEqual({ mine: false, toast: false })
    expect(
      decideFailedScan({
        scanReceiptId: 'r1',
        request: null,
        receipts: [{ _id: 'r1' }],
      }),
    ).toEqual({ mine: false, toast: false })

    const receipts = [{ _id: 'r1' }, { _id: 'r2', importedAt: 1 }]
    const failed = (receiptId: string, errorMessage?: string) => ({
      status: 'failed',
      receiptId,
      errorMessage,
    })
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
    expect(
      failedReadOf({
        scanning: true,
        latestScan: failed('r1'),
        receipts,
        unreadable: new Map(),
      }),
    ).toBeNull()
    expect(
      failedReadOf({
        scanning: false,
        latestScan: failed('r2'),
        receipts,
        unreadable: new Map(),
      }),
    ).toBeNull()
    expect(
      failedReadOf({
        scanning: false,
        latestScan: null,
        receipts,
        unreadable: new Map([['r1', RECEIPT_IMAGE_MESSAGES.tooSmall]]),
      }),
    ).toMatchObject({ receiptId: 'r1', kind: 'photo' })
  })

  it('waitingReadOf finds the newest finished read newer than import', () => {
    const done = (id: string, receiptId: string, createdAt: number) => ({
      _id: id,
      status: 'done',
      receiptId,
      createdAt,
    })
    expect(
      waitingReadOf({ receipt: { _id: 'r1' }, scans: [done('s1', 'r1', 5)] }),
    ).toBe('s1')
    expect(
      waitingReadOf({
        receipt: { _id: 'r1', importedAt: 2 },
        scans: [done('s1', 'r1', 5)],
      }),
    ).toBe('s1')
    expect(
      waitingReadOf({
        receipt: { _id: 'r1', importedAt: 9 },
        scans: [done('s1', 'r1', 5)],
      }),
    ).toBeNull()
    expect(
      waitingReadOf({
        receipt: { _id: 'r1' },
        scans: [done('s3', 'r2', 7), done('s2', 'r1', 6), done('s1', 'r1', 5)],
      }),
    ).toBe('s2')
    expect(
      waitingReadOf({
        receipt: { _id: 'r1' },
        scans: [
          { ...done('s2', 'r1', 6), status: 'processing' },
          { ...done('s1', 'r1', 5), status: 'failed' },
        ],
      }),
    ).toBeNull()
  })

  it('nextQueueStep and queueStepReads advance, hold, skip, and drop queued photos', () => {
    const receipts = [
      { _id: 'r1' },
      { _id: 'r2', importedAt: 1 },
      { _id: 'r3', dismissedAt: 1 },
    ]
    const check = (
      head: string | undefined,
      opts: { busy?: boolean; held?: boolean; listed?: boolean },
      expected: QueueStep,
      reads: boolean,
    ) => {
      const step = nextQueueStep({
        head,
        receipts,
        wasListed: () => opts.listed ?? false,
        busy: opts.busy ?? false,
        held: opts.held ?? false,
      })
      expect(step).toBe(expected)
      expect(queueStepReads(step)).toBe(reads)
    }

    check(undefined, {}, 'idle', false)
    check('r1', {}, 'read', true)
    check('r1', { busy: true }, 'busy', true)
    check('r1', { held: true }, 'hold', false)
    check('r9', {}, 'wait', true)
    check('r9', { held: true }, 'hold', false)
    check('r9', { listed: true }, 'skip', false)
    check('r9', { listed: true, held: true }, 'skip', false)
    check('r2', {}, 'drop', false)
    check('r3', {}, 'drop', false)
  })

  it('planRetake replaces only an unread empty camera retake and frees a slot on a full bill', () => {
    const ten = Array.from({ length: 10 }, (_, i) => ({ _id: `r${i + 1}` }))
    expect(
      planRetake({
        retakeId: 'r1',
        fromCamera: true,
        receipts: [{ _id: 'r1' }],
        lines: [],
      }),
    ).toEqual({ replace: 'r1', removeFirst: false })
    expect(
      planRetake({
        retakeId: 'r1',
        fromCamera: true,
        receipts: ten,
        lines: [],
      }),
    ).toEqual({ replace: 'r1', removeFirst: true })
    for (const noReplace of [
      { retakeId: 'r1', fromCamera: false, receipts: ten, lines: [] },
      {
        retakeId: null,
        fromCamera: true,
        receipts: [{ _id: 'r1' }],
        lines: [],
      },
      {
        retakeId: 'r1',
        fromCamera: true,
        receipts: [{ _id: 'r1', importedAt: 1 }],
        lines: [],
      },
      {
        retakeId: 'r1',
        fromCamera: true,
        receipts: [{ _id: 'r1' }],
        lines: [{ receiptId: 'r1' }],
      },
      {
        retakeId: 'r1',
        fromCamera: true,
        receipts: [{ _id: 'r2' }],
        lines: [],
      },
    ]) {
      expect(planRetake(noReplace)).toEqual({
        replace: null,
        removeFirst: false,
      })
    }
  })

  it('readHeldBy blocks other photos while one waits for review and recognizes check-first refusals', () => {
    const receipts = [{ _id: 'r1', waitingScanId: 's1' }, { _id: 'r2' }]
    expect(readHeldBy({ receipts, receiptId: 'r2' })).toEqual({
      receiptId: 'r1',
      number: 1,
    })
    expect(readHeldBy({ receipts, receiptId: 'r1' })).toBeNull()
    expect(
      readHeldBy({ receipts: [{ _id: 'r1' }], receiptId: 'r1' }),
    ).toBeNull()
    expect(checkFirstCopy(1)).toBe('Първо провери редовете на бележка 1.')
    expect(checkFirstCopy(null)).toBe('Първо провери редовете на бележката.')
    expect(isCheckFirstRefusal('Първо провери редовете на бележка 3.')).toBe(
      true,
    )
    expect(isCheckFirstRefusal('Бележката вече се разпознава.')).toBe(false)
    expect(isCheckFirstRefusal(null)).toBe(false)
  })

  it('receiptTileView derives badge, action, and hold state per photo', () => {
    const lines = [{ receiptId: 'r1', unitPriceCents: 1000, quantity: 1 }]
    const read = { _id: 'r1', importedAt: 1, receiptTotalCents: 1000 }
    const view = (
      receipts: Array<ReceiptState & { waitingScanId?: string }>,
      index: number,
      extra?: { waiting?: string; failed?: string },
    ): ReceiptTileView =>
      receiptTileView({
        receipts,
        index,
        lines,
        extras: {},
        waitingReceiptId: extra?.waiting ?? null,
        failedReceiptId: extra?.failed ?? null,
      })

    expect(view([read, { _id: 'r2' }], 1)).toMatchObject({
      action: 'read',
      badge: null,
      reviewDisabled: false,
    })
    expect(view([read, { _id: 'r2' }], 0)).toMatchObject({
      action: 'readAgain',
      badge: 'done',
    })
    expect(
      view([{ ...read, receiptTotalCents: 1500 }, { _id: 'r2' }], 0),
    ).toMatchObject({ action: 'readAgain', badge: 'warn' })
    expect(view([read, { _id: 'r2' }], 1, { failed: 'r2' })).toMatchObject({
      action: 'read',
      badge: 'warn',
    })
    expect(view([read, { _id: 'r2', dismissedAt: 2 }], 1)).toMatchObject({
      action: 'read',
      badge: null,
    })
    expect(
      view([read, { _id: 'r2', waitingScanId: 's2' }], 1, { waiting: 'r2' }),
    ).toMatchObject({
      action: 'review',
      badge: 'waiting',
      reviewDisabled: false,
    })
    // Held by photo 2's waiting read
    expect(
      view([read, { _id: 'r2', waitingScanId: 's2' }], 0, { waiting: 'r2' }),
    ).toMatchObject({ action: 'review', badge: 'done', reviewDisabled: false })
    // Held while photo 2's trusted read is still committing (no waitingReceiptId yet)
    expect(
      view([read, { _id: 'r2', waitingScanId: 's2' }, { _id: 'r3' }], 2),
    ).toMatchObject({ action: 'review', badge: null, reviewDisabled: true })
    expect(view([read, { _id: 'r2', waitingScanId: 's2' }], 1)).toMatchObject({
      action: 'read',
      badge: null,
    })
  })
})

describe('readStatus', () => {
  type Variant = { short: boolean; noLines: boolean; typed: boolean }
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

  function makeInput(
    state: (typeof STATES)[number],
    variant: Variant = { short: false, noLines: false, typed: false },
    canUndo = false,
  ): ReadStatusInput {
    const { receipts, lines } = bill(variant)
    const withUnread =
      state === 'unread' || state === 'undone' || state === 'failed'
    return {
      receipts: withUnread ? [...receipts, { _id: 'r2' }] : receipts,
      lines,
      extras: {},
      uploading: false,
      uploadSlow: false,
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

  it('enforces state precedence from reading down to totals check', () => {
    let current: ReadStatusInput = {
      ...makeInput('settled'),
      receipts: [
        { _id: 'r1', importedAt: 1, receiptTotalCents: 1000 },
        { _id: 'r2' },
      ],
      reading: true,
      undoing: true,
      unreviewedReceiptId: 'r1',
      lostRetake: true,
      failedRead: { receiptId: 'r2', message: 'x', kind: 'transient' },
      undoNote: { receiptIds: ['r2'], removed: 1, kept: 0 },
      importNote: { receiptIds: ['r1'], count: 1, mode: 'add' },
    }
    const order: string[] = []
    const drops: Array<(s: ReadStatusInput) => ReadStatusInput> = [
      (s) => ({ ...s, reading: false }),
      (s) => ({ ...s, undoing: false }),
      (s) => ({ ...s, unreviewedReceiptId: null }),
      (s) => ({ ...s, lostRetake: false }),
      (s) => ({ ...s, failedRead: null }),
      (s) => ({ ...s, undoNote: null }),
      (s) => ({ ...s, receipts: s.receipts.slice(0, 1) }),
      (s) => ({ ...s, importNote: null }),
    ]
    for (const drop of drops) {
      const now = readStatus(current)
      order.push(
        now.actions.some((a) => a.kind === 'camera') ? 'lost' : now.state,
      )
      current = drop(current)
    }
    order.push(readStatus(current).state)
    expect(order).toEqual([
      'reading',
      'undoing',
      'unreviewed',
      'lost',
      'failed',
      'undone',
      'unread',
      'imported',
      'check',
    ])
  })

  it('keeps showUndo, addMissing, manualLine, and quietDock invariants across states', () => {
    const variants: Variant[] = [
      { short: false, noLines: false, typed: false },
      { short: true, noLines: false, typed: false },
      { short: true, noLines: false, typed: true },
      { short: false, noLines: true, typed: false },
    ]
    for (const state of STATES) {
      for (const variant of variants) {
        const status = readStatus(makeInput(state, variant, true))
        const expected: ReadStatusState =
          state !== 'settled'
            ? state
            : variant.noLines
              ? 'none'
              : variant.typed
                ? 'added'
                : 'check'
        expect(status.state).toBe(expected)
        expect(status.showUndo).toBe(state !== 'reading' && state !== 'undoing')
        expect(status.addMissing.map((a) => a.receiptId)).toEqual(
          variant.short && !variant.typed ? ['r1'] : [],
        )
        expect(status.manualLine).toBe(variant.noLines && state !== 'reading')
        expect(status.quietDock).toBe(
          state === 'reading' || state === 'unreviewed' || state === 'failed',
        )
      }
    }
  })

  it('formats import, undo, and dismissed-photo status messages and actions', () => {
    const settled = makeInput('settled', undefined, true)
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
    // Folded with the photos while the sum check vouches for the lines; on
    // top when typed lines leave nothing to compare them with.
    const wentIn = { receiptIds: ['r1'], count: 1, mode: 'add' as const }
    for (const typed of [false, true]) {
      expect(
        readStatus({
          ...makeInput('settled', { short: false, noLines: false, typed }),
          importNote: wentIn,
        }).onTop,
      ).toBe(typed)
    }
    expect(one.undoLabel).toBe('Махни редовете на бележка 2')

    const batch = readStatus({
      ...settled,
      receipts,
      importNote: { receiptIds: ['r2', 'r3'], count: 11, mode: 'add' },
    })
    expect(batch.message).toBe('11 реда от 2 бележки добавени.')
    expect(batch.undoLabel).toBe('Махни редовете')

    expect(
      readStatus({
        ...makeInput('settled'),
        importNote: { receiptIds: [undefined], count: 4, mode: 'replace' },
      }),
    ).toMatchObject({
      message: 'Редовете са заменени с 4 реда.',
      showUndo: false,
    })

    // Undo outcomes: full removal, partial kept, nothing left, multi-photo
    const undone = (note: {
      receiptIds: string[]
      removed: number
      kept: number
    }) =>
      readStatus({
        ...makeInput('undone'),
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
        undoNote: note,
      })
    expect(
      undone({ receiptIds: ['r2'], removed: 2, kept: 0 }).actions.map(
        (a) => a.kind,
      ),
    ).toEqual(['readAgain'])
    expect(undone({ receiptIds: ['r2'], removed: 1, kept: 2 }).actions).toEqual(
      [],
    )
    expect(undone({ receiptIds: ['r2'], removed: 0, kept: 0 }).actions).toEqual(
      [],
    )

    // Dismissed photos stay out of unread count
    const base = makeInput('settled')
    expect(
      readStatus({
        ...base,
        receipts: [...base.receipts, { _id: 'r2', dismissedAt: 1 }],
      }).state,
    ).toBe('check')
    expect(
      readStatus({
        ...base,
        receipts: [
          ...base.receipts,
          { _id: 'r2', dismissedAt: 1 },
          { _id: 'r3' },
        ],
      }).state,
    ).toBe('unread')
  })

  it('offers the right actions for unreviewed, failed, and lost-retake states', () => {
    const base = makeInput('settled')
    const kinds = (patch: Partial<ReadStatusInput>) =>
      readStatus({ ...base, ...patch }).actions.map((a) => a.kind)

    expect(kinds({ unreviewedReceiptId: 'r1', queuedReads: 1 })).toEqual([
      'review',
      'dismiss',
    ])
    expect(
      readStatus({
        ...base,
        unreviewedReceiptId: 'r1',
        receipts: [{ _id: 'r1' }, { _id: 'r2' }],
      }).message,
    ).toBe('Първо провери редовете на бележка 1.')
    expect(
      kinds({ failedRead: { receiptId: 'r1', message: 'x', kind: 'photo' } }),
    ).toEqual(['retake', 'removePhoto'])
    expect(
      kinds({
        failedRead: { receiptId: 'r1', message: 'x', kind: 'transient' },
      }),
    ).toEqual(['retry'])
    expect(kinds({ lostRetake: true })).toEqual(['camera'])

    const slow = { uploading: true, uploadSlow: true, reading: true }
    expect(kinds(slow)).toEqual(['cancelUpload'])
    expect(kinds({ ...slow, lines: [] })).toEqual([
      'typeMeanwhile',
      'cancelUpload',
    ])
  })

  it('compares totals with extras and lists numbered add-missing buttons per short receipt', () => {
    const shortMsg = plain(
      readStatus({
        ...makeInput('settled', { short: true, noLines: false, typed: false }),
        extras: { serviceCents: 100 },
      }).message,
    )
    expect(shortMsg).toContain('2,00 €')
    expect(shortMsg).toContain('по-голяма такса')

    const overMsg = plain(
      readStatus({
        ...makeInput('settled'),
        extras: { discountCents: 100, serviceCents: 200 },
      }).message,
    )
    expect(overMsg).toContain('1,00 €')
    expect(overMsg).toContain('по-голяма отстъпка')

    const multiShort = readStatus({
      ...makeInput('settled'),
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
    expect(multiShort.addMissing).toEqual([
      { receiptId: 'r1', missingCents: 750, number: 1 },
      { receiptId: 'r2', missingCents: 690, number: 2 },
    ])
  })
})
