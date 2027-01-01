import { expect, it } from 'vitest'
import {
  TABLE_DOCK_COPY as C,
  cutName,
  getCloseCopy,
} from './table-dock-copy.ts'
import type { CloseRow } from './table-dock-copy.ts'

it('keeps the dock short however many and however long the names are', () => {
  expect(C.who(['Мария'], [])).toBe('Мария плати.')
  expect(C.who(['Мария', 'Петър'], ['Иван'])).toBe(
    'Мария и Петър платиха. Иван още нищо не взе.',
  )
  expect(
    C.who(
      ['Александрина Константинова-Димитрова', 'Константин Александровски'],
      ['Иван', 'Гери', 'Ники', 'Ани'],
    ),
  ).toBe('2 души платиха. Още нищо не взеха: Иван, Гери и още 2.')
  expect(
    C.who(
      ['Александрина Петрова', 'Константин Александровски'],
      ['Десислава Михайлова', 'Владимир Стоичков', 'Ани'],
    ),
  ).toBe('2 души платиха. Още нищо не взеха: Десислава Мих… и още 2.')
  expect(
    C.who(
      ['Александрина Петрова'],
      ['Десислава Михайлова', 'Владимир Стоичков', 'Ани'],
    ),
  ).toBe('Александрина… плати. Още нищо не взеха: Десислава Мих… и още 2.')
  expect(
    C.who(
      ['Александрина Петрова'],
      ['Константин Димитров', 'Десислава Михайлова'],
    ),
  ).toBe('Александрина… плати. Още нищо не взеха: Константин Ди… и още 1.')
  expect(C.owes(['Петър'], '7,08 €')).toBe('Чакаме Петър, 7,08 €')
  expect(C.owes(['Ани', 'Боби', 'Вики', 'Гого', 'Деси'], '40,00 €')).toBe(
    'Чакаме Ани, Боби и още 3: 40,00 €',
  )
  const back = (name: string, cents: number) => ({ name, cents })
  expect(
    C.giveBack([
      back('Александрина-Виктория Константинова', 2284),
      back('Максимилиан Христов', 873),
    ]).replace(/\s/g, ' '),
  ).toBe('Да върнеш 22,84 € на Александрина…, 8,73 € на Максимилиан Х…')
  expect(
    C.giveBack(
      ['Мария', 'Петър', 'Иван', 'Деси'].map((name) => back(name, 500)),
    ).replace(/\s/g, ' '),
  ).toBe('Да върнеш 20,00 € на Мария, Петър и още 2')
  // Two people with one name are still told apart.
  expect(cutName('Александрина Иванова (2)')).toBe('Александрина… (2)')
})

it('counts lines as lines, never as more Units', () => {
  const line = (name: string, free = 1) => ({ name, free })
  expect(C.left(3, '12,80 €', [line('Снежанка'), line('Бира', 2)])).toBe(
    'Остават 3 бройки за 12,80 €: Снежанка, 2 × Бира',
  )
  expect(
    C.left(
      5,
      '20,00 €',
      ['А', 'Б', 'В', 'Г', 'Д'].map((n) => line(n)),
    ),
  ).toBe('Остават 5 бройки за 20,00 €: А, Б и още 3 реда')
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
