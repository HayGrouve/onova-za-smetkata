import { useEffect, useRef, useState } from 'react'

interface CloseWatcher {
  onclose: (() => void) | null
  destroy: () => void
}

declare global {
  interface Window {
    /** Not in every browser yet, nor in TypeScript's own types. */
    CloseWatcher?: new () => CloseWatcher
  }
}

interface LayerProps {
  open?: boolean
  defaultOpen?: boolean
  onOpenChange?: (open: boolean) => void
}

const openLayers = new Set<() => void>()

/**
 * For the router, once another page is on screen: closes the layers opened
 * over the one before, or „Изтрий сметката?“ would stand, armed, over Home.
 */
export function closeLayersLeftBehind() {
  for (const leave of openLayers) leave()
}

/**
 * For the root of anything that opens over the page: while it is open,
 * Android's Back asks it to close, just as its X does, and the page stays.
 * Spread the result on the Radix root; works with `open` from the parent or
 * with the root's own state.
 *
 * The browser does it (`CloseWatcher`): Back goes to the newest watcher.
 * Without one, or on an iPhone's swipe, Back leaves the page; a layer that
 * lives above the pages (a question, the menu) then closes with it. Escape
 * stays with Radix, whose `preventDefault` keeps it from the watcher.
 */
export function useBackCloses({
  open: openProp,
  defaultOpen = false,
  onOpenChange,
}: LayerProps) {
  const [ownOpen, setOwnOpen] = useState(defaultOpen)
  const open = openProp ?? ownOpen

  function changeOpen(next: boolean) {
    setOwnOpen(next)
    onOpenChange?.(next)
  }

  const closeRef = useRef(() => {})
  useEffect(() => {
    closeRef.current = () => changeOpen(false)
  })

  useEffect(() => {
    const { CloseWatcher } = window
    if (!open || !CloseWatcher) return
    let watcher: CloseWatcher | undefined
    const watch = () => {
      watcher = new CloseWatcher()
      watcher.onclose = () => {
        closeRef.current()
        // Still open after this (a save under way)? The next Back gets
        // through, so nobody is trapped; a tap first, and it asks again.
        window.addEventListener('click', watch, { capture: true, once: true })
      }
    }
    watch()
    return () => {
      window.removeEventListener('click', watch, { capture: true })
      watcher?.destroy()
    }
  }, [open])

  useEffect(() => {
    if (!open) return
    const { pathname } = window.location
    const leave = () => {
      if (window.location.pathname !== pathname) closeRef.current()
    }
    openLayers.add(leave)
    return () => void openLayers.delete(leave)
  }, [open])

  return { open, onOpenChange: changeOpen }
}
