import { expect, it } from 'vitest'
import { TABLE_DOCK_COPY as C, getCloseCopy } from './table-dock-copy.ts'
import type { CloseRow } from './table-dock-copy.ts'

it('keeps the dock short however many people and lines there are', () => {
  expect(C.paid(['Мария'])).toBe('Мария плати.')
  expect(C.paid(['Мария', 'Петър'])).toBe('Мария и Петър платиха.')
  expect(C.owes(['Ани', 'Боби', 'Вики', 'Гого', 'Деси'], '40,00 €')).toBe(
    'Чакаме Ани, Боби и още 3, 40,00 €',
  )
  expect(
    C.leftLines([
      { name: 'Снежанка', free: 1 },
      { name: 'Бира', free: 2 },
    ]),
  ).toBe('Снежанка, 2 × Бира')
})

it('asks before closing with who paid what, and never calls empty seats paid', () => {
  const row = (id: string, rest: Partial<CloseRow>): CloseRow => ({
    id,
    label: id,
    status: 'paid',
    units: 1,
    paidCents: 0,
    paidByLabel: null,
    owedCents: 0,
    ...rest,
  })
  const { rows } = getCloseCopy([
    row('Цвети', { status: 'host', owedCents: 2010 }),
    row('Мария', { paidCents: 2840 }),
    row('Петър', { paidCents: 700, paidByLabel: 'Мария' }),
    row('Иван', { status: 'empty', units: 0 }),
  ])
  const shown = rows?.map(({ label, value }) =>
    `${label}: ${value}`.replaceAll('\u00a0', ' '),
  )
  expect(shown).toEqual([
    'Мария: платени 28,40 €',
    'Петър: платено от Мария 7,00 €',
    'Иван: нищо не взе',
    'Ти: 20,10 €',
  ])
})
