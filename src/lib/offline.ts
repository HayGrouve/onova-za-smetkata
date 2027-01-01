import { toast } from 'sonner'

/**
 * Asked at a tap that needs the server, before the camera opens for nothing:
 * true once it said there is no connection. The browser knows only for sure
 * when there is none; a bad connection still goes through.
 */
export function saysOffline(): boolean {
  if (navigator.onLine) return false
  toast.error('Няма интернет. Свържи се и опитай пак.')
  return true
}
