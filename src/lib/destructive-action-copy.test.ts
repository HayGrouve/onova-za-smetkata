import { describe, expect, it } from 'vitest'
import { getEvenSplitCopy } from './destructive-action-copy.ts'

describe('getEvenSplitCopy', () => {
  it('speaks to the Host and names who is left out', () => {
    expect(
      getEvenSplitCopy({
        freeUnits: 4,
        freeAmount: '15,00 €',
        eachAmount: '5,00 €',
        includedNames: ['теб', 'Боби', 'Мария'],
        paidNames: ['Ани'],
      }).description,
    ).toBe(
      '4 свободни бройки (15,00 €) се делят между теб, Боби и Мария, по около 5,00 €. Ани вече плати и не влиза. Вече отбелязаните бройки остават както са.',
    )
  })

  it('names one person who gets everything', () => {
    expect(
      getEvenSplitCopy({
        freeUnits: 1,
        freeAmount: '3,30 €',
        eachAmount: '3,30 €',
        includedNames: ['теб'],
        paidNames: ['Ани', 'Боби'],
        sentNames: ['Мария'],
      }).description,
    ).toBe(
      '1 свободна бройка (3,30 €) отива при теб. Ани и Боби вече платиха и не влизат. Мария прати превод и не влиза. Вече отбелязаните бройки остават както са.',
    )
  })

  it('says so when everyone already paid and will owe more', () => {
    expect(
      getEvenSplitCopy({
        freeUnits: 2,
        freeAmount: '6,60 €',
        eachAmount: '3,30 €',
        includedNames: ['Ани', 'Боби'],
        everyonePaid: true,
      }).description,
    ).toContain('Всички вече платиха, така че ще дължат още.')
  })
})
