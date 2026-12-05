import type { ConfirmOptions } from '#/lib/destructive-action-copy.ts'

export type ConfirmRequest = Required<ConfirmOptions>

/** Which button closed the dialog; Esc, outside or a newer dialog cancel. */
export type ConfirmChoice = 'confirm' | 'secondary' | 'cancel'

type Pending = {
  request: ConfirmRequest
  resolve: (choice: ConfirmChoice) => void
}

export function createConfirmActionState() {
  let pending: Pending | null = null

  function requestConfirm(request: ConfirmRequest): Promise<ConfirmChoice> {
    if (pending) {
      pending.resolve('cancel')
    }
    return new Promise<ConfirmChoice>((resolve) => {
      pending = { request, resolve }
    })
  }

  function resolveConfirm(choice: ConfirmChoice) {
    if (!pending) return
    pending.resolve(choice)
    pending = null
  }

  function cancelConfirm() {
    resolveConfirm('cancel')
  }

  function getPendingRequest(): ConfirmRequest | null {
    return pending?.request ?? null
  }

  return {
    requestConfirm,
    resolveConfirm,
    cancelConfirm,
    getPendingRequest,
  }
}
