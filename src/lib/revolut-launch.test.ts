import { expect, it } from 'vitest'
import { launchRevolut } from './revolut-launch.ts'

function launch(opened: Window | null) {
  const events: string[] = []
  const note = (event: string) => () => {
    events.push(event)
  }
  const result = launchRevolut({
    url: 'https://revolut.me/example?amount=500&currency=EUR',
    openWindow: () => {
      events.push('open')
      return opened
    },
    keep: note('keep'),
    drop: note('drop'),
    send: note('send'),
    copyAmount: note('copy'),
  })
  return { result, events }
}

it('saves the payment before Revolut opens and sends it in the same tap', () => {
  expect(launch({} as Window)).toEqual({
    result: 'opened',
    events: ['keep', 'open', 'send', 'copy'],
  })
})

it('sends nothing and forgets the payment when the browser blocks the window', () => {
  expect(launch(null)).toEqual({
    result: 'blocked',
    events: ['keep', 'open', 'drop'],
  })
})
