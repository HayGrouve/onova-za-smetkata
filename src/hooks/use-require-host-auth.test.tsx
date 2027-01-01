// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { HostAuthContext } from './use-host-auth.ts'
import { useRequireHostAuth } from './use-require-host-auth.ts'
import { signOutToHome } from '#/lib/host-sign-out.ts'

const navigate = vi.hoisted(() => vi.fn(() => Promise.resolve()))
const at = vi.hoisted(() => ({ href: '' }))
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => navigate,
  useRouterState: () => at.href,
}))

const host = { isLoaded: true, isSignedIn: true }
const renderGuard = () =>
  renderHook(() => useRequireHostAuth('/quick-bill'), {
    wrapper: ({ children }) => (
      <HostAuthContext.Provider value={{ ...host }}>
        {children}
      </HostAuthContext.Provider>
    ),
  })
const toLogin = {
  to: '/login',
  search: { redirect: '/quick-bill?view=seats' },
}

beforeEach(() => {
  host.isSignedIn = true
  at.href = '/quick-bill?view=seats'
  navigate.mockClear()
})
afterEach(cleanup)

it('sends a Host whose session ended to sign in and back here', () => {
  const guard = renderGuard()
  expect(navigate).not.toHaveBeenCalled()
  host.isSignedIn = false
  guard.rerender()
  expect(navigate).toHaveBeenCalledExactlyOnceWith(toLogin)
})

it('leaves „Изход“ to land on the landing page, and guards again after it', async () => {
  const guard = renderGuard()
  let signedOut = () => {}
  const goHome = vi.fn(() => {
    at.href = '/'
    return Promise.resolve()
  })
  let done = Promise.resolve(true)
  act(() => {
    done = signOutToHome(
      () =>
        new Promise<void>((resolve) => {
          signedOut = resolve
        }),
      goHome,
    )
  })
  // Clerk says „signed out“ before it is done.
  host.isSignedIn = false
  guard.rerender()
  await act(async () => {
    signedOut()
    expect(await done).toBe(true)
  })
  expect(goHome).toHaveBeenCalledTimes(1)
  guard.unmount()
  expect(navigate).not.toHaveBeenCalled()

  // Signed in again on the same page load, and this time the session ends.
  at.href = '/quick-bill?view=seats'
  host.isSignedIn = true
  const again = renderGuard()
  host.isSignedIn = false
  again.rerender()
  expect(navigate).toHaveBeenCalledExactlyOnceWith(toLogin)
})

it('guards again once a sign-out fails', async () => {
  const guard = renderGuard()
  await act(async () => {
    expect(
      await signOutToHome(
        () => Promise.reject(new Error('net')),
        () => Promise.resolve(),
      ),
    ).toBe(false)
  })
  expect(navigate).not.toHaveBeenCalled()
  host.isSignedIn = false
  guard.rerender()
  expect(navigate).toHaveBeenCalledExactlyOnceWith(toLogin)
})
