import {
  BookOpenIcon,
  CheckCircleIcon,
  ChevronDownIcon,
  CogIcon,
  DatabaseIcon,
  LayoutGridIcon,
  Link2OffIcon,
  MailIcon,
  MoreVerticalIcon,
  PencilIcon,
  Share2Icon,
  ShareIcon,
  SparklesIcon,
  Trash2Icon,
  UserPlusIcon,
  UsersIcon,
} from 'lucide-react'
import { Link } from '@tanstack/react-router'
import { useTheme } from 'next-themes'
import { useEffect, useState } from 'react'
import { usePaymentSettingsSheet } from '#/components/bills/payment-settings-provider.tsx'
import { MountOnFirstOpen, lazySheet } from '#/components/lazy-sheet.tsx'
import { useFriendGroupsSheet } from '#/components/bills/friend-groups-provider.tsx'
import { useHostOnboarding } from '#/components/host-onboarding/host-onboarding-provider.tsx'
import { HOST_ONBOARDING_HOME } from '../../../shared/host-onboarding-messages.ts'
import type {
  AppHeaderMenuBillActionId,
  AppHeaderMenuItemDescriptor,
} from '../../../shared/app-header-menu-config.ts'
import { Button } from '#/components/ui/button.tsx'
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '#/components/ui/collapsible.tsx'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '#/components/ui/dropdown-menu.tsx'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '#/components/ui/tooltip.tsx'
import { ICON } from '#/lib/app-icons.ts'
import { SUPPORT_EMAIL, mailtoHref } from '#/lib/contact.ts'
import { HUB_HOME_LABEL, HUB_HOME_URL } from '#/lib/hub-links.ts'
import { DELETE_MY_DATA_COPY } from '#/lib/destructive-action-copy.ts'
import { cn } from '#/lib/utils.ts'
import { ThemeRocker } from '#/components/layout/theme-rocker.tsx'
import { useHostProStatus } from '#/hooks/use-host-pro.ts'

const DataSheet = lazySheet(() =>
  import('#/components/layout/data-sheet.tsx').then((m) => m.DataSheet),
).Sheet

const BILL_ACTION_ICONS: Record<AppHeaderMenuBillActionId, typeof Share2Icon> =
  {
    shareJoinLink: Share2Icon,
    rotateShareToken: Link2OffIcon,
    finalizeBill: CheckCircleIcon,
    deleteBill: Trash2Icon,
    editBill: PencilIcon,
    shareBillText: ShareIcon,
    goToEditor: PencilIcon,
    toggleGuestsMayAdd: UserPlusIcon,
  }

export interface AppHeaderMenuProps {
  showHostActions: boolean
  /** When false, global host items nest under „Още настройки“. */
  isHomeRoute?: boolean
  billMenuItems?: AppHeaderMenuItemDescriptor[]
  onBillAction?: (actionId: AppHeaderMenuBillActionId) => void
  billMenuDialogs?: React.ReactNode
}

function BillMenuItem({
  item,
  onSelect,
}: {
  item: AppHeaderMenuItemDescriptor
  onSelect: () => void
}) {
  const Icon = BILL_ACTION_ICONS[item.id]
  if (item.checked !== undefined) {
    return (
      <DropdownMenuCheckboxItem
        checked={item.checked}
        // A switch on the right shows off as plainly as on; no check mark.
        className="gap-3 pl-2 [&>span:first-child]:hidden"
        onSelect={(event) => {
          event.preventDefault()
          onSelect()
        }}
      >
        <span className="flex-1">{item.label}</span>
        {/* Only drawn: the item itself is the control. */}
        <span
          aria-hidden
          className={cn(
            'flex h-[1.15rem] w-8 shrink-0 items-center rounded-full border border-transparent transition-colors',
            item.checked ? 'bg-primary' : 'bg-input dark:bg-input/80',
          )}
        >
          <span
            className={cn(
              'size-4 rounded-full bg-background transition-transform',
              item.checked
                ? 'translate-x-[calc(100%-2px)] dark:bg-primary-foreground'
                : 'dark:bg-foreground',
            )}
          />
        </span>
      </DropdownMenuCheckboxItem>
    )
  }
  const menuItem = (
    <DropdownMenuItem
      variant={item.variant}
      disabled={item.disabled}
      onSelect={(event) => {
        if (item.disabled) {
          event.preventDefault()
          return
        }
        event.preventDefault()
        onSelect()
      }}
    >
      <Icon className={ICON.button} aria-hidden />
      {item.label}
    </DropdownMenuItem>
  )

  if (item.disabled && item.tooltip) {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <span className="block w-full">{menuItem}</span>
        </TooltipTrigger>
        <TooltipContent side="left" className="max-w-xs text-center">
          {item.tooltip}
        </TooltipContent>
      </Tooltip>
    )
  }

  return menuItem
}

function HostSettingsMenuItems({
  onOpenPaymentSettings,
  onOpenData,
  onOpenFriendGroups,
  onToggleGuidance,
  guidanceOn,
}: {
  onOpenPaymentSettings: () => void
  onOpenData: () => void
  onOpenFriendGroups: () => void
  onToggleGuidance: () => void
  guidanceOn: boolean
}) {
  return (
    <>
      <DropdownMenuItem onSelect={onOpenPaymentSettings}>
        <CogIcon className={ICON.button} aria-hidden />
        Настройки за плащане
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={onOpenData}>
        <DatabaseIcon className={ICON.button} aria-hidden />
        {DELETE_MY_DATA_COPY.menuLabel}
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={onOpenFriendGroups}>
        <UsersIcon className={ICON.button} aria-hidden />
        Моите групи
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={onToggleGuidance}>
        <BookOpenIcon className={ICON.button} aria-hidden />
        {guidanceOn
          ? HOST_ONBOARDING_HOME.stopGuidance
          : HOST_ONBOARDING_HOME.helpAndGuidance}
      </DropdownMenuItem>
      <SubscriptionMenuItem />
    </>
  )
}

