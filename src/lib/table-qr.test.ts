// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { useTableQr } from '#/hooks/use-table-qr.ts'

afterEach(() => {
  cleanup()
  sessionStorage.clear()
})

const openBill = (billId: string, anyPayment: boolean) =>
  renderHook(({ paid }) => useTableQr(billId, paid), {
    initialProps: { paid: anyPayment },
  })

it('the QR stays until the first payment, folds once, and does not come back when that payment is rejected', () => {
  const { result, rerender } = openBill('first', false)
  expect(result.current.open).toBe(true)
  rerender({ paid: true })
  expect(result.current.open).toBe(false)
  rerender({ paid: false })
  expect(result.current.open).toBe(false)
})

it('a bill opened with payments starts folded', () => {
  expect(openBill('paid', true).result.current.open).toBe(false)
})

it('what the Host picks by hand wins over the payments and over leaving the page', () => {
  const visit = openBill('picked', false)
  act(() => visit.result.current.choose(false))
  visit.unmount()
  const back = openBill('picked', false)
  expect(back.result.current.open).toBe(false)

  act(() => back.result.current.choose(true))
  back.rerender({ paid: true })
  expect(back.result.current.open).toBe(true)
})

it('„Покажи QR кода“ always shows it, and the first payment still folds it', () => {
  const { result, rerender } = openBill('asked', false)
  act(() => result.current.choose(false))
  act(() => result.current.start())
  expect(result.current.open).toBe(true)
  rerender({ paid: true })
  expect(result.current.open).toBe(false)
  act(() => result.current.start())
  expect(result.current.open).toBe(true)
})
