/**
 * Back closes what is open first. While a sheet, a dialog or a menu is open,
 * one extra history entry per open layer sits on top of the page's own entry,
 * same URL and same state. Back then only takes that entry off, and the top
 * layer closes instead of the page.
 *
 * It works under TanStack Router, on `window.history` itself: `pushState`,
 * `replaceState`, `back` and `go` are wrapped before the router wraps them, and
 * a `popstate` between a page and its layers stops here. The router never
 * hears of a layer, so no loader, scroll or `?step=` moves. (`useBlocker` is
 * no way to do it: with nothing behind the page, as for a Guest who opened the
 * link from a chat, Back leaves without asking it.)
 *
 * The one rule: a page change is written only from the page's own entry. The
 * layers' entries come off first and are put back if the layers stay open, so
 * none is ever left buried in the history.
 */

/** In `history.state`: how many layers deep an entry is. Absent on a page's own. */
const DEPTH_KEY = '__layerDepth'
/** In `history.state`: names a page entry the router did not (a `#hash` jump). */
const PAGE_KEY = '__layerPage'
/** A traversal that has nowhere to go gives no event at all. */
const TRAVEL_TIMEOUT_MS = 1000

type EntryState = Record<string, unknown>

function entryState(state: unknown): EntryState {
  return state && typeof state === 'object' ? (state as EntryState) : {}
}

function depthOf(state: unknown): number {
  const depth = entryState(state)[DEPTH_KEY]
  return typeof depth === 'number' ? depth : 0
}

/** Which page an entry belongs to; its layers carry the same one. */
function pageOf(state: unknown): unknown {
  const { __TSR_key: routerKey, [PAGE_KEY]: ownKey } = entryState(state)
  return routerKey ?? ownKey
}

function withoutDepth(state: unknown): unknown {
  if (depthOf(state) === 0) return state
  const { [DEPTH_KEY]: _depth, ...rest } = entryState(state)
  return rest
}

export interface LayerHistory {
  /** Says a layer opened; the returned function says it closed. */
  open: (close: () => void) => () => void
  destroy: () => void
}

