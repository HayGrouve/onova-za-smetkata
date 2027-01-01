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
 * The model: where we are (`page`, `depth`, as the last event or write left
 * them), where we want to be (one entry per open layer, or the page's own entry
 * while a page change waits), and our own traversal under way (`trip`).
 * `settle` takes one step from the first to the second; everything else only
 * changes one of the three and calls it. Three rules hold it together:
 *
 * - A page change is written only from the page's own entry, so no layer's
 *   entry is ever left buried in the history.
 * - An event is judged by where it lands. Only the landing our trip expects is
 *   ours; any other is the person's, one press for each layer it came down.
 * - Forward only to an entry Back has just come off. Any other may be another
 *   site's by now.
 */

/** In `history.state`: how many layers deep an entry is. Absent on a page's own. */
const DEPTH_KEY = '__layerDepth'
/** In `history.state`: names a page entry the router did not (a `#hash` jump). */
const PAGE_KEY = '__layerPage'
/** A traversal that has nowhere to go gives no event; wait two of these. */
const TRAVEL_TICK_MS = 500
/** How long a link may take: to another site, or to the mail app. */
const LINK_TIMEOUT_MS = 30_000
const MAIL_TIMEOUT_MS = 1000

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

/** Asks a layer to close; it calls `refused` if it stays open after all. */
type CloseLayer = (refused: () => void) => void

interface Layer {
  close: CloseLayer
  /** Back has asked it to close and it has not answered yet. */
  asked: boolean
}

interface PageChange {
  kind: 'write' | 'go'
  run: () => void
}

interface Trip {
  /** The depth it should land on; below 0 is a page before this one. */
  to: number
  /** What to make of it when no event comes. */
  onNowhere: () => void
  timer?: number
}

export interface LayerHistory {
  /** Says a layer opened; the returned function says it closed. */
  open: (close: CloseLayer) => () => void
  destroy: () => void
}

