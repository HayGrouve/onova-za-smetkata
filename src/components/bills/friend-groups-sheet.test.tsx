// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { Sheet, SheetContent, SheetTitle } from '#/components/ui/sheet.tsx'
import { closeLayersLeftBehind } from '#/hooks/use-back-closes.ts'
import { FriendGroupsSheet } from './friend-groups-sheet.tsx'

vi.mock('convex/react', () => ({ useQuery: () => [] }))
vi.mock('#/components/bills/friend-group-editor-sheet.tsx', () => ({
  FriendGroupEditorSheet: (props: {
    open: boolean
    onOpenChange: (open: boolean) => void
  }) => (
    <Sheet open={props.open} onOpenChange={props.onOpenChange}>
      <SheetContent aria-describedby={undefined}>
        <SheetTitle>Редактор</SheetTitle>
      </SheetContent>
    </Sheet>
  ),
}))

function Groups() {
  const [open, setOpen] = useState(true)
  return <FriendGroupsSheet open={open} onOpenChange={setOpen} />
}

beforeEach(() => {
  window.history.replaceState(null, '', '/bill')
  render(<Groups />)
  fireEvent.click(screen.getByText('Нова група'))
  expect(screen.queryByText('Моите групи')).toBeNull()
  expect(screen.queryByText('Редактор')).not.toBeNull()
})
afterEach(cleanup)

it('closing the editor brings the list back', () => {
  fireEvent.keyDown(screen.getByText('Редактор'), { key: 'Escape' })
  expect(screen.queryByText('Редактор')).toBeNull()
  expect(screen.queryByText('Моите групи')).not.toBeNull()
})

it('leaving the page closes the editor and does not open the list over the next one', () => {
  window.history.replaceState(null, '', '/')
  act(closeLayersLeftBehind)
  expect(screen.queryByText('Редактор')).toBeNull()
  expect(screen.queryByText('Моите групи')).toBeNull()
})
