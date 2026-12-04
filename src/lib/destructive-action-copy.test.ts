import { describe, expect, it } from 'vitest'
import { getEvenSplitCopy } from './destructive-action-copy.ts'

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
      '3 свободни бройки за 13,00 € (14,30 € с бакшиша) се делят между теб и Вики, по около 7,15 €. Ани, Боби и Мария вече платиха и не влизат.',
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
      '1 свободна бройка за 3,00 € отива при Вики. Мария прати превод и не влиза.',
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
    expect(copy.description).toBe(
      'Всички гости платиха. Свободните бройки остават за теб: 2 бр. за 6,00 € (6,60 € с бакшиша).',
    )
  })

  it('says so when everyone already paid and will owe more', () => {
    expect(
      getEvenSplitCopy({
        freeUnits: 2,
        foodAmount: '6,00 €',
        withTipAmount: '6,60 €',
        eachAmount: '3,30 €',
        includedNames: ['Ани', 'Боби'],
        everyonePaid: true,
      }).description,
    ).toContain('Всички вече платиха, така че ще дължат още.')
  })
})
