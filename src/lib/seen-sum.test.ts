import { describe, expect, it } from 'vitest'
import {
  createSeenSums,
  numberBefore,
  seenParts,
  sumBefore,
  unitsSeen,
} from './seen-sum.ts'

const row = (itemId: string, unitIndex: number, participantId: string) => ({
  itemId,
  unitIndex,
  participantId,
})

describe('sumBefore', () => {
  const beer = [row('beer', 0, 'ani'), row('beer', 1, 'bobi')]
  const seen = { units: unitsSeen(beer, ['ani']), cents: 350 }
  const now = (rows: typeof beer, cents: number) => ({
    units: unitsSeen(rows, ['ani']),
    cents,
  })

  it('tells the old sum when the same Units cost something else', () => {
    expect(sumBefore(seen, now(beer, 410))).toBe(350)
    // What the others take moves nothing of this phone's.
    expect(sumBefore(seen, now([row('beer', 2, 'viki'), ...beer], 410))).toBe(
      350,
    )
    expect(sumBefore(seen, now(beer, 350))).toBeNull()
    expect(sumBefore(null, now(beer, 410))).toBeNull()
  })

  it('says nothing when a Unit was taken, given back or shared', () => {
    expect(
      sumBefore(seen, now([...beer, row('soup', 0, 'ani')], 700)),
    ).toBeNull()
    expect(
      sumBefore(seen, now([...beer, row('beer', 0, 'viki')], 175)),
    ).toBeNull()
  })
})

it('remembers the last few bills and survives junk in storage', () => {
  let raw: string | null = '{"broken'
  const sums = createSeenSums({
    read: () => raw,
    write: (next) => {
      raw = next
    },
  })
  expect(sums.read('b0')).toBeNull()
  for (let bill = 0; bill < 8; bill++) {
    sums.write(`b${bill}`, { units: 'u', cents: bill })
  }
  expect(sums.read('b0')).toBeNull()
  expect(sums.read('b7')).toEqual({ units: 'u', cents: 7 })
})

describe('the big number with other people in it', () => {
  it('a price moved on a picked person is news; picking or dropping one is not', () => {
    const alone = { mine: 300 }
    const withAni = { mine: 300, ani: 200 }
    let seen = seenParts(alone, withAni)
    expect(numberBefore(seen, withAni, 500)).toBeNull()
    expect(numberBefore(seen, { mine: 300, ani: 250 }, 550)).toBe(500)
    // Dropped with her new price, and picked again: back to no news.
    seen = seenParts(seen, alone)
    expect(numberBefore(seen, alone, 300)).toBeNull()
    const again = { mine: 300, ani: 250 }
    expect(numberBefore(seenParts(seen, again), again, 550)).toBeNull()
  })

  it('money that came in is no news; a price moved after it is', () => {
    const seen = { mine: 1921 }
    // A friend's 17,31 € confirmed: 1,90 € left of the same Share.
    expect(numberBefore(seen, { mine: 1921 }, 190)).toBeNull()
    expect(numberBefore(seen, { mine: 1971 }, 240)).toBe(190)
    // All paid, then dearer: there was nothing to pay before.
    expect(numberBefore(seen, { mine: 1971 }, 50)).toBe(0)
  })
})
