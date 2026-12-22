import {
  GUIDANCE_FOCUS_TIMING,
  isGuidanceTargetInView,
} from '../../../shared/guidance-controller.ts'
import type { GuidanceScrollBlock } from '../../../shared/guidance-controller.ts'

export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined') return false
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

const HEADER_PX = 56

/** The page between the header and the dock pinned over it. */
function visiblePage(): { top: number; bottom: number } {
  const dock = getComputedStyle(document.documentElement).getPropertyValue(
    '--dock-height',
  )
  return {
    top: HEADER_PX,
    bottom: window.innerHeight - (Number.parseFloat(dock) || 0),
  }
}

function scrollIntoGuidanceTarget(
  element: HTMLElement,
  block: GuidanceScrollBlock,
): void {
  if (isGuidanceTargetInView(element.getBoundingClientRect(), visiblePage())) {
    return
  }
  element.scrollIntoView({
    behavior: prefersReducedMotion() ? 'auto' : 'smooth',
    block,
  })
}

export interface ScrollPopRunOptions {
  element: HTMLElement
  block: GuidanceScrollBlock
  shouldPop: boolean
  onScrollStart?: () => void
  onPopStart?: () => void
}

/** Scroll with settle + retry chain; optionally trigger pop after scroll (#72). */
export function runScrollPopSequence(options: ScrollPopRunOptions): () => void {
  const { element, block, shouldPop, onScrollStart, onPopStart } = options
  const reduced = prefersReducedMotion()

  const scroll = () => {
    onScrollStart?.()
    scrollIntoGuidanceTarget(element, block)
  }

  const retryTimers: number[] = []
  const scrollDelayTimer = window.setTimeout(() => {
    scroll()
    for (const delay of GUIDANCE_FOCUS_TIMING.SCROLL_RETRY_MS) {
      retryTimers.push(window.setTimeout(scroll, delay))
    }
  }, GUIDANCE_FOCUS_TIMING.UI_SETTLE_DELAY_MS)

  const popTimer =
    shouldPop && !reduced
      ? window.setTimeout(
          () => onPopStart?.(),
          GUIDANCE_FOCUS_TIMING.UI_SETTLE_DELAY_MS +
            GUIDANCE_FOCUS_TIMING.POP_AFTER_SCROLL_MS,
        )
      : undefined

  const reducedHighlightTimer =
    shouldPop && reduced
      ? window.setTimeout(
          () => onPopStart?.(),
          GUIDANCE_FOCUS_TIMING.UI_SETTLE_DELAY_MS,
        )
      : undefined

  return () => {
    window.clearTimeout(scrollDelayTimer)
    for (const timer of retryTimers) {
      window.clearTimeout(timer)
    }
    if (popTimer !== undefined) window.clearTimeout(popTimer)
    if (reducedHighlightTimer !== undefined) {
      window.clearTimeout(reducedHighlightTimer)
    }
  }
}
