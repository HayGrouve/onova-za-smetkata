// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { ClaimLine } from './claim-line.tsx'
import { SeatsProvider } from './seats.tsx'
import type { ClaimGroup } from '../../../shared/claim-groups.ts'

const people = ['Ани', 'Боби', 'Веско', 'Гери', 'Деси', 'Емо'].map(
  (name, sortOrder) => ({ _id: name, name, sortOrder }),
)

function beer(quantity: number): ClaimGroup {
  return {
    key: 'beer',
    name: 'Бира',
    unitPriceCents: 300,
    sortOrder: 0,
    itemIds: ['beer'],
    units: Array.from({ length: quantity }, (_, unitIndex) => ({
      itemId: 'beer',
      unitIndex,
    })),
  }
}

/** Who is on each Unit → what the line's button says, whole. */
function lineSays(
  holders: string[][],
  props: Partial<ComponentProps<typeof ClaimLine>>,
) {
  render(
    <SeatsProvider participants={people} hostParticipantId="Деси">
      <ul>
        <ClaimLine
          group={beer(holders.length)}
          membersOf={(unit) => holders[unit.unitIndex] ?? []}
          mode="claim"
          onTap={() => undefined}
          {...props}
        />
      </ul>
    </SeatsProvider>,
  )
  return screen
    .getByRole('button', { name: /Бира, .* за бройка/ })
    .getAttribute('aria-label')
    ?.replace(/\s/g, ' ')
}

const guest = { tapLabel: 'Мое', highlightIds: ['Ани'], countIds: ['Ани'] }
const START = 'Бира, 3,00 € за бройка, свободни'

afterEach(cleanup)

describe('who a line’s button says has its Units', () => {
  it('a Guest hears the others by name, each once, and their own as a count', () => {
    expect(lineSays([['Ани'], ['Боби'], ['Боби', 'Ани'], []], guest)).toBe(
      `Мое: ${START} 1 от 4, твои 2, взето и от Боби`,
    )
  })

  it('a line only this phone or nobody is on names no one', () => {
    expect(lineSays([['Ани'], []], guest)).toBe(`Мое: ${START} 1 от 2, твои 1`)
    cleanup()
    expect(lineSays([[], []], guest)).toBe(`Мое: ${START} 2 от 2`)
  })

  it('a line with many people names a few and counts the rest', () => {
    expect(
      lineSays([['Боби', 'Веско', 'Гери', 'Деси', 'Емо'], []], guest),
    ).toBe(`Мое: ${START} 1 от 2, взето от Боби, Веско, Гери и още 2`)
  })

  it('marking for a Covered seat names this phone’s other seat', () => {
    expect(
      lineSays([['Ани'], ['Боби']], {
        tapLabel: 'Мое',
        highlightIds: ['Ани', 'Боби'],
        countIds: ['Боби'],
      }),
    ).toBe(`Мое: ${START} 0 от 2, твои 1, взето и от Ани`)
  })

  it('a final bill still says who had what', () => {
    expect(
      lineSays([['Ани'], ['Боби']], {
        ...guest,
        mode: 'readonly',
        tapLabel: undefined,
      }),
    ).toBe(`${START} 0 от 2, твои 1, взето и от Боби`)
  })

  it('the Host hears everyone, and the picked seat by name, not as „твои“', () => {
    const holders = [['Ани'], ['Ани'], ['Боби'], []]
    expect(lineSays(holders, { mode: 'inspect' })).toBe(
      `${START} 1 от 4, взето от Ани, Боби`,
    )
    cleanup()
    expect(lineSays(holders, { mode: 'paint', highlightIds: ['Ани'] })).toBe(
      `${START} 1 от 4, за Ани 2, взето и от Боби`,
    )
  })
})
