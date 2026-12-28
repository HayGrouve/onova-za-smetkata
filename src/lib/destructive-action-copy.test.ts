import { describe, expect, it } from 'vitest'
import {
  CLOSE_BLOCKED_COPY,
  CLOSE_WITH_MONEY_BACK_COPY,
  EVEN_SPLIT_COPY,
  getCloseBlockedCopy,
  getCloseWithMoneyBackCopy,
  getEvenSplitCopy,
} from './destructive-action-copy.ts'

describe('getEvenSplitCopy', () => {
  const split = {
    freeUnits: 3,
    foodAmount: '13,00 €',
    extrasText: 'с бакшиша',
    withExtrasAmount: '14,30 €',
    eachAmount: '7,15 €',
    includedNames: ['теб', 'Вики'],
  }

  it('leads with what each gets, then among whom and who paid', () => {
    const copy = getEvenSplitCopy({
      ...split,
      paidNames: ['Ани', 'Боби', 'Мария'],
    })
    expect(copy.title).toBe(EVEN_SPLIT_COPY.splitTitle.many)
    expect(copy.lead).toBe('По около 7,15 € на човек')
    expect(copy.reasons).toEqual([
      '3 ничии бройки между теб и Вики.',
      'Ани, Боби и Мария вече платиха.',
    ])
  })

  it('names a Sent transfer and who already gave for a seat in the split', () => {
    const copy = getEvenSplitCopy({
      ...split,
      includedNames: ['теб', 'Мария', 'Вики'],
      paidNames: ['Ани'],
      sentNames: ['Деси'],
      alreadyGave: [
        EVEN_SPLIT_COPY.alreadyGave('Боби', '3,30 €', 'Мария', '4,40 €'),
      ],
    })
    expect(copy.reasons).toEqual([
      '3 ничии бройки между теб, Мария и Вики.',
      'Ани вече плати, Деси чака потвърждение.',
      'Боби вече даде 3,30 € за Мария. Мария доплаща около 4,40 €.',
    ])
  })

  it('says when the overpay already covers the seat’s part', () => {
    expect(EVEN_SPLIT_COPY.alreadyGave('Боби', '9,00 €', 'Мария', null)).toBe(
      'Боби вече даде 9,00 € за Мария. Мария не доплаща нищо.',
    )
  })

  it('gives it all to the one seat in the split', () => {
    const copy = getEvenSplitCopy({
      freeUnits: 1,
      foodAmount: '3,00 €',
      extrasText: 'с бакшиша',
      withExtrasAmount: '3,30 €',
      includedNames: ['Вики'],
      sentNames: ['Мария'],
    })
    expect(copy.title).toBe(EVEN_SPLIT_COPY.splitTitle.one)
    expect(copy.lead).toBe('3,30 € за Вики')
    expect(copy.reasons).toEqual([
      '1 ничия бройка отива при Вики.',
      'Мария чака потвърждение.',
    ])
  })

  it('counts one and several the right way', () => {
    expect(EVEN_SPLIT_COPY.units(1)).not.toBe(
      EVEN_SPLIT_COPY.units(2).replace('2', '1'),
    )
    expect(EVEN_SPLIT_COPY.leftOut.paid(['Ани'])).not.toBe(
      EVEN_SPLIT_COPY.leftOut.paid(['Ани', 'Боби']).replace(' и Боби', ''),
    )
  })

  it('every Guest paid: the Host keeps the free Units, plural or singular', () => {
    const base = {
      foodAmount: '6,00 €',
      includedNames: ['теб'],
      paidNames: ['Ани', 'Боби'],
      onlyHostLeft: true,
    }
    expect(getEvenSplitCopy({ ...base, freeUnits: 2 })).toMatchObject(
      EVEN_SPLIT_COPY.hostKeeps.many,
    )
    expect(getEvenSplitCopy({ ...base, freeUnits: 1 })).toMatchObject(
      EVEN_SPLIT_COPY.hostKeeps.one,
    )
    expect(getEvenSplitCopy({ ...base, freeUnits: 1 }).description).toMatch(
      new RegExp(`^${EVEN_SPLIT_COPY.guestsDone.paid}`),
    )
  })

  it('names the one free Unit instead of counting it', () => {
    const base = {
      freeUnits: 1,
      foodAmount: '2,00 €',
      extrasText: 'с бакшиша',
      withExtrasAmount: '2,20 €',
      includedNames: ['теб'],
      freeUnitName: 'Салата',
    }
    const kept = getEvenSplitCopy({ ...base, onlyHostLeft: true }).description
    expect(kept).toContain(
      `Салата, 2,00 € ${EVEN_SPLIT_COPY.withExtras('2,20 €', 'с бакшиша')}`,
    )
    expect(kept).not.toContain('1 бр')
    const split1 = getEvenSplitCopy({
      ...base,
      includedNames: ['теб', 'Ани'],
      eachAmount: '1,10 €',
    })
    expect(split1.reasons?.[0]).toBe('Салата между теб и Ани.')
    // Several Units are counted, whatever name comes in.
    expect(
      getEvenSplitCopy({ ...base, freeUnits: 2, includedNames: ['теб', 'Ани'] })
        .reasons?.[0],
    ).not.toContain('Салата')
  })

  it('never leaves „за теб?“ on a line of its own', () => {
    for (const { title } of Object.values(EVEN_SPLIT_COPY.hostKeeps)) {
      expect(title).toMatch(/\u00a0за\u00a0теб\?$/)
    }
  })

  it('does not call a Sent transfer paid', () => {
    const base = {
      freeUnits: 1,
      foodAmount: '3,00 €',
      onlyHostLeft: true,
      includedNames: ['теб'],
    }
    const description = (paidNames: string[], sentNames: string[]) =>
      getEvenSplitCopy({ ...base, paidNames, sentNames }).description
    expect(description(['Ани'], ['Вики'])).toMatch(
      new RegExp(`^${EVEN_SPLIT_COPY.guestsDone.paidOrSent}`),
    )
    expect(description([], ['Вики'])).toMatch(
      new RegExp(`^${EVEN_SPLIT_COPY.guestsDone.sent}`),
    )
  })
})

