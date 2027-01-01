// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { expect, test } from 'vitest'
import { useTableQr } from '#/hooks/use-table-qr.ts'

test('„Покажи QR кода“ tapped before it is known whether a payment waits still shows the QR', () => {
  const { result, rerender } = renderHook(
    ({ anyPayment }: { anyPayment: boolean | undefined }) =>
      useTableQr('slow', anyPayment),
    { initialProps: { anyPayment: undefined as boolean | undefined } },
  )
  act(() => result.current.start())
  rerender({ anyPayment: true })
  expect(result.current.open).toBe(true)
})

test('tapped while nobody has paid, the first payment folds it', () => {
  const { result, rerender } = renderHook(
    ({ anyPayment }) => useTableQr('fresh', anyPayment),
    { initialProps: { anyPayment: false } },
  )
  act(() => result.current.start())
  expect(result.current.open).toBe(true)
  rerender({ anyPayment: true })
  expect(result.current.open).toBe(false)
})
