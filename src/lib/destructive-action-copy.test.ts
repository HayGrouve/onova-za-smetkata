import { describe, expect, it } from 'vitest'
import {
  CLOSE_BLOCKED_COPY,
  EVEN_SPLIT_COPY,
  getCloseBlockedCopy,
  getEvenSplitCopy,
} from './destructive-action-copy.ts'

describe('getEvenSplitCopy', () => {
  const split = {
    freeUnits: 3,
    foodAmount: '13,00 €',
    withTipAmount: '14,30 €',
    eachAmount: '7,15 €',
    includedNames: ['теб', 'Вики'],
  }

  it('splits among the included seats and leaves out who paid', () => {
    const copy = getEvenSplitCopy({
      ...split,
      paidNames: ['Ани', 'Боби', 'Мария'],
    })
    expect(copy.title).toBe(EVEN_SPLIT_COPY.splitTitle.many)
    expect(copy.description).toContain(EVEN_SPLIT_COPY.units(3))
    expect(copy.description).toContain(EVEN_SPLIT_COPY.withTip('14,30 €'))
    expect(copy.description).toContain('7,15 €')
    expect(copy.description).toContain(
      EVEN_SPLIT_COPY.leftOut.paid(['Ани', 'Боби', 'Мария']),
    )
    expect(copy.description).not.toContain(
      EVEN_SPLIT_COPY.leftOut.sent(['Ани', 'Боби', 'Мария']),
    )
  })

  it('leaves the tip out when there is none, and names a Sent transfer', () => {
    const copy = getEvenSplitCopy({
      freeUnits: 1,
      foodAmount: '3,00 €',
      withTipAmount: '3,00 €',
      includedNames: ['Вики'],
      sentNames: ['Мария'],
    })
    expect(copy.title).toBe(EVEN_SPLIT_COPY.splitTitle.one)
    expect(copy.description).toContain(EVEN_SPLIT_COPY.units(1))
    expect(copy.description).not.toContain(EVEN_SPLIT_COPY.withTip('3,00 €'))
    expect(copy.description).toContain(EVEN_SPLIT_COPY.leftOut.sent(['Мария']))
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
  it('has one button that only closes, unless it leads to the fix', () => {
    const copy = getCloseBlockedCopy({ open: ['x'] })
    expect(copy).toMatchObject({
      title: CLOSE_BLOCKED_COPY.title,
      confirmLabel: CLOSE_BLOCKED_COPY.understood,
      cancelLabel: null,
    })
    expect(
      getCloseBlockedCopy({ open: ['x'], leadsToFix: true }).confirmLabel,
    ).toBe(CLOSE_BLOCKED_COPY.show)
  })

  it('keeps the reasons in order, money to give back last', () => {
    const reasons = getCloseBlockedCopy({
      open: [CLOSE_BLOCKED_COPY.freeUnits(4), 'Мария дължи 3,30 €.'],
      giveBack: { text: 'Първо върни 3,30 € на Боби.', names: ['Боби'] },
    }).reasons!
    expect(reasons).toHaveLength(3)
    expect(reasons[0]).toBe(CLOSE_BLOCKED_COPY.freeUnits(4))
    expect(reasons[2]).toContain('Първо върни 3,30 € на Боби.')
  })

  it('names the one slip, or points at several', () => {
    const last = (names: string[]) =>
      getCloseBlockedCopy({ giveBack: { text: 'T.', names } }).reasons?.at(-1)
    expect(last(['Боби'])).toBe(
      `T. ${CLOSE_BLOCKED_COPY.giveBackWhere(['Боби'])}`,
    )
    expect(last(['Ани', 'Боби'])).toBe(
      `T. ${CLOSE_BLOCKED_COPY.giveBackWhere(['Ани', 'Боби'])}`,
    )
    expect(CLOSE_BLOCKED_COPY.giveBackWhere(['Боби'])).toContain('Боби')
    expect(CLOSE_BLOCKED_COPY.giveBackWhere(['Ани', 'Боби'])).not.toContain(
      'Ани',
    )
  })

  it('counts one free Unit apart from several', () => {
    expect(CLOSE_BLOCKED_COPY.freeUnits(1)).not.toContain('1 бройки')
    expect(CLOSE_BLOCKED_COPY.freeUnits(4)).toContain('4')
    expect(CLOSE_BLOCKED_COPY.freeUnits(1)).not.toBe(
      CLOSE_BLOCKED_COPY.freeUnits(4).replace('4', '1'),
    )
  })
})
