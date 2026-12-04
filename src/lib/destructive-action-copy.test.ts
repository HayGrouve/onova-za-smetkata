import { describe, expect, it } from 'vitest'
import {
  getCloseBlockedCopy,
  getEvenSplitCopy,
} from './destructive-action-copy.ts'

describe('getEvenSplitCopy', () => {
  it('matches the bar, adds the tip and names who is left out', () => {
    expect(
      getEvenSplitCopy({
        freeUnits: 3,
        foodAmount: '13,00 €',
        withTipAmount: '14,30 €',
        eachAmount: '7,15 €',
        includedNames: ['теб', 'Вики'],
        paidNames: ['Ани', 'Боби', 'Мария'],
      }).description,
    ).toBe(
      '3 ничии бройки за 13,00 € (14,30 € с бакшиша) се делят между теб и Вики, около 7,15 € на човек. Ани, Боби и Мария вече платиха и не участват.',
    )
  })

  it('leaves the tip out when there is none', () => {
    expect(
      getEvenSplitCopy({
        freeUnits: 1,
        foodAmount: '3,00 €',
        withTipAmount: '3,00 €',
        eachAmount: '3,00 €',
        includedNames: ['Вики'],
        sentNames: ['Мария'],
      }).description,
    ).toBe(
      '1 ничия бройка за 3,00 € отива при Вики. Мария прати превод и не участва.',
    )
  })

  it('says plainly when every Guest paid and the Host keeps the rest', () => {
    const copy = getEvenSplitCopy({
      freeUnits: 2,
      foodAmount: '6,00 €',
      withTipAmount: '6,60 €',
      eachAmount: '6,60 €',
      includedNames: ['теб'],
      paidNames: ['Ани', 'Боби'],
      onlyHostLeft: true,
    })
    expect(copy.title).toBe('Ничиите бройки остават за теб?')
    expect(copy.confirmLabel).toBe('Вземи ги')
    expect(copy.description).toBe(
      'Всички гости платиха. 2 бр. за 6,00 € (6,60 € с бакшиша).',
    )
  })

  it('does not call a Sent transfer paid', () => {
    const base = {
      freeUnits: 1,
      foodAmount: '3,00 €',
      onlyHostLeft: true,
      includedNames: ['теб'],
    }
    expect(
      getEvenSplitCopy({ ...base, paidNames: ['Ани'], sentNames: ['Вики'] })
        .description,
    ).toBe('Всички гости платиха или пратиха превод. 1 бр. за 3,00 €.')
    expect(getEvenSplitCopy({ ...base, sentNames: ['Вики'] }).description).toBe(
      'Всички гости пратиха превод. 1 бр. за 3,00 €.',
    )
  })

  it('speaks of one free Unit in the singular', () => {
    const copy = getEvenSplitCopy({
      freeUnits: 1,
      foodAmount: '2,00 €',
      includedNames: ['теб'],
      paidNames: ['Ани'],
      onlyHostLeft: true,
    })
    expect(copy).toMatchObject({
      title: 'Ничията бройка остава за теб?',
      confirmLabel: 'Вземи я',
    })
  })
})

describe('getCloseBlockedCopy', () => {
  it('names who gets money back and has one button', () => {
    expect(
      getCloseBlockedCopy({
        giveBack: {
          text: 'Първо върни 8,80 € на Ани и 3,30 € на Боби.',
          names: ['Ани', 'Боби'],
        },
      }),
    ).toMatchObject({
      title: 'Още не можеш да приключиш',
      reasons: [
        'Първо върни 8,80 € на Ани и 3,30 € на Боби. Натисни „Върнах ги“ на листчетата им.',
      ],
      confirmLabel: 'Разбрах',
      cancelLabel: null,
    })
  })

  it('gives one reason per line, naming the one slip', () => {
    expect(
      getCloseBlockedCopy({
        open: [
          '4 бройки са ничии. Раздели ги в „На масата“.',
          'Мария дължи 3,30 €.',
        ],
        giveBack: { text: 'Първо върни 3,30 € на Боби.', names: ['Боби'] },
      }).reasons,
    ).toEqual([
      '4 бройки са ничии. Раздели ги в „На масата“.',
      'Мария дължи 3,30 €.',
      'Първо върни 3,30 € на Боби. Натисни „Върнах ги“ на листчето на Боби.',
    ])
  })
})
