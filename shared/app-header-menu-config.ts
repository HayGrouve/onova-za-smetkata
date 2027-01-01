export type AppHeaderRouteContext =
  | 'home'
  | 'login'
  | 'subscription'
  | 'editor'
  | 'summary'
  | 'hostClaim'
  | 'guestJoin'
  | 'guestClaim'
  | 'guestPay'

export type AppHeaderMenuBillActionId =
  | 'shareJoinLink'
  | 'rotateShareToken'
  | 'finalizeBill'
  | 'deleteBill'
  | 'editBill'
  | 'shareBillText'
  | 'goToEditor'
  | 'toggleGuestsMayAdd'

export interface AppHeaderMenuItemDescriptor {
  id: AppHeaderMenuBillActionId
  label: string
  variant?: 'default' | 'destructive'
  disabled?: boolean
  /** Faded, but a tap works and says what is in the way. */
  blocked?: boolean
  hidden?: boolean
  /** Set on a switch: whether it is on. */
  checked?: boolean
}

export interface AppHeaderMenuConfigInput {
  routeContext: AppHeaderRouteContext
  billStatus?: 'draft' | 'final'
  participantCount: number
  /** Something still keeps the bill open (free Units, someone owes). */
  closeBlocked: boolean
  /** Guests may add their own seat from the link (absent counts as yes). */
  guestsMayAdd?: boolean
}

/** Never disabled: while it is blocked, the tap says why, as in the footer. */
function finalizeItem(
  input: AppHeaderMenuConfigInput,
): AppHeaderMenuItemDescriptor {
  const hidden = input.billStatus !== 'draft'
  return {
    id: 'finalizeBill',
    label: 'Приключи сметката',
    hidden,
    blocked: hidden ? undefined : input.closeBlocked,
  }
}

function shareJoinLinkItem(
  input: AppHeaderMenuConfigInput,
): AppHeaderMenuItemDescriptor {
  const hidden = input.billStatus === 'final'
  return {
    id: 'shareJoinLink',
    label: 'Сподели линка',
    hidden,
    disabled: hidden ? undefined : input.participantCount < 1,
  }
}

/** On a closed bill too: the way to withdraw a link that went around. */
function rotateShareTokenItem(
  input: AppHeaderMenuConfigInput,
): AppHeaderMenuItemDescriptor {
  return {
    id: 'rotateShareToken',
    label: 'Обнови линка',
    hidden: input.billStatus === undefined,
  }
}

function toggleGuestsMayAddItem(
  input: AppHeaderMenuConfigInput,
): AppHeaderMenuItemDescriptor {
  return {
    id: 'toggleGuestsMayAdd',
    label: 'Гостите могат да се добавят сами',
    hidden: input.billStatus !== 'draft',
    checked: input.guestsMayAdd !== false,
  }
}

function deleteBillItem(): AppHeaderMenuItemDescriptor {
  return {
    id: 'deleteBill',
    label: 'Изтрий',
    variant: 'destructive',
  }
}

function editBillItem(): AppHeaderMenuItemDescriptor {
  return {
    id: 'editBill',
    label: 'Редактирай',
  }
}

function shareBillTextItem(): AppHeaderMenuItemDescriptor {
  return {
    id: 'shareBillText',
    label: 'Сподели сметка',
  }
}

function goToEditorItem(
  input: AppHeaderMenuConfigInput,
): AppHeaderMenuItemDescriptor {
  const hidden = input.billStatus !== 'draft'
  return {
    id: 'goToEditor',
    label: 'Към редактора',
    hidden,
  }
}

export function buildAppHeaderMenuConfig(
  input: AppHeaderMenuConfigInput,
): AppHeaderMenuItemDescriptor[] {
  switch (input.routeContext) {
    case 'home':
    case 'login':
    case 'subscription':
    case 'guestJoin':
    case 'guestClaim':
    case 'guestPay':
      return []
    case 'editor':
      if (input.billStatus === 'final') {
        return [
          shareBillTextItem(),
          rotateShareTokenItem(input),
          deleteBillItem(),
        ]
      }
      return [
        shareJoinLinkItem(input),
        rotateShareTokenItem(input),
        toggleGuestsMayAddItem(input),
        finalizeItem(input),
        deleteBillItem(),
      ]
    case 'summary':
      if (input.billStatus === 'final') {
        return [
          shareBillTextItem(),
          rotateShareTokenItem(input),
          deleteBillItem(),
        ]
      }
      return [
        finalizeItem(input),
        editBillItem(),
        shareBillTextItem(),
        deleteBillItem(),
      ]
    case 'hostClaim':
      if (input.billStatus === 'final') {
        return [
          shareBillTextItem(),
          rotateShareTokenItem(input),
          deleteBillItem(),
        ]
      }
      return [
        shareJoinLinkItem(input),
        rotateShareTokenItem(input),
        toggleGuestsMayAddItem(input),
        goToEditorItem(input),
        deleteBillItem(),
      ]
  }
}

export function shouldShowBillMenuGroup(
  routeContext: AppHeaderRouteContext,
): boolean {
  return (
    routeContext === 'editor' ||
    routeContext === 'summary' ||
    routeContext === 'hostClaim'
  )
}
