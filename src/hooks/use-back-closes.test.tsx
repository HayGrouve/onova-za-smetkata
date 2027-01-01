// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { useState } from 'react'
import { expect, it } from 'vitest'

import { installLayerHistory } from '#/lib/layer-history.ts'
import { useBackCloses } from './use-back-closes.ts'

const settled = () =>
  act(() => new Promise<void>((resolve) => setTimeout(resolve, 60)))
const depth = () => window.history.state?.__layerDepth ?? 0

it('Back asks once: a layer that stays open gets its entry back, one that closes does not', async () => {
  installLayerHistory()
  const asked: Array<boolean> = []
  const { result, rerender } = renderHook(
    ({ busy }) => {
      const [open, setOpen] = useState(true)
      return useBackCloses({
        open,
        onOpenChange: (next) => {
          asked.push(next)
          if (!busy) setOpen(next)
        },
      })
    },
    { initialProps: { busy: true } },
  )
  await settled()
  expect(depth()).toBe(1)

  History.prototype.back.call(window.history)
  await settled()
  expect(result.current.open).toBe(true)
  expect(depth()).toBe(1)

  rerender({ busy: false })
  History.prototype.back.call(window.history)
  await settled()
  expect(result.current.open).toBe(false)
  expect(depth()).toBe(0)
  expect(asked).toEqual([false, false])
})
