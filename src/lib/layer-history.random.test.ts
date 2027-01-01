import { createBrowserHistory } from '@tanstack/react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { createLayerHistory } from './layer-history.ts'

interface Entry {
  url: string
  state: Record<string, unknown> | null
  elsewhere?: boolean
}

/**
 * A browser as far as history goes: traversals come in order but late, by a
 * random number of ms, and add up; another site's page cuts off what is ahead.
 */
function createBrowser(random: () => number) {
  const entries: Array<Entry> = [{ url: '/start', state: null }]
  const written: Array<string> = []
  const wrong: Array<string> = []
  let index = 0
  let arrival = 0
  /** Times the document was left: a traversal under way then is dropped. */
  let visits = 0
  /** A link out is loading: only the person or the app may call it off. */
  let loading: ReturnType<typeof setTimeout> | undefined
  let loadingSince = 0
  /** When the person's last press lands. One close to a link may be taken for
   * a traversal of ours, and calls the link off or not: either is fair. */
  let pressLands = 0

  const win = new EventTarget() as EventTarget & Record<string, unknown>
  const say = (type: string, more: object = {}) =>
    win.dispatchEvent(Object.assign(new Event(type), more))

  function traverse(delta: number, byPerson: boolean) {
    if (!byPerson && loading && pressLands < loadingSince - 20) {
      wrong.push('called off a link out')
    }
    if (!byPerson && entries[index + delta]?.elsewhere) {
      wrong.push('asked for another site')
    }
    arrival = Math.max(arrival, Date.now()) + Math.floor(random() * 8)
    if (byPerson) pressLands = arrival
    const visit = visits
    setTimeout(() => {
      if (visit !== visits) return
      const target = entries[index + delta] as Entry | undefined
      if (!target || target.elsewhere) return
      index += delta
      if (byPerson) stopLoading()
      say('popstate', { state: target.state })
    }, arrival - Date.now())
  }

  function stopLoading() {
    clearTimeout(loading)
    loading = undefined
  }

  function write(push: boolean) {
    return (state: Entry['state'], _unused: string, url?: string) => {
      const entry = { url: url ?? entries[index].url, state }
      if (url) written.push(url)
      if (push) entries.splice(++index, Infinity, entry)
      else entries[index] = entry
    }
  }

  Object.assign(win, {
    setTimeout: (run: () => void, ms?: number) => setTimeout(run, ms),
    clearTimeout: (timer?: number) => clearTimeout(timer),
    document: { visibilityState: 'visible', readyState: 'complete' },
    location: {
      get pathname() {
        return entries[index].url
      },
      search: '',
      hash: '',
    },
    history: {
      get state() {
        return entries[index].state
      },
      pushState: write(true),
      replaceState: write(false),
      back: () => traverse(-1, false),
      forward: () => traverse(1, false),
      go: (delta: number) => traverse(delta, false),
    },
  })

  return {
    win: win as unknown as Window & typeof globalThis,
    written,
    wrong,
    press: (delta: number) => traverse(delta, true),
    stopLoading,
    /** A link to another site; the person comes back by Back. */
    goOut() {
      say('beforeunload')
      stopLoading()
      loadingSince = Date.now()
      loading = setTimeout(() => {
        loading = undefined
        visits += 1
        entries.splice(index + 1, Infinity, {
          url: '/elsewhere',
          state: null,
          elsewhere: true,
        })
        say('pageshow', { persisted: true })
      }, random() * 20)
    },
    /** Entries up to here, as „/bill“ or „/bill+1“ for its first layer. */
    behind: () =>
      entries
        .slice(0, index + 1)
        .map(({ url, state }) =>
          state?.__layerDepth ? `${url}+${state.__layerDepth}` : url,
        ),
  }
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

/**
 * Layers that close, refuse or dawdle, page changes, the phone's buttons and
 * links out, with no regard for what is still under way.
 */
async function wander(seed: number) {
  let last = seed * 7919 + 13
  const random = () =>
    (last = (last * 1103515245 + 12345) % 2147483648) / 2147483648
  /** Long enough to give up on links and traversals that lead nowhere. */
  const quiet = () => vi.advanceTimersByTimeAsync(40_000)

  const browser = createBrowser(random)
  const layers = createLayerHistory(browser.win)
  const router = createBrowserHistory({ window: browser.win })
  let open: Array<{ close: () => void; refuses: boolean }> = []
  let lastPage = ''

  function openLayer() {
    const layer = { close: () => {}, refuses: random() < 0.25 }
    const delay = Math.floor(random() * 12) - 4
    const closed = layers.open((refused) => {
      const answer = () => (layer.refuses ? refused() : layer.close())
      if (delay > 0) setTimeout(answer, delay)
      else answer()
    })
    layer.close = () => {
      open = open.filter((other) => other !== layer)
      closed()
    }
    open.push(layer)
  }
  function changePage(how: 'push' | 'replace') {
    browser.stopLoading()
    lastPage = `/${how}${log.length}`
    router[how](lastPage)
  }

  const moves = {
    open: openLayer,
    openAgain: openLayer,
    x: () => open.at(-1)?.close(),
    swap: () => {
      open.at(-1)?.close()
      openLayer()
    },
    back: () => browser.press(-1),
    backAgain: () => browser.press(-1),
    jumpBack: () => browser.press(-2),
    forward: () => browser.press(1),
    push: () => changePage('push'),
    replace: () => changePage('replace'),
    codeBack: () => {
      browser.stopLoading()
      router.back()
    },
    goOut: browser.goOut,
  }
  const names = Object.keys(moves) as Array<keyof typeof moves>
  const log: Array<string> = []
  for (let step = 0; step < 16; step++) {
    const name = names[Math.floor(random() * names.length)]
    const pause = Math.max(0, Math.floor(random() * 24) - 8)
    log.push(`${name}+${pause}`)
    moves[name]()
    // The router writes a page change just after the call.
    await Promise.resolve()
    if (pause > 0) await vi.advanceTimersByTimeAsync(pause)
  }
  await quiet()

  const story = `seed ${seed}: ${log.join(' ')}`
  /** What is behind: pages, then one entry for each open layer. */
  function check(moment: string) {
    const behind = browser.behind()
    const pages = behind.slice(0, behind.length - open.length)
    const here = pages.at(-1)
    expect(behind, `${moment}, ${story}`).toEqual([
      ...pages.map((entry) => entry.split('+')[0]),
      ...open.map((_layer, above) => `${here}+${above + 1}`),
    ])
    expect(router.location.pathname, `${moment}, ${story}`).toBe(here)
    return pages
  }

  check('at rest')
  expect(browser.wrong, story).toEqual([])
  if (lastPage) expect(browser.written, story).toContain(lastPage)

  for (const layer of open) layer.refuses = false
  router.push('/last')
  await quiet()
  while (open.length > 0) {
    const before = open.length
    browser.press(-1)
    await quiet()
    expect(open.length, story).toBe(before - 1)
    expect(check('closing').at(-1)).toBe('/last')
  }
  const pages = check('all closed')
  browser.press(-1)
  await quiet()
  expect(check('left')).toEqual(pages.slice(0, -1))

  router.destroy()
  layers.destroy()
}

it('whatever happens at once, the history ends up as the page and its layers', async () => {
  for (let seed = 1; seed <= 300; seed++) await wander(seed)
})
