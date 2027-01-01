import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
} from 'react'
import type { ReactNode } from 'react'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '#/components/ui/alert-dialog.tsx'
import { Button, buttonVariants } from '#/components/ui/button.tsx'
import { Input } from '#/components/ui/input.tsx'
import { Label } from '#/components/ui/label.tsx'
import { cn } from '#/lib/utils.ts'
import { LeaderRow } from '#/components/receipt/paper.tsx'
import type { ConfirmOptions } from '#/lib/destructive-action-copy.ts'
import { createConfirmActionState } from '#/lib/confirm-action-state.ts'
import type { ConfirmChoice } from '#/lib/confirm-action-state.ts'

type ConfirmActionContextValue = {
  /** true only for the main button. */
  confirm: (options: ConfirmOptions) => Promise<boolean>
  /** Which button closed it, for a dialog with `secondaryLabel`. */
  choose: (options: ConfirmOptions) => Promise<ConfirmChoice>
}

const ConfirmActionContext = createContext<ConfirmActionContextValue | null>(
  null,
)

export function ConfirmActionProvider({ children }: { children: ReactNode }) {
  const stateRef = useRef(createConfirmActionState())
  const [open, setOpen] = useState(false)
  const [request, setRequest] =
    useState<ReturnType<typeof stateRef.current.getPendingRequest>>(null)
  const [isConfirming, setIsConfirming] = useState(false)
  const [typed, setTyped] = useState('')

  const close = useCallback((choice: ConfirmChoice) => {
    stateRef.current.resolveConfirm(choice)
    setOpen(false)
    setRequest(null)
    setIsConfirming(false)
  }, [])

  const choose = useCallback(async (options: ConfirmOptions) => {
    const full = {
      title: options.title,
      description: options.description ?? '',
      lead: options.lead ?? '',
      reasons: options.reasons ?? [],
      rows: options.rows ?? [],
      confirmLabel: options.confirmLabel ?? 'Потвърди',
      cancelLabel:
        options.cancelLabel === null ? null : (options.cancelLabel ?? 'Отказ'),
      secondaryLabel: options.secondaryLabel ?? null,
      variant: options.variant ?? 'destructive',
      typedConfirmation: options.typedConfirmation ?? null,
    } as const

    setRequest(full)
    setTyped('')
    setOpen(true)
    setIsConfirming(false)
    return stateRef.current.requestConfirm(full)
  }, [])

  const confirm = useCallback(
    async (options: ConfirmOptions) => (await choose(options)) === 'confirm',
    [choose],
  )

  const value = useMemo(() => ({ confirm, choose }), [confirm, choose])
  const typedConfirmation = request?.typedConfirmation ?? null
  const typedMismatch =
    typedConfirmation !== null && typed !== typedConfirmation.expected

  return (
    <ConfirmActionContext.Provider value={value}>
      {children}
      <AlertDialog
        open={open}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && !isConfirming) close('cancel')
        }}
      >
        {/* A long list (thirty people) scrolls; the buttons stay. */}
        <AlertDialogContent className="max-h-[calc(100dvh-2rem)] max-w-lg grid-rows-[minmax(0,1fr)]">
          <AlertDialogHeader className="min-h-0 *:shrink-0 *:data-[slot=alert-dialog-description]:min-h-0 *:data-[slot=alert-dialog-description]:shrink *:data-[slot=alert-dialog-description]:overflow-y-auto *:data-[slot=alert-dialog-description]:overscroll-contain">
            <AlertDialogTitle>{request?.title}</AlertDialogTitle>
            {request?.rows.length ? (
              // Who and what, like lines on the receipt, then the note.
              <AlertDialogDescription asChild>
                <div className="scroll-more space-y-3">
                  <ul className="space-y-2 text-left text-foreground">
                    {request.rows.map((row) => (
                      <li key={row.key}>
                        <LeaderRow label={row.label} value={row.value} strong />
                      </li>
                    ))}
                  </ul>
                  <p>{request.description}</p>
                </div>
              </AlertDialogDescription>
            ) : request?.lead ? (
              // A bold first line, then the points under it, left-aligned.
              <AlertDialogDescription asChild>
                <div className="space-y-1.5 text-left">
                  <p className="font-semibold text-foreground">
                    {request.lead}
                  </p>
                  <ul className="space-y-1">
                    {request.reasons.map((reason) => (
                      <li key={reason}>{reason}</li>
                    ))}
                  </ul>
                </div>
              </AlertDialogDescription>
            ) : request?.reasons.length ? (
              // One reason per line, left-aligned with room between them.
              <AlertDialogDescription asChild>
                <ul className="space-y-2 text-left">
                  {request.reasons.map((reason) => (
                    <li key={reason}>{reason}</li>
                  ))}
                </ul>
              </AlertDialogDescription>
            ) : request?.description ? (
              <AlertDialogDescription>
                {request.description}
              </AlertDialogDescription>
            ) : null}
          </AlertDialogHeader>
          {typedConfirmation ? (
            <div className="flex flex-col gap-2">
              <Label htmlFor="confirm-action-typed">
                {typedConfirmation.label}
              </Label>
              <Input
                id="confirm-action-typed"
                value={typed}
                onChange={(event) => setTyped(event.target.value)}
                className="h-11"
                autoComplete="off"
                autoCapitalize="characters"
                autoCorrect="off"
                spellCheck={false}
                disabled={isConfirming}
              />
            </div>
          ) : null}
          <AlertDialogFooter>
            {request?.cancelLabel === null ? null : (
              <AlertDialogCancel disabled={isConfirming}>
                {request?.cancelLabel ?? 'Отказ'}
              </AlertDialogCancel>
            )}
            {request?.secondaryLabel ? (
              <Button
                type="button"
                variant="outline"
                disabled={isConfirming}
                onClick={() => {
                  setIsConfirming(true)
                  close('secondary')
                }}
              >
                {request.secondaryLabel}
              </Button>
            ) : null}
            <AlertDialogAction
              disabled={isConfirming || typedMismatch}
              aria-busy={isConfirming}
              className={cn(
                request?.variant === 'destructive' &&
                  buttonVariants({ variant: 'destructive' }),
              )}
              onClick={(event) => {
                event.preventDefault()
                setIsConfirming(true)
                close('confirm')
              }}
            >
              {request?.confirmLabel ?? 'Потвърди'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </ConfirmActionContext.Provider>
  )
}

export function useConfirmAction() {
  const ctx = useContext(ConfirmActionContext)
  if (!ctx) {
    throw new Error(
      'useConfirmAction must be used within ConfirmActionProvider',
    )
  }
  return ctx
}
