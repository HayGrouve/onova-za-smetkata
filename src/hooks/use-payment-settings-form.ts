import { useMutation } from 'convex/react'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { usePaymentSettings } from '#/components/bills/payment-settings-provider.tsx'
import {
  clearLegacyPaymentSettings,
  loadLegacyPaymentSettings,
} from '#/lib/payment-settings.ts'
import type { PaymentSettings } from '#/lib/payment-settings.ts'
import {
  formatPaymentSettingsErrors,
  parsePaymentSettingsInput,
} from '../../shared/payment-settings-schema.ts'
import type { PaymentSettingsField } from '../../shared/payment-settings-schema.ts'
import { api } from '../../convex/_generated/api'

export type PaymentSettingsValues = Record<PaymentSettingsField, string>

const EMPTY: PaymentSettingsValues = {
  revolutUsername: '',
  iban: '',
  recipientName: '',
}

function valuesOf(settings: PaymentSettings): PaymentSettingsValues {
  return {
    revolutUsername: settings.revolutUsername ?? '',
    iban: settings.iban ?? '',
    recipientName: settings.recipientName ?? '',
  }
}

/**
 * The Host's payment details as a form: „Настройки за плащане“ and the
 * question at sharing edit the same three fields.
 */
export function usePaymentSettingsForm(open: boolean) {
  const { settings } = usePaymentSettings()
  const saveSettings = useMutation(api.paymentSettings.save)
  const [values, setValues] = useState<PaymentSettingsValues>(EMPTY)
  const [errors, setErrors] = useState<
    Partial<Record<PaymentSettingsField, string>>
  >({})
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!open || settings === undefined) return
    setErrors({})
    if (settings?.revolutUsername || settings?.iban) {
      setValues(valuesOf(settings))
      return
    }
    // Details typed before they were kept on the account.
    const legacy = {
      ...valuesOf(loadLegacyPaymentSettings()),
      recipientName: settings?.recipientName ?? '',
    }
    setValues(legacy)
    if (!legacy.revolutUsername && !legacy.iban) return
    const parsed = parsePaymentSettingsInput(legacy)
    if (parsed.success) {
      void saveSettings(parsed.data).then(
        () => clearLegacyPaymentSettings(),
        () => undefined,
      )
    }
  }, [open, settings, saveSettings])

  function setValue(field: PaymentSettingsField, value: string) {
    setValues((current) => ({ ...current, [field]: value }))
    if (errors[field]) {
      setErrors((current) => ({ ...current, [field]: undefined }))
    }
  }

  /** Whether everything was fine and is now saved. */
  async function save(): Promise<boolean> {
    const parsed = parsePaymentSettingsInput(values)
    if (!parsed.success) {
      setErrors(formatPaymentSettingsErrors(parsed.error))
      return false
    }
    setErrors({})
    setSaving(true)
    try {
      await saveSettings(parsed.data)
      clearLegacyPaymentSettings()
      return true
    } catch {
      toast.error('Неуспешно запазване')
      return false
    } finally {
      setSaving(false)
    }
  }

  return {
    values,
    setValue,
    errors,
    setErrors,
    save,
    saving,
    ready: settings !== undefined,
  }
}
