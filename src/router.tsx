import { createRouter as createTanStackRouter } from '@tanstack/react-router'
import { installLayerHistory } from '#/lib/layer-history.ts'
import { routeTree } from './routeTree.gen'

export function getRouter() {
  // First: the router's history then wraps the one that knows about layers.
  installLayerHistory()
  const router = createTanStackRouter({
    routeTree,
    scrollRestoration: true,
    defaultPreload: 'intent',
    defaultPreloadStaleTime: 0,
  })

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
  }
}
