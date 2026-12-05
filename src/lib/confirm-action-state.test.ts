import { describe, expect, it } from 'vitest'
import { createConfirmActionState } from './confirm-action-state'

const sample = {
  title: 'Test?',
  description: 'Desc',
  lead: '',
  reasons: [],
  confirmLabel: 'OK',
  cancelLabel: 'Cancel',
  secondaryLabel: null,
  variant: 'destructive' as const,
  typedConfirmation: null,
}

describe('createConfirmActionState', () => {
  it('resolves with the button that closed it', async () => {
    for (const choice of ['confirm', 'secondary'] as const) {
      const state = createConfirmActionState()
      const promise = state.requestConfirm(sample)
      expect(state.getPendingRequest()?.title).toBe('Test?')
      state.resolveConfirm(choice)
      await expect(promise).resolves.toBe(choice)
      expect(state.getPendingRequest()).toBeNull()
    }
  })

  it('resolves cancel on cancel', async () => {
    const state = createConfirmActionState()
    const promise = state.requestConfirm(sample)
    state.cancelConfirm()
    await expect(promise).resolves.toBe('cancel')
  })

  it('cancels a previous pending one', async () => {
    const state = createConfirmActionState()
    const first = state.requestConfirm(sample)
    const second = state.requestConfirm({ ...sample, title: 'Second?' })
    await expect(first).resolves.toBe('cancel')
    state.resolveConfirm('confirm')
    await expect(second).resolves.toBe('confirm')
  })
})