describe('getCloseBlockedCopy', () => {
  it('points to „Потвърди“ below when transfers wait', () => {
    const one = getCloseBlockedCopy({
      open: [CLOSE_BLOCKED_COPY.waits('Вики')],
      waiting: 1,
    })
    expect(one.reasons).toEqual([
      'Вики чака твоето потвърждение.',
      'Потвърди плащането долу.',
    ])
    expect(
      getCloseBlockedCopy({ open: ['x', 'y'], waiting: 2 }).reasons,
    ).toEqual(['x', 'y', 'Потвърди плащанията долу.'])
    expect(getCloseBlockedCopy({ open: ['x'] }).reasons).toEqual(['x'])
  })

  it('has one button that only closes, unless it leads to the fix', () => {
    const copy = getCloseBlockedCopy({ open: ['x'] })
    expect(copy).toMatchObject({
      title: CLOSE_BLOCKED_COPY.title,
      confirmLabel: CLOSE_BLOCKED_COPY.understood,
      cancelLabel: null,
    })
    // „Покажи“ goes elsewhere: a plain close stays beside it.
    expect(
      getCloseBlockedCopy({ open: ['x'], leadsToFix: true }),
    ).toMatchObject({
      confirmLabel: CLOSE_BLOCKED_COPY.show,
      cancelLabel: CLOSE_BLOCKED_COPY.close,
    })
  })

  it('keeps the reasons in order, free Units first', () => {
    const reasons = getCloseBlockedCopy({
      open: [CLOSE_BLOCKED_COPY.freeUnits(4), 'Мария дължи 3,30 €.'],
    }).reasons!
    expect(reasons).toEqual([
      CLOSE_BLOCKED_COPY.freeUnits(4),
      'Мария дължи 3,30 €.',
    ])
  })

  it('counts one free Unit apart from several', () => {
    expect(CLOSE_BLOCKED_COPY.freeUnits(1)).not.toContain('1 бройки')
    expect(CLOSE_BLOCKED_COPY.freeUnits(4)).toContain('4')
    expect(CLOSE_BLOCKED_COPY.freeUnits(1)).not.toBe(
      CLOSE_BLOCKED_COPY.freeUnits(4).replace('4', '1'),
    )
  })
})

describe('getCloseWithMoneyBackCopy', () => {
  it('asks once: show the money, or close anyway', () => {
    const copy = getCloseWithMoneyBackCopy({
      text: '8,80 € на Ани, 3,30 € на Боби',
      names: ['Ани', 'Боби'],
    })
    expect(copy).toMatchObject({
      title: CLOSE_WITH_MONEY_BACK_COPY.title,
      confirmLabel: CLOSE_WITH_MONEY_BACK_COPY.show,
      secondaryLabel: CLOSE_WITH_MONEY_BACK_COPY.closeAnyway,
      cancelLabel: null,
    })
    expect(copy.reasons?.[0]).toBe(
      CLOSE_WITH_MONEY_BACK_COPY.toGiveBack('8,80 € на Ани, 3,30 € на Боби'),
    )
    expect(copy.reasons?.[0]).toContain('3,30 € на Боби')
  })
})
