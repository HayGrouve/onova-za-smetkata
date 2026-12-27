import { useMutation, useQuery } from 'convex/react'
import { PlusIcon, Trash2Icon, UsersIcon, XIcon } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { toast } from 'sonner'
import { useConfirmAction } from '#/components/confirm-action-provider.tsx'
import { Button } from '#/components/ui/button.tsx'
import { Input } from '#/components/ui/input.tsx'
import { Label } from '#/components/ui/label.tsx'
import {
  Sheet,
  SheetContent,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from '#/components/ui/sheet.tsx'
import { ICON } from '#/lib/app-icons.ts'
import {
  getFriendGroupDeleteCopy,
  getFriendGroupMemberRemoveCopy,
} from '#/lib/destructive-action-copy.ts'
import { getConvexErrorMessage } from '#/lib/convex-error.ts'
import { useSubscriptionPaywall } from '#/components/subscription/subscription-provider.tsx'
import {
  formatFriendGroupErrors,
  parseFriendGroupInput,
} from '../../../shared/friend-group-schema.ts'
import { api } from '../../../convex/_generated/api'
import type { Id } from '../../../convex/_generated/dataModel'
import { focusContentInsteadOfField } from '#/lib/dialog-focus.ts'
import {
  parseParticipantName,
  participantNameKey,
} from '../../../shared/participant-schema.ts'

const EMPTY_MEMBER_NAMES: string[] = []

export interface FriendGroupEditorSheetProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  groupId?: Id<'friendGroups'>
  initialName?: string
  initialMemberNames?: string[]
  onSaved?: () => void
}

