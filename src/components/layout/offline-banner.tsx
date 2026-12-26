import { useState } from 'react'
import { WifiOffIcon, XIcon } from 'lucide-react'
import { useOnlineStatus } from '#/hooks/use-online-status.ts'
import { ICON } from '#/lib/app-icons.ts'
import { cn } from '#/lib/utils.ts'

export function OfflineBanner() {
  const online = useOnlineStatus()
  // Mounted per loss of connection: closing it lasts until the next one.
  return online ? null : <OfflineNotice />
}

function OfflineNotice() {
  const [dismissed, setDismissed] = useState(false)

  if (dismissed) return null

  return (
    <div
      role="status"
      className="sticky top-14 z-40 bg-ink px-4 py-2 text-[12px] text-paper"
    >
      <div className="page-shell flex items-center justify-between gap-3">
        <p className="flex items-center gap-2">
          <WifiOffIcon className={cn(ICON.button, 'shrink-0')} aria-hidden />
          Няма интернет. Виждаш последното заредено.
        </p>
        <button
          type="button"
          className="grid size-11 shrink-0 place-items-center rounded-full hover:bg-paper/10"
          aria-label="Затвори"
          onClick={() => setDismissed(true)}
        >
          <XIcon className="size-4" aria-hidden />
        </button>
      </div>
    </div>
  )
}
