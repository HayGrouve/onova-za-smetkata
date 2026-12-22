import { CopyIcon } from 'lucide-react'
import { useId } from 'react'
import type { ComponentProps, ReactNode } from 'react'
import { toast } from 'sonner'
import { Button } from '#/components/ui/button.tsx'
import { Input } from '#/components/ui/input.tsx'
import { Label } from '#/components/ui/label.tsx'
import type { usePaymentSettingsForm } from '#/hooks/use-payment-settings-form.ts'
import { ICON } from '#/lib/app-icons.ts'
import { copyToClipboard } from '#/lib/copy-to-clipboard.ts'
import {
  PAYMENT_SETTINGS_COPY as C,
  normalizeRevolutUsername,
} from '../../../shared/payment-settings-schema.ts'
import type { PaymentSettingsField } from '../../../shared/payment-settings-schema.ts'

type Form = ReturnType<typeof usePaymentSettingsForm>

function Field({
  details,
  field,
  label,
  hint,
  after,
  ...input
}: {
  details: Form
  field: PaymentSettingsField
  label: string
  hint?: string
  after?: ReactNode
} & ComponentProps<typeof Input>) {
  const id = useId()
  const error = details.errors[field]
  const described = error || hint ? `${id}-note` : undefined
  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor={id}>{label}</Label>
      <div className="flex gap-2">
        <Input
          id={id}
          value={details.values[field]}
          onChange={(event) => details.setValue(field, event.target.value)}
          className="h-11 min-w-0 flex-1"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          aria-invalid={Boolean(error)}
          aria-describedby={described}
          {...input}
        />
        {after}
      </div>
      {error ? (
        <p id={described} className="text-xs text-destructive">
          {error}
        </p>
      ) : hint ? (
        <p id={described} className="text-xs text-muted-foreground">
          {hint}
        </p>
      ) : null}
    </div>
  )
}

/** Revolut, IBAN and „Получател“, as both payment sheets show them. */
export function PaymentSettingsFields({ form }: { form: Form }) {
  const iban = form.values.iban.trim()
  return (
    <div className="flex flex-col gap-4 px-4">
      <Field
        details={form}
        field="revolutUsername"
        label={C.revolut}
        placeholder="username"
        autoCapitalize="none"
        // A pasted „revolut.me/name“ link or „@name“ turns into the name.
        onBlur={() =>
          form.setValue(
            'revolutUsername',
            normalizeRevolutUsername(form.values.revolutUsername),
          )
        }
      />
      <Field
        details={form}
        field="iban"
        label="IBAN"
        placeholder="BG00XXXX00000000000000"
        autoCapitalize="characters"
        after={
          // Icon only: the field keeps the width a whole IBAN needs.
          <Button
            type="button"
            variant="outline"
            size="icon"
            className="shrink-0"
            aria-label="Копирай IBAN"
            disabled={!iban}
            onClick={() =>
              void copyToClipboard(iban).then((copied) =>
                copied
                  ? toast.success('IBAN е копиран')
                  : toast.error('Неуспешно копиране'),
              )
            }
          >
            <CopyIcon className={ICON.button} aria-hidden />
          </Button>
        }
      />
      <Field
        details={form}
        field="recipientName"
        label={C.recipient}
        hint={C.recipientHint}
        autoCapitalize="words"
      />
    </div>
  )
}
