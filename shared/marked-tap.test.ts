import { describe, expect, it } from 'vitest'
import { tapOnArrival } from './marked-tap'
import type { TapSeat } from './marked-tap'

/** marked, by hand, and what the seat owes now (below zero: overpaid). */
type Row = number[]

const seat = ([marked, byHand, balance]: Row, index: number): TapSeat => ({
  id: String(index),
  marked,
  byHand,
  balance,
})
const arrive = (rows: Row[], sinceTap: boolean) => {
  const { ask, ...rest } = tapOnArrival(rows.map(seat), sinceTap)
  return { ask: [...ask.values()], ...rest }
}
const sum = (cents: number[]) => cents.reduce((a, b) => a + b, 0)
const numbers = (text: string) => text.trim().split(' ').map(Number)
const people = (text: string) => text.split('|').map(numbers)

/** A beer is 3. Each seat is a `Row`: Ани, who taps, then Боби, then Вики. */
type Case = [what: string, seats: string, ask: string, known: number]

describe('a marked payment when it arrives', () => {
  it.each<Case>([
    ['nothing happened', '3 0 3', '3', 0],
    ['she took more since', '3 0 6', '3', 0],
    ['it got cheaper', '3 0 2', '2', 0],
    ['she gave it back', '3 0 0', '0', 0],
    ['his line moved to her', '3 0 6 | 3 0 0', '6 0', 0],
    ['his line moved to her, who had nothing', '0 0 3 | 3 0 0', '3 0', 0],
    ['her line moved to him', '3 0 0 | 3 0 6', '0 6', 0],
    // By hand after the tap is the same money.
    ['all by hand', '3 3 0', '0', 3],
    ['all by hand, and she took more', '3 3 3', '0', 3],
    ['a part by hand', '3 1 5', '2', 1],
    ['his by hand', '3 0 3 | 3 3 0', '3 0', 3],
    ['his by hand, and she took more', '3 0 6 | 3 3 0', '3 0', 3],
    ['hers by hand, and he gave his back', '3 3 0 | 3 0 0', '0 0', 3],
    // A payer who owed nothing is one of its people too.
    ['his line moved to her, by hand there', '0 3 0 | 3 0 0', '0 0', 3],
    ['the same, and she took more', '0 3 3 | 3 0 0', '0 0', 3],
    ['a beer of her own, by hand', '0 3 0 | 3 0 3', '0 3', 3],
    ['two of his by hand, hers still owed', '3 0 3 | 3 6 0', '3 0', 6],
    // The line went back after the Host had the money on the other seat.
    ['there and back, by hand between', '3 0 3 | 3 6 -3', '0 0', 6],
    ['the same with nothing of her own', '0 3 -3 | 3 0 3', '0 0', 3],
    ['a part of it there and back', '3 0 3 | 3 6 -1', '2 0', 6],
    ['two there, one back', '0 6 -3 | 3 0 0 | 3 0 3', '0 0 0', 6],
    ['the same, and she took more', '0 6 0 | 3 0 0 | 3 0 3', '0 0 3', 6],
    ['there, by hand, and gone for good', '3 3 -3 | 3 0 3', '0 3', 3],
    // Money on a seat from before the tap is none of it.
    ['an old overpay beside a new beer', '0 0 -3 | 3 6 0 | 3 0 3', '0 0 3', 6],
    // The mark of a seat that left is gone; the phone still counts it.
    ['more by hand than is left marked', '3 6 0', '0', 6],
  ])('%s', (_, seats, asks, knownCents) => {
    const rows = people(seats)
    const ask = numbers(asks)
    const whole = sum(ask) + knownCents >= sum(rows.map(([marked]) => marked))
    expect(arrive(rows, true)).toEqual({ ask, knownCents, whole })
  })

  it.each<Case>([
    ['by hand, and she owes as much again', '3 3 3', '3', 0],
    ['by hand, and nothing owed', '3 3 0', '0', 3],
    ['his by hand, and she took more', '3 0 6 | 3 3 0', '3 0', 0],
    [
      'hers by hand, marked with nothing; he gave his back',
      '0 3 0 | 3 0 0',
      '0 0',
      0,
    ],
  ])('without its age: %s', (_, seats, asks, knownCents) => {
    const ask = numbers(asks)
    const now = { ask, knownCents, whole: false }
    expect(arrive(people(seats), false)).toEqual(now)
  })

  it('whatever the bill became', () => {
    let seed = 1
    const upTo = (most: number) => {
      seed = (seed * 48271) % 2147483647
      return seed % (most + 1)
    }
    for (let run = 0; run < 20_000; run++) {
      const rows = Array.from({ length: 1 + upTo(3) }, (): Row => [
        upTo(4),
        upTo(1) * upTo(8),
        upTo(12) - 4,
      ])
      const seats = rows.map(seat)
      const total = sum(seats.map((one) => one.marked))
      for (const sinceTap of [true, false]) {
        const { ask, knownCents, whole } = arrive(rows, sinceTap)
        const askCents = sum(ask)
        // Not `expect`: half a million of them take longer than a test may.
        const must = (ok: boolean, what: string) => {
          if (ok) return
          const where = { rows, sinceTap, ask, knownCents, whole }
          throw new Error(`${what}: ${JSON.stringify(where)}`)
        }
        const of = (pick: (one: TapSeat, index: number) => number) =>
          sum(seats.map(pick))

        must(askCents <= total, 'asked above the tap')
        seats.forEach((one, index) => {
          must(ask[index] >= 0, 'asked below zero')
          must(ask[index] <= Math.max(0, one.balance), 'asked above the debt')
        })
        must(whole === (sinceTap && askCents + knownCents >= total), 'whole')

        // Marked, still owed and not asked for: then it lies on a seat.
        const missing = of((one, index) => {
          const own = one.marked - (sinceTap ? one.byHand : 0)
          return Math.max(0, Math.min(one.balance, own) - ask[index])
        })
        const lies = of((one) =>
          Math.min(one.byHand, Math.max(0, -one.balance)),
        )
        must(missing <= (sinceTap ? lies : 0), 'hidden')

        // Above the tap with what is by hand: only what was marked for a seat
        // that still owes it, and only if no money for it lies anywhere.
        const above = askCents + knownCents - total
        if (sinceTap && askCents && above > 0) {
          must(missing === Math.min(lies, missing + above), 'asked twice')
          seats.forEach((one, index) =>
            must(
              ask[index] <= Math.max(0, one.marked - one.byHand),
              'asked above its own mark',
            ),
          )
        }
      }
    }
  })
})
