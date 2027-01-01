import { useClerk, useUser } from '@clerk/tanstack-react-start'
import { useNavigate } from '@tanstack/react-router'
import { LogOutIcon, UserRoundIcon } from 'lucide-react'
import { toast } from 'sonner'
import { Avatar, AvatarFallback, AvatarImage } from '#/components/ui/avatar.tsx'
import { Button } from '#/components/ui/button.tsx'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '#/components/ui/dropdown-menu.tsx'
import { ICON } from '#/lib/app-icons.ts'
import { signOutToHome } from '#/lib/host-sign-out.ts'
import { HUB_AKAUNT_URL } from '#/lib/hub-links.ts'
import { saysOffline } from '#/lib/offline.ts'

const HOST_AVATAR_MENU_LABEL = 'Твоят Акаунт'

/**
 * The Host's avatar: "Акаунт" (managed on the hub) and "Изход", nothing more
 * (ADR 0005). Calls Clerk hooks, so render it only on Host pages.
 */
export function HostAvatarMenu() {
  const { user } = useUser()
  const { signOut } = useClerk()
  const navigate = useNavigate()

  async function leave() {
    if (saysOffline()) return
    const left = await signOutToHome(
      () => signOut({ redirectUrl: '/' }),
      () => navigate({ to: '/' }),
    )
    if (!left) toast.error('Изходът не стана. Опитай пак.')
  }

  const initial = (user?.firstName ?? user?.username ?? '').slice(0, 1)

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="shrink-0 rounded-full tap-feedback"
          aria-label={HOST_AVATAR_MENU_LABEL}
        >
          <Avatar className="size-8">
            {user?.imageUrl ? <AvatarImage src={user.imageUrl} alt="" /> : null}
            <AvatarFallback className="text-[12px] font-semibold uppercase">
              {initial || <UserRoundIcon className="size-4" aria-hidden />}
            </AvatarFallback>
          </Avatar>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="w-52 [&_[data-slot=dropdown-menu-item]]:cursor-pointer"
      >
        <DropdownMenuItem asChild>
          <a href={HUB_AKAUNT_URL}>
            <UserRoundIcon className={ICON.button} aria-hidden />
            Акаунт
          </a>
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => void leave()}>
          <LogOutIcon className={ICON.button} aria-hidden />
          Изход
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