export function FriendGroupEditorSheet({
  open,
  onOpenChange,
  groupId,
  initialName = '',
  initialMemberNames = EMPTY_MEMBER_NAMES,
  onSaved,
}: FriendGroupEditorSheetProps) {
  const existing = useQuery(
    api.friendGroups.get,
    open && groupId ? { groupId } : 'skip',
  )
  const createGroup = useMutation(api.friendGroups.create)
  const updateGroup = useMutation(api.friendGroups.update)
  const removeGroup = useMutation(api.friendGroups.remove)
  const { confirm } = useConfirmAction()
  const { handleMutationError } = useSubscriptionPaywall()

  const [name, setName] = useState('')
  const [memberNames, setMemberNames] = useState<string[]>([])
  const [memberInput, setMemberInput] = useState('')
  const [fieldErrors, setFieldErrors] = useState<{
    name?: string
    memberNames?: string
  }>({})
  const [saving, setSaving] = useState(false)
  const [deleting, setDeleting] = useState(false)

  const isEdit = groupId !== undefined
  const wasOpenRef = useRef(false)

  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false
      return
    }

    const justOpened = !wasOpenRef.current
    wasOpenRef.current = true
    if (!justOpened) return

    setFieldErrors({})
    setMemberInput('')

    if (!isEdit) {
      setName(initialName)
      setMemberNames([...initialMemberNames])
    }
  }, [open, isEdit, initialName, initialMemberNames])

  useEffect(() => {
    if (!open || !isEdit || existing === undefined) return

    if (existing === null) {
      setName('')
      setMemberNames([])
      return
    }

    setName(existing.name)
    setMemberNames(existing.memberNames)
  }, [open, isEdit, existing])

  /** The members with the typed name among them, or why it cannot join. */
  function membersWithTyped():
    { ok: true; names: string[] } | { ok: false; message: string } {
    const trimmed = memberInput.trim()
    if (!trimmed) return { ok: true, names: memberNames }
    const parsedName = parseParticipantName(trimmed)
    if (!parsedName.success) {
      return {
        ok: false,
        message: parsedName.error.issues[0]?.message ?? 'Невалидно име',
      }
    }
    const key = participantNameKey(trimmed)
    if (memberNames.some((member) => participantNameKey(member) === key)) {
      return { ok: false, message: 'Името вече е в групата' }
    }
    return { ok: true, names: [...memberNames, trimmed] }
  }

  function addMember() {
    if (!memberInput.trim()) return
    const members = membersWithTyped()
    if (!members.ok) {
      setFieldErrors((prev) => ({ ...prev, memberNames: members.message }))
      return
    }
    setFieldErrors((prev) => ({ ...prev, memberNames: undefined }))
    setMemberNames(members.names)
    setMemberInput('')
  }

  async function removeMemberWithConfirm(index: number) {
    const memberName = memberNames[index]
    if (!memberName) return
    const confirmed = await confirm(getFriendGroupMemberRemoveCopy(memberName))
    if (!confirmed) return
    removeMember(index)
  }

  function removeMember(index: number) {
    setMemberNames((prev) => prev.filter((_, i) => i !== index))
  }

  function handleMemberSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    addMember()
  }

  async function handleSave() {
    // A name still in the field counts: Запази must not drop it silently.
    const members = membersWithTyped()
    const names = members.ok ? members.names : memberNames
    const parsed = parseFriendGroupInput({ name, memberNames: names })
    if (!members.ok) {
      setFieldErrors({
        name: parsed.success
          ? undefined
          : formatFriendGroupErrors(parsed.error).name,
        memberNames: members.message,
      })
      return
    }
    if (!parsed.success) {
      // Per-member errors have no field of their own: name the member in the
      // list's message, or Запази would silently do nothing.
      const errors = formatFriendGroupErrors(parsed.error)
      const [badIndex, badMessage] =
        Object.entries(errors.memberNameAt ?? {})[0] ?? []
      setFieldErrors({
        name: errors.name,
        memberNames:
          errors.memberNames ??
          (badMessage
            ? `„${names[Number(badIndex)]}“: ${badMessage}`
            : undefined),
      })
      return
    }

    setFieldErrors({})
    setSaving(true)
    try {
      if (isEdit && groupId) {
        await updateGroup({
          groupId,
          name: parsed.data.name,
          memberNames: parsed.data.memberNames,
        })
        toast.success('Групата е запазена')
      } else {
        await createGroup({
          name: parsed.data.name,
          memberNames: parsed.data.memberNames,
        })
        toast.success('Групата е създадена')
      }
      onOpenChange(false)
      onSaved?.()
    } catch (error) {
      if (!handleMutationError(error)) {
        toast.error(getConvexErrorMessage(error))
      }
    } finally {
      setSaving(false)
    }
  }

  async function handleDeleteWithConfirm() {
    const groupName = existing?.name ?? 'групата'
    const confirmed = await confirm(getFriendGroupDeleteCopy(groupName))
    if (!confirmed) return
    await handleDelete()
  }

  async function handleDelete() {
    if (!groupId) return
    setDeleting(true)
    try {
      await removeGroup({ groupId })
      toast.success('Групата е изтрита')
      onOpenChange(false)
      onSaved?.()
    } catch (error) {
      toast.error(getConvexErrorMessage(error))
    } finally {
      setDeleting(false)
    }
  }

  const title = isEdit ? 'Редактирай група' : 'Нова група'

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="bottom"
        className="mx-auto max-w-lg rounded-t-xl"
        onOpenAutoFocus={focusContentInsteadOfField}
      >
        <SheetHeader>
          <SheetTitle className="flex items-center gap-2">
            <UsersIcon className={ICON.section} aria-hidden />
            {title}
          </SheetTitle>
        </SheetHeader>

        <div className="flex flex-col gap-4 px-4">
          <div className="flex flex-col gap-2">
            <Label htmlFor="friend-group-name">Име на групата</Label>
            <Input
              id="friend-group-name"
              value={name}
              onChange={(e) => {
                setName(e.target.value)
                if (fieldErrors.name) {
                  setFieldErrors((prev) => ({ ...prev, name: undefined }))
                }
              }}
              placeholder="Работа обяд"
              autoComplete="off"
              aria-invalid={Boolean(fieldErrors.name)}
              aria-describedby={
                fieldErrors.name ? 'friend-group-name-error' : undefined
              }
            />
            {fieldErrors.name ? (
              <p
                id="friend-group-name-error"
                className="text-sm text-destructive"
              >
                {fieldErrors.name}
              </p>
            ) : null}
          </div>

          <div className="flex flex-col gap-2">
            <Label htmlFor="friend-group-member">Участници в групата</Label>
            <div className="flex flex-wrap gap-2">
              {memberNames.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  Добави поне един участник.
                </p>
              ) : null}
              {memberNames.map((member, index) => (
                <span
                  key={`${member}-${index}`}
                  className="flex h-9 items-center gap-1.5 rounded-full border bg-secondary/60 pr-1 pl-3 text-sm"
                >
                  {member}
                  <button
                    type="button"
                    aria-label={`Премахни ${member}`}
                    className="flex min-h-11 min-w-11 items-center justify-center rounded-full text-muted-foreground hover:bg-secondary hover:text-foreground"
                    onClick={() => void removeMemberWithConfirm(index)}
                  >
                    <XIcon className="size-4" />
                  </button>
                </span>
              ))}
            </div>
            <form className="flex gap-2" onSubmit={handleMemberSubmit}>
              <Input
                id="friend-group-member"
                value={memberInput}
                onChange={(e) => {
                  setMemberInput(e.target.value)
                  if (fieldErrors.memberNames) {
                    setFieldErrors((prev) => ({
                      ...prev,
                      memberNames: undefined,
                    }))
                  }
                }}
                placeholder="Име на участник"
                className="h-11 flex-1"
                autoComplete="off"
                aria-invalid={Boolean(fieldErrors.memberNames)}
                aria-describedby={
                  fieldErrors.memberNames
                    ? 'friend-group-member-error'
                    : undefined
                }
              />
              <Button
                type="submit"
                variant="outline"
                className="h-11"
                disabled={!memberInput.trim()}
              >
                <PlusIcon className={ICON.button} aria-hidden />
                Добави
              </Button>
            </form>
            {fieldErrors.memberNames ? (
              <p
                id="friend-group-member-error"
                className="text-sm text-destructive"
              >
                {fieldErrors.memberNames}
              </p>
            ) : null}
          </div>
        </div>

        <SheetFooter className="flex-col gap-2 sm:flex-col">
          <Button
            type="button"
            className="w-full"
            onClick={() => void handleSave()}
            disabled={saving || (isEdit && existing === undefined)}
          >
            {saving ? 'Запазване...' : 'Запази'}
          </Button>
          {isEdit ? (
            <Button
              type="button"
              variant="destructive"
              className="w-full"
              onClick={() => void handleDeleteWithConfirm()}
              disabled={deleting}
            >
              <Trash2Icon className={ICON.button} aria-hidden />
              {deleting ? 'Изтриване...' : 'Изтрий групата'}
            </Button>
          ) : null}
        </SheetFooter>
      </SheetContent>
    </Sheet>
  )
}
