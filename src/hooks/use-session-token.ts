import { useAuth, useClerk } from '@clerk/tanstack-react-start'
import { useEffect, useMemo, useState } from 'react'
import { createSessionToken } from '#/lib/session-token.ts'

const network = {
  isOnline: () => navigator.onLine,
  onWake: (listener: () => void) => {
    const onVisible = () => {
      if (document.visibilityState === 'visible') listener()
    }
    window.addEventListener('online', listener)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.removeEventListener('online', listener)
      document.removeEventListener('visibilitychange', onVisible)
    }
  },
}

const signedOut = () => Promise.resolve(null)

/**
 * Clerk's session for `ConvexProviderWithAuth`. Does what `convex/react-clerk`
 * does, but a lost connection signs nobody out; see `src/lib/session-token.ts`.
 */
export function useSessionToken() {
  const clerk = useClerk()
  const { isLoaded, isSignedIn, sessionId, orgId, orgRole } = useAuth()
  const [lateTokens, setLateTokens] = useState(0)

  const token = useMemo(() => {
    if (!sessionId) return null
    // Clerk's Convex integration puts `aud` in every token; without it there
    // is a template.
    let isIntegrated = false
    return createSessionToken({
      sessionId,
      session: {
        // Undefined also for a moment while Clerk moves to another session.
        currentId: () =>
          clerk.session === undefined ? undefined : (clerk.session?.id ?? null),
        onChange: (listener) => clerk.addListener(listener),
        getToken: async ({ skipCache }) => {
          const session = clerk.session
          if (!session) return null
          const claims = session.lastActiveToken?.jwt?.claims as
            { aud?: unknown } | undefined
          isIntegrated ||= claims?.aud === 'convex'
          return await session.getToken(
            isIntegrated ? { skipCache } : { template: 'convex', skipCache },
          )
        },
      },
      network,
      onLateToken: () => setLateTokens((count) => count + 1),
    })
    // A new function makes Convex ask again: for another session or role, and
    // for a late token.
  }, [clerk, sessionId, orgId, orgRole, lateTokens])

  useEffect(() => () => token?.stop(), [token])

  const fetchAccessToken = token?.fetch ?? signedOut
  return useMemo(
    () => ({
      isLoading: !isLoaded,
      isAuthenticated: isSignedIn ?? false,
      fetchAccessToken,
    }),
    [isLoaded, isSignedIn, fetchAccessToken],
  )
}