export function createLayerHistory(win: Window): LayerHistory {
  const { history } = win
  const { pushState, replaceState, back, go } = history

  /** What each open layer does when Back asks it to close, oldest first. */
  let layers: Array<() => void> = []
  /** Page changes waiting until the layers' entries are off. */
  const pageChanges: Array<() => void> = []
  /** Where the browser is now: 0 on the page's own entry. */
  let depth = depthOf(history.state)
  /** The deepest layer entry still there to go forward to. */
  let deepest = depth
  let page = pageOf(history.state)
  /** Set while a traversal of our own is under way. */
  let travelTimer: number | undefined
  let settleTimer: number | undefined
  /** The document is being left: a traversal now could call that off. */
  let leaving = false

  function travel(move: () => void, onNowhere: () => void) {
    travelTimer = win.setTimeout(() => {
      travelTimer = undefined
      depth = depthOf(history.state)
      onNowhere()
      settle()
    }, TRAVEL_TIMEOUT_MS)
    move()
  }

  /** Brings the entries in line with the layers that are open, one step at a time. */
  function settle() {
    if (travelTimer !== undefined || leaving) return
    const wanted = pageChanges.length > 0 ? 0 : layers.length
    if (depth > wanted) {
      travel(
        () => go.call(history, wanted - depth),
        () => {
          // Nothing under it after all: this entry is the page's own.
          replaceState.call(history, withoutDepth(history.state), '')
          depth = 0
        },
      )
      return
    }
    const change = pageChanges.shift()
    if (change) {
      change()
      if (pageChanges.length > 0) settle()
      else settleSoon()
      return
    }
    if (depth === wanted) return
    if (deepest > depth) {
      // Back was refused: return to the entry it left. A new one, pushed
      // without a tap, makes Chrome skip the page on the next Back.
      travel(
        () => go.call(history, Math.min(wanted, deepest) - depth),
        () => {
          deepest = depth
        },
      )
      return
    }
    if (page === undefined) {
      page = Math.random().toString(36).slice(2)
      const named = { ...entryState(history.state), [PAGE_KEY]: page }
      replaceState.call(history, named, '')
    }
    depth += 1
    deepest = depth
    const state = { ...entryState(history.state), [DEPTH_KEY]: depth }
    pushState.call(history, state, '')
    settle()
  }

  /**
   * After the current tap is dealt with: a layer that closes as another opens
   * changes nothing, and a link's own navigation has begun (`leaving`).
   */
  function settleSoon() {
    settleTimer ??= win.setTimeout(() => {
      settleTimer = undefined
      settle()
    })
  }

  function changePage(change: () => void) {
    leaving = false
    pageChanges.push(change)
    settle()
  }

  function writer(write: History['pushState']): History['pushState'] {
    return (state, unused, url) =>
      changePage(() => {
        const own = withoutDepth(state)
        write.call(history, own, unused, url)
        page = pageOf(own)
        deepest = 0
      })
  }

  /** `history.back()` in code means the page before, not the layer on top. */
  const goFromPage = (delta: number) =>
    changePage(() =>
      travel(
        () => go.call(history, delta),
        () => {},
      ),
    )

  history.pushState = writer(pushState)
  history.replaceState = writer(replaceState)
  history.back = () => goFromPage(-1)
  history.go = (delta) => {
    if (delta) goFromPage(delta)
    else go.call(history, delta)
  }

  function onPopState(event: PopStateEvent) {
    const ours = travelTimer !== undefined
    win.clearTimeout(travelTimer)
    travelTimer = undefined
    leaving = false
    const from = depth
    depth = depthOf(event.state)
    deepest = Math.max(deepest, depth)
    const landed = pageOf(event.state)
    if (depth === 0 && (landed === undefined || landed !== page)) {
      // Another page: the router's business.
      page = landed
      deepest = 0
      settleSoon()
      return
    }
    event.stopImmediatePropagation()
    if (ours) {
      settle()
      return
    }
    if (depth < from) layers.at(-1)?.()
    // Forward onto a closed layer's entry, or a layer that would not close:
    // settling goes back to where the page is.
    settleSoon()
  }

  function onBeforeUnload() {
    leaving = true
  }

  /** Safari starts a link's navigation only after our timer has run. */
  function onClick(event: MouseEvent) {
    if (event.defaultPrevented || !(event.target instanceof Element)) return
    const link = event.target.closest<HTMLAnchorElement>('a[href]')
    if (!link || (link.target && link.target !== '_self')) return
    if (link.href.split('#')[0] === win.location.href.split('#')[0]) return
    leaving = true
  }

  /** The document is still here (a `mailto:` link, a download): carry on. */
  function onStillHere() {
    if (!leaving || win.document.visibilityState === 'hidden') return
    leaving = false
    settleSoon()
  }

  // Capture: ahead of the router's own listener on the same window.
  win.addEventListener('popstate', onPopState, true)
  // Bubble: after the router's own links have called `preventDefault`.
  win.addEventListener('click', onClick)
  win.addEventListener('beforeunload', onBeforeUnload)
  const stillHere = ['pageshow', 'visibilitychange', 'pointerdown', 'keydown']
  for (const type of stillHere) win.addEventListener(type, onStillHere, true)

  // Reloaded with a layer open: it is gone, so its entry goes too. Not while
  // the document still loads: a traversal then can cut the loading short.
  if (depth > 0) {
    if (win.document.readyState === 'complete') settleSoon()
    else win.addEventListener('load', settleSoon, { once: true })
  }

  return {
    open(close) {
      const layer = () => close()
      layers = [...layers, layer]
      settleSoon()
      return () => {
        layers = layers.filter((other) => other !== layer)
        settleSoon()
      }
    },
    destroy() {
      win.clearTimeout(travelTimer)
      win.clearTimeout(settleTimer)
      Object.assign(history, { pushState, replaceState, back, go })
      win.removeEventListener('popstate', onPopState, true)
      win.removeEventListener('click', onClick)
      win.removeEventListener('beforeunload', onBeforeUnload)
      win.removeEventListener('load', settleSoon)
      for (const type of stillHere) {
        win.removeEventListener(type, onStillHere, true)
      }
    },
  }
}

let installed: LayerHistory | null = null

/** Once per page load, before the router is created. */
export function installLayerHistory() {
  if (typeof window === 'undefined') return
  installed ??= createLayerHistory(window)
}

/** A layer opened; does nothing where no history was installed (tests, server). */
export function openLayer(close: () => void): (() => void) | undefined {
  return installed?.open(close)
}
