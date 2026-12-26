// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { OfflineBanner } from './offline-banner.tsx'

const go = (event: 'online' | 'offline') =>
  act(() => {
    window.dispatchEvent(new Event(event))
  })
const banner = () => screen.queryByRole('status')
const close = () => fireEvent.click(screen.getByRole('button'))

afterEach(cleanup)

describe('OfflineBanner', () => {
  it('stays closed until the connection returns, then shows the next loss', () => {
    render(<OfflineBanner />)
    expect(banner()).toBeNull()

    go('offline')
    expect(banner()).not.toBeNull()
    close()
    expect(banner()).toBeNull()
    go('offline')
    expect(banner()).toBeNull()

    go('online')
    expect(banner()).toBeNull()
    go('offline')
    expect(banner()).not.toBeNull()
  })
})
