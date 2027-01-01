import { createRouter as createTanStackRouter } from '@tanstack/react-router'
import { closeLayersLeftBehind } from '#/hooks/use-back-closes.ts'
import { routeTree } from './routeTree.gen'

export function getRouter() {
  const router = createTanStackRouter({
    routeTree,
    scrollRestoration: true,
    defaultPreload: 'intent',
    defaultPreloadStaleTime: 0,
  })

  router.subscribe('onRendered', closeLayersLeftBehind)

  return router
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof getRouter>
  }
  interface HistoryState {
    /** The pay slip was torn off the receipt: Back returns to it. */
    fromReceipt?: boolean
    /** A quick bill turn opened from „Чий ред е?“: „Готово“ returns to it. */
    fromQuickSeats?: boolean
    /** Steps of the same bill under this one in the history (`nextBillStop`). */
    billStops?: number
  }
}
