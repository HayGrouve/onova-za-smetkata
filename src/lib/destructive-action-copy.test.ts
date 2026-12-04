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
      '3 свободни бройки за 13,00 € (14,30 € с бакшиша) се делят между теб и Вики, около 7,15 € на човек. Ани, Боби и Мария вече платиха и не участват.',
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
      '1 свободна бройка за 3,00 € отива при Вики. Мария прати превод и не участва.',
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
    expect(copy.title).toBe('Свободните бройки остават за теб?')
    expect(copy.confirmLabel).toBe('Вземи ги')
    expect(copy.description).toBe(
      'Всички гости платиха. 2 бр. за 6,00 € (6,60 € с бакшиша).',
    )
  })
})

describe('getCloseBlockedCopy', () => {
  it('names who gets money back and has one button', () => {
    expect(
      getCloseBlockedCopy({
        giveBack: 'Първо върни 8,80 € на Ани и 3,30 € на Боби.',
      }),
    ).toMatchObject({
      title: 'Още не можеш да приключиш',
      description:
        'Първо върни 8,80 € на Ани и 3,30 € на Боби. Натисни „Върнах ги“ на листчето им.',
      confirmLabel: 'Разбрах',
      cancelLabel: null,
    })
  })

  it('says who still owes before the money to give back', () => {
    expect(
      getCloseBlockedCopy({
        open: ['Мария дължи 3,30 €.'],
        giveBack: 'Първо върни 3,30 € на Боби.',
      }).description,
    ).toBe(
      'Мария дължи 3,30 €. Първо върни 3,30 € на Боби. Натисни „Върнах ги“ на листчето им.',
    )
  })
})
