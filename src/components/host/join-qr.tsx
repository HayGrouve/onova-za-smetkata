import { useEffect, useState } from 'react'
import { Button } from '#/components/ui/button.tsx'

const loadQrCode = () => import('qrcode')

/** So the code is there the moment „Маса“ opens. */
export function preloadJoinQr() {
  void loadQrCode().catch(() => undefined)
}

/**
 * White around the code, in modules. Scanners want four light ones: the paper
 * around it, light in both themes, is the rest.
 */
const QUIET_ZONE = 2

/** Header, title, the lines' row, the instruction and who came in. */
const BESIDES_PX = 248

interface Code {
  size: number
  /** Dark modules, a run per row. */
  path: string
}

function toPath(modules: { size: number; data: ArrayLike<number | boolean> }) {
  const { size, data } = modules
  let path = ''
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (!data[y * size + x]) continue
      const from = x
      while (x < size && data[y * size + x]) x++
      path += `M${from} ${y}h${x - from}v1H${from}z`
    }
  }
  return path
}

/**
 * The join link as a QR code. Black on white in both themes, and with the
 * least error correction: a clean screen needs none, and fewer modules are
 * bigger ones, which is what a phone across the table sees.
 */
export function JoinQr({
  url,
  besidesPx = 0,
}: {
  url: string
  /** What else, past the usual, stands on the page with it. */
  besidesPx?: number
}) {
  const [code, setCode] = useState<Code | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let cancelled = false
    setFailed(false)
    loadQrCode()
      .then(({ default: QRCode }) => {
        if (cancelled) return
        const { modules } = QRCode.create(url, { errorCorrectionLevel: 'L' })
        setCode({ size: modules.size, path: toPath(modules) })
      })
      .catch(() => {
        if (!cancelled) setFailed(true)
      })
    return () => {
      cancelled = true
    }
  }, [url, attempt])

  const side = (code?.size ?? 0) + 2 * QUIET_ZONE
  return (
    <div
      className="mx-auto flex aspect-square items-center justify-center bg-white text-black"
      // As big as leaves the rest of the paper and the people who came in above
      // the dock; on the shortest phones those give way, not the code.
      style={{
        width: `min(100%, 340px, max(240px, 100dvh - var(--dock-height, 120px) - ${BESIDES_PX + besidesPx}px - var(--notice-height, 0px) - env(safe-area-inset-top)))`,
      }}
    >
      {code ? (
        <svg
          role="img"
          aria-label="QR код към сметката"
          viewBox={`${-QUIET_ZONE} ${-QUIET_ZONE} ${side} ${side}`}
          shapeRendering="crispEdges"
          className="size-full"
        >
          <path d={code.path} fill="#000" />
        </svg>
      ) : failed ? (
        <div className="p-4 text-[12px]" role="alert">
          <p>QR кодът не се зареди.</p>
          <Button
            type="button"
            className="mt-3"
            onClick={() => setAttempt((count) => count + 1)}
          >
            Опитай пак
          </Button>
        </div>
      ) : null}
    </div>
  )
}