export function createLayerHistory(win: Window): LayerHistory {
  const { history } = win
  const { pushState, replaceState, back, go } = history

  /** The open layers, oldest first. */
  let layers: Array<Layer> = []
  /** Page changes waiting until the layers' entries are off. */
  const pageChanges: Array<PageChange> = []
  let page = pageOf(history.state)
  /** 0 on the page's own entry. */
  let depth = depthOf(history.state)
  /** The entry Back has just come off, until its layer has answered. */
  let ahead = 0
  let trip: Trip | undefined
  /** Set while a link leads out: a traversal now would call that off. */
  let leaving: number | undefined
  let settleTimer: number | undefined

  const staying = () => layers.filter((layer) => !layer.asked)

  function travel(delta: number, onNowhere: () => void) {
    // A closed layer's entry can wait: Back goes past it.
    if (leaving) return
    const started: Trip = { to: depth + delta, onNowhere }
    // Two ticks, so that after a long freeze the event still comes first. In a
    // hidden tab everything is late: no verdict there.
    const wait = (ticks: number) => {
      started.timer = win.setTimeout(() => {
        if (win.document.visibilityState === 'hidden') return wait(ticks)
        if (ticks > 1) return wait(ticks - 1)
        trip = undefined
        started.onNowhere()
        settle()
      }, TRAVEL_TICK_MS)
    }
    trip = started
    wait(2)
    go.call(history, delta)
  }

  function endTrip() {
    win.clearTimeout(trip?.timer)
    trip = undefined
  }

  /** One step from where we are to where we want to be. */
  function settle() {
    if (trip) return
    const astray = pageOf(history.state) !== page
    const wanted = astray || pageChanges.length > 0 ? 0 : staying().length
    if (depth > wanted) {
      travel(wanted - depth, () => {
        // Nothing under it after all: this entry is the page's own.
        replaceState.call(history, withoutDepth(history.state), '')
        page = pageOf(history.state)
        depth = 0
      })
      return
    }
    const change = pageChanges.shift()
    if (change) {
      change.run()
      if (pageChanges.length > 0) settle()
      else settleSoon()
      return
    }
    if (depth === wanted) {
      if (staying().length === layers.length) ahead = 0
      return
    }
    if (ahead > depth && !leaving) {
      // Back was refused: return to the entry it left. A new one, pushed
      // without a tap, makes Chrome skip the page on the next Back.
      travel(Math.min(wanted, ahead) - depth, () => {
        ahead = 0
      })
      return
    }
    if (page === undefined) {
      page = Math.random().toString(36).slice(2)
      const named = { ...entryState(history.state), [PAGE_KEY]: page }
      replaceState.call(history, named, '')
    }
    depth += 1
    ahead = 0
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

  function leave(timeout: number) {
    stay()
    leaving = win.setTimeout(onStillHere, timeout)
  }

  function stay() {
    win.clearTimeout(leaving)
    leaving = undefined
  }

  /** The link led nowhere, or to another app: carry on. */
  function onStillHere() {
    stay()
    settleSoon()
  }

  function changePage(kind: PageChange['kind'], run: () => void) {
    stay()
    pageChanges.push({ kind, run })
    settle()
  }

  function writer(write: History['pushState']): History['pushState'] {
    return (state, unused, url) =>
      changePage('write', () => {
        const own = withoutDepth(state)
        write.call(history, own, unused, url)
        page = pageOf(own)
        ahead = 0
      })
  }

  /** `history.back()` in code means the page before, not the layer on top. */
  const goFromPage = (delta: number) =>
    changePage('go', () => travel(delta, () => {}))

  history.pushState = writer(pushState)
  history.replaceState = writer(replaceState)
  history.back = () => goFromPage(-1)
  history.go = (delta) => {
    if (delta) goFromPage(delta)
    else go.call(history, delta)
  }

  /** Back, pressed so many times: for the layers still open, then the page. */
  function pressBack(times: number) {
    const asked = staying().slice(-times).reverse()
    for (const layer of asked) {
      layer.asked = true
      layer.close(() => {
        layer.asked = false
        settleSoon()
      })
    }
    // It only took off the entry of a layer closed a moment ago. With a trip
    // under way, that trip now lands as much further back by itself.
    const left = times - asked.length
    if (left > 0 && !trip) goFromPage(-left)
  }

  function onPopState(event: PopStateEvent) {
    const from = depth
    depth = depthOf(event.state)
    const landed = pageOf(event.state)
    const elsewhere = landed === undefined || landed !== page
    const ours =
      trip && (elsewhere && depth === 0 ? trip.to < 0 : trip.to === depth)
    // A press calls a link out off; a trip of ours was there before the link.
    if (!ours) stay()

    if (elsewhere && depth === 0) {
      endTrip()
      page = landed
      ahead = 0
      settleSoon()
      // Another page is the router's business. But if it has written one that
      // still waits here, it is already past this landing.
      const isPast = pageChanges.some(({ kind }) => kind === 'write')
      if (isPast) event.stopImmediatePropagation()
      return
    }

    event.stopImmediatePropagation()
    if (elsewhere || ours) {
      // Elsewhere: a closed layer's entry over another page, or over what this
      // one was before a replace. Its page is right under it and will tell.
      if (elsewhere) ahead = 0
      endTrip()
      settle()
      return
    }
    if (trip) {
      // The two add up, and may add up to nowhere: then settle tries anew.
      trip.to += depth - from
      trip.onNowhere = () => {}
    }
    if (depth < from) {
      ahead = Math.max(ahead, from)
      pressBack(from - depth)
    }
    settleSoon()
  }

  function onBeforeUnload() {
    if (!leaving) leave(LINK_TIMEOUT_MS)
  }

  /** Safari starts a link's navigation only after our timer has run. */
  function onClick(event: MouseEvent) {
    if (event.defaultPrevented || !(event.target instanceof Element)) return
    const link = event.target.closest<HTMLAnchorElement>('a[href]')
    if (!link || (link.target && link.target !== '_self')) return
    if (link.href.split('#')[0] === win.location.href.split('#')[0]) return
    const isPage = link.protocol.startsWith('http')
    leave(isPage ? LINK_TIMEOUT_MS : MAIL_TIMEOUT_MS)
  }

  /** Back from another app, which may have taken the link. */
  function onVisibilityChange() {
    if (leaving && win.document.visibilityState === 'visible') onStillHere()
  }

  /** Back from another site, with the document as it was left. */
  function onPageShow(event: PageTransitionEvent) {
    if (!event.persisted) return
    endTrip()
    ahead = 0
    onStillHere()
  }

  // Capture: ahead of the router's own listener on the same window.
  win.addEventListener('popstate', onPopState, true)
  // Bubble: after the router's own links have called `preventDefault`.
  win.addEventListener('click', onClick)
  win.addEventListener('beforeunload', onBeforeUnload)
  win.addEventListener('visibilitychange', onVisibilityChange, true)
  win.addEventListener('pageshow', onPageShow)

  // Reloaded with a layer open: it is gone, so its entry goes too. Not while
  // the document still loads: a traversal then can cut the loading short.
  if (depth > 0) {
    if (win.document.readyState === 'complete') settleSoon()
    else win.addEventListener('load', settleSoon, { once: true })
  }

  return {
    open(close) {
      const layer: Layer = { close, asked: false }
      layers = [...layers, layer]
      settleSoon()
      return () => {
        layers = layers.filter((other) => other !== layer)
        settleSoon()
      }
    },
    destroy() {
      endTrip()
      win.clearTimeout(settleTimer)
      stay()
      Object.assign(history, { pushState, replaceState, back, go })
      win.removeEventListener('popstate', onPopState, true)
      win.removeEventListener('click', onClick)
      win.removeEventListener('beforeunload', onBeforeUnload)
      win.removeEventListener('visibilitychange', onVisibilityChange, true)
      win.removeEventListener('pageshow', onPageShow)
      win.removeEventListener('load', settleSoon)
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
export function openLayer(close: CloseLayer): (() => void) | undefined {
  return installed?.open(close)
}

// In dev, an edit here would leave the old instance wrapped around the history
// and the open layers registered with it: start over.
import.meta.hot?.dispose(() => window.location.reload())
