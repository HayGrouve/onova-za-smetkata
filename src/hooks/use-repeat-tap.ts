import { useRef } from 'react'
import type { MouseEvent } from 'react'
import { DOUBLE_TAP_MS } from '#/lib/double-tap.ts'

/** A finger that stays where it is, and taps again. */
const SAME_SPOT_PX = 24
const REPEAT_MS = 1_500

/**
 * A take moves the page: „Махни“ opens under the line, the one under the last
 * line closes, the slip grows, the page scrolls clear of it. A tap repeated on
 * the same spot takes again and never gives back or goes to pay, whatever
 * button has come under the finger. Another line there is a repeat only within
 * a double tap: later the Guest has seen it and means it. Spread `watch`
 * around everything that moves and call `arm` from the take.
 */
export function useRepeatTap(onRepeat: (key: string) => void) {
  const spot = useRef<{ x: number; y: number; target: Node } | null>(null)
  const armed = useRef<{ key: string; at: number } | null>(null)

  function disarm() {
    armed.current = null
  }

  return {
    arm(key: string) {
      armed.current = { key, at: Date.now() }
    },
    watch: {
      onClickCapture(event: MouseEvent) {
        // A key press has no place on the screen: it means what it is on.
        if (event.detail === 0) return disarm()
        const { clientX: x, clientY: y } = event
        const target = event.target as Node
        const last = spot.current
        const take = armed.current
        if (
          last &&
          take &&
          Date.now() - take.at < REPEAT_MS &&
          Math.hypot(x - last.x, y - last.y) < SAME_SPOT_PX
        ) {
          if (last.target === target) return
          const otherLine =
            target instanceof Element && target.closest('[data-take]') !== null
          if (otherLine && Date.now() - take.at > DOUBLE_TAP_MS) {
            spot.current = { x, y, target }
            return disarm()
          }
          event.stopPropagation()
          event.preventDefault()
          onRepeat(take.key)
          return
        }
        disarm()
        spot.current = { x, y, target }
      },
      // The Guest moved the page: the next tap is for what is there now.
      onTouchMoveCapture: disarm,
      onWheelCapture: disarm,
    },
  }
}