/** Абонамент, only while the billing switch is on. */
function SubscriptionMenuItem() {
  const hostPro = useHostProStatus()
  if (!hostPro?.enabled) return null
  return (
    <DropdownMenuItem asChild>
      <Link to="/abonament">
        <SparklesIcon className={ICON.button} aria-hidden />
        Абонамент
      </Link>
    </DropdownMenuItem>
  )
}

function CollapsibleHostSettingsSection({
  open,
  onOpenChange,
  ...handlers
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
} & React.ComponentProps<typeof HostSettingsMenuItems>) {
  return (
    <Collapsible open={open} onOpenChange={onOpenChange}>
      <CollapsibleTrigger asChild>
        <DropdownMenuItem
          aria-expanded={open}
          onSelect={(event) => {
            event.preventDefault()
          }}
        >
          <CogIcon className={ICON.button} aria-hidden />
          Още настройки
          <ChevronDownIcon
            className={cn(
              ICON.button,
              'ml-auto shrink-0 transition-transform duration-200',
              open && 'rotate-180',
            )}
            aria-hidden
          />
        </DropdownMenuItem>
      </CollapsibleTrigger>
      <CollapsibleContent className="overflow-hidden data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:slide-out-to-top-1 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:slide-in-from-top-1">
        <HostSettingsMenuItems {...handlers} />
      </CollapsibleContent>
    </Collapsible>
  )
}

export function AppHeaderMenu({
  showHostActions,
  isHomeRoute = false,
  billMenuItems = [],
  onBillAction,
  billMenuDialogs,
}: AppHeaderMenuProps) {
  const { theme, setTheme } = useTheme()
  const { openPaymentSettings } = usePaymentSettingsSheet()
  const { openFriendGroups } = useFriendGroupsSheet()
  const { startReplay, stopGuidance, guidanceOn } = useHostOnboarding()
  const [mounted, setMounted] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [moreSettingsOpen, setMoreSettingsOpen] = useState(false)
  const [dataOpen, setDataOpen] = useState(false)

  const visibleBillItems = billMenuItems.filter((item) => !item.hidden)

  useEffect(() => {
    setMounted(true)
  }, [])

  function handleMenuOpenChange(nextOpen: boolean) {
    setMenuOpen(nextOpen)
    if (!nextOpen) {
      setMoreSettingsOpen(false)
    }
  }

  const hostSettingsHandlers = {
    onOpenPaymentSettings: () => openPaymentSettings(),
    onOpenData: () => setDataOpen(true),
    onOpenFriendGroups: () => openFriendGroups(),
    onToggleGuidance: () => {
      if (guidanceOn) void stopGuidance()
      else startReplay()
    },
    guidanceOn,
  }

  return (
    <>
      <DropdownMenu open={menuOpen} onOpenChange={handleMenuOpenChange}>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="shrink-0 tap-feedback"
            aria-label="Настройки"
          >
            <MoreVerticalIcon />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          className="w-52 [&_[data-slot=dropdown-menu-item]]:cursor-pointer"
        >
          {visibleBillItems.length > 0 && onBillAction ? (
            <>
              <DropdownMenuLabel className="font-normal text-muted-foreground">
                Сметка
              </DropdownMenuLabel>
              {visibleBillItems.map((item) => (
                <BillMenuItem
                  key={item.id}
                  item={item}
                  onSelect={() => {
                    // Its dialogs live outside the menu: close the menu so
                    // nothing stays open behind them.
                    setMenuOpen(false)
                    onBillAction(item.id)
                  }}
                />
              ))}
              <DropdownMenuSeparator />
            </>
          ) : null}
          {mounted ? (
            <ThemeRocker
              theme={theme}
              onThemeChange={(mode) => setTheme(mode)}
            />
          ) : null}
          {showHostActions ? (
            <>
              <DropdownMenuSeparator />
              {isHomeRoute ? (
                <HostSettingsMenuItems {...hostSettingsHandlers} />
              ) : (
                <CollapsibleHostSettingsSection
                  open={moreSettingsOpen}
                  onOpenChange={setMoreSettingsOpen}
                  {...hostSettingsHandlers}
                />
              )}
            </>
          ) : null}
          <DropdownMenuSeparator />
          <DropdownMenuItem asChild>
            <a href={mailtoHref(SUPPORT_EMAIL, 'Онова за сметката')}>
              <MailIcon className={ICON.button} aria-hidden />
              Пиши ни
            </a>
          </DropdownMenuItem>
          <DropdownMenuItem asChild>
            <a href={HUB_HOME_URL}>
              <LayoutGridIcon className={ICON.button} aria-hidden />
              {HUB_HOME_LABEL}
            </a>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {billMenuDialogs}
      {showHostActions ? (
        <MountOnFirstOpen open={dataOpen} onClose={() => setDataOpen(false)}>
          <DataSheet open={dataOpen} onOpenChange={setDataOpen} />
        </MountOnFirstOpen>
      ) : null}
    </>
  )
}
