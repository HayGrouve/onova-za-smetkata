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
  const label = screen
    .getByRole('button', { name: /Бира, .* за бройка/ })
    .getAttribute('aria-label')
    ?.replace(/\s/g, ' ')
  cleanup()
  return label
}

const guest = { tapLabel: 'Мое', highlightIds: ['Ани'], countIds: ['Ани'] }
const START = 'Бира, 3,00 € за бройка, свободни'

afterEach(cleanup)

describe('ClaimLine aria summary', () => {
  it('announces Guest own counts, others by name (once), covered seats, and readonly final bills', () => {
    expect(lineSays([['Ани'], ['Боби'], ['Боби', 'Ани'], []], guest)).toBe(
      `Мое: ${START} 1 от 4, твои 2, взето и от Боби`,
    )
    expect(lineSays([['Ани'], []], guest)).toBe(`Мое: ${START} 1 от 2, твои 1`)
    expect(lineSays([[], []], guest)).toBe(`Мое: ${START} 2 от 2`)
    expect(
      lineSays([['Ани'], ['Боби']], {
        tapLabel: 'Мое',
        highlightIds: ['Ани', 'Боби'],
        countIds: ['Боби'],
      }),
    ).toBe(`Мое: ${START} 0 от 2, твои 1, взето и от Ани`)
    // Marking for somebody else: it says whose Units it counts.
    expect(
      lineSays([['Ани'], ['Боби']], {
        tapLabel: 'За Боби',
        highlightIds: ['Ани', 'Боби'],
        countIds: ['Боби'],
        countFor: 'Боби',
      }),
    ).toBe(`За Боби: ${START} 0 от 2, за Боби 1, взето и от Ани`)
    expect(
      lineSays([['Ани'], ['Боби']], {
        ...guest,
        mode: 'readonly',
        tapLabel: undefined,
      }),
    ).toBe(`${START} 0 от 2, твои 1, взето и от Боби`)
  })

  it('truncates long holder lists and distinguishes Host inspect vs paint modes without „твои“', () => {
    expect(
      lineSays([['Боби', 'Веско', 'Гери', 'Деси', 'Емо'], []], guest),
    ).toBe(`Мое: ${START} 1 от 2, взето от Боби, Веско, Гери и още 2`)

    const holders = [['Ани'], ['Ани'], ['Боби'], []]
    expect(lineSays(holders, { mode: 'inspect' })).toBe(
      `${START} 1 от 4, взето от Ани, Боби`,
    )
    expect(lineSays(holders, { mode: 'paint', highlightIds: ['Ани'] })).toBe(
      `${START} 1 от 4, за Ани 2, взето и от Боби`,
    )
  })
})
