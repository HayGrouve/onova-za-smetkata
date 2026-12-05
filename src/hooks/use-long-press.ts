import { useEffect, useRef } from 'react'
import type { MouseEvent } from 'react'

/** How long a finger stays down before a press counts as a hold. */
export const LONG_PRESS_MS = 480

/**
 * Hold a button to do something else than a tap: a long-press on a phone, the
 * context-menu key or a right click elsewhere. Spread `holdProps(target)` on
 * the button and start its click with `if (endedHold()) return`, so the click
 * that ends a hold is not also a tap.
 */
export function useLongPress<T>(onHold: ((target: T) => void) | undefined) {
  const press = useRef<{ timer?: number; fired: boolean }>({ fired: false })
  useEffect(() => {
    const current = press.current
    return () => window.clearTimeout(current.timer)
  }, [])

  function cancel() {
    window.clearTimeout(press.current.timer)
  }

  return {
    holdProps(target: T) {
      return {
        onPointerDown: () => {
          if (!onHold) return
          press.current.fired = false
          cancel()
          press.current.timer = window.setTimeout(() => {
            press.current.fired = true
            onHold(target)
          }, LONG_PRESS_MS)
        },
        onPointerUp: cancel,
        onPointerLeave: cancel,
        onPointerCancel: cancel,
        onContextMenu: (event: MouseEvent) => {
          if (!onHold) return
          event.preventDefault()
          cancel()
          // On a phone the timer already fired for this press.
          if (!press.current.fired) onHold(target)
        },
      }
    },
    /** True, once, for the click that ends a hold. */
    endedHold(): boolean {
      if (!press.current.fired) return false
      press.current.fired = false
      return true
    },
  }
}
