import { useEffect, useRef, useState } from 'react'

import { openLayer } from '#/lib/layer-history.ts'

interface LayerProps {
  open?: boolean
  defaultOpen?: boolean
  onOpenChange?: (open: boolean) => void
}

/**
 * For the root of anything that opens over the page: while it is open, the
 * phone's Back asks it to close, just as its X does, and the page stays.
 * Spread the result on the Radix root; works with `open` from the parent or
 * with the root's own state.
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

  const closeRef = useRef((_refused: () => void) => {})
  const [refused, setRefused] = useState<() => void>()
  useEffect(() => {
    closeRef.current = (onRefused) => {
      setRefused(() => onRefused)
      changeOpen(false)
    }
  })
  useEffect(() => {
    if (open) return openLayer((onRefused) => closeRef.current(onRefused))
  }, [open])
  // Comes with the render that answers Back. If the layer closed, the effect
  // above has already said so and this changes nothing.
  useEffect(() => refused?.(), [refused])

  return { open, onOpenChange: changeOpen }
}
