import { useEffect, useState } from 'react'
import { Fold } from '#/components/host/fold.tsx'
import { Input } from '#/components/ui/input.tsx'
import { Label } from '#/components/ui/label.tsx'
import {
  readBillAdvancedSettingsOpen,
  writeBillAdvancedSettingsOpen,
} from '#/lib/bill-advanced-settings-storage.ts'

export function BillAdvancedSettings({
  note,
  date,
  noteError,
  dateError,
  onNoteChange,
  onDateChange,
}: {
  note: string
  date: string
  noteError?: string
  dateError?: string
  onNoteChange: (value: string) => void
  onDateChange: (value: string) => void
}) {
  const [open, setOpen] = useState(false)

  useEffect(() => {
    setOpen(readBillAdvancedSettingsOpen())
  }, [])

  function handleOpenChange(nextOpen: boolean) {
    setOpen(nextOpen)
    writeBillAdvancedSettingsOpen(nextOpen)
  }

  return (
    <Fold title="Дата и бележка" open={open} onOpenChange={handleOpenChange}>
      <div className="flex flex-col gap-3">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="note">Бележка</Label>
          <Input
            id="note"
            value={note}
            onChange={(e) => onNoteChange(e.target.value)}
            placeholder="Незадължителна бележка"
            className="h-11"
            aria-invalid={Boolean(noteError)}
            aria-describedby={noteError ? 'note-error' : undefined}
          />
          {noteError ? (
            <p id="note-error" className="text-xs text-destructive">
              {noteError}
            </p>
          ) : null}
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="date">Дата</Label>
          <Input
            id="date"
            type="date"
            value={date}
            onChange={(e) => onDateChange(e.target.value)}
            className="h-11"
            aria-invalid={Boolean(dateError)}
            aria-describedby={dateError ? 'date-error' : undefined}
          />
          {dateError ? (
            <p id="date-error" className="text-xs text-destructive">
              {dateError}
            </p>
          ) : null}
        </div>
      </div>
    </Fold>
  )
}
