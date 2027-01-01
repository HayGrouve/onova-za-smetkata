import { useNavigate, useRouter } from '@tanstack/react-router'
import { useConvex, useConvexAuth, useMutation } from 'convex/react'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useConfirmAction } from '#/components/confirm-action-provider.tsx'
import { useQuickBill } from '#/hooks/use-quick-bill.ts'
import { getConvexErrorMessage } from '#/lib/convex-error.ts'
import { getMoveToPhoneCopy } from '#/lib/destructive-action-copy.ts'
import { copyDraftToPhone, finishMove } from '#/lib/move-to-phone.ts'
import { saysOffline } from '#/lib/offline.ts'
import { readQuickBill } from '#/lib/quick-bill-storage.ts'
import { leftBehindByMove } from '../../shared/quick-bill-from-bill.ts'
import { api } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'

/**
 * „Без линк, подаваме си телефона“: asks once, writes the draft down as the
 * phone's Бърза сметка and goes there. The draft itself goes after that
 * (`useFinishMoveToPhone`), so nothing is lost in between.
 */
export function useMoveToPhone(
  billId: Id<'bills'>,
  /** Edits still on their way go out first; false when one did not. */
  saveEdits: () => Promise<boolean>,
) {
  const convex = useConvex()
  const navigate = useNavigate()
  const router = useRouter()
  const { confirm } = useConfirmAction()
  const [moving, setMoving] = useState(false)
  const movingRef = useRef(false)

  async function copy(): Promise<void> {
    if (!(await saveEdits())) return
    const [data, receipts, page] = await Promise.all([
      convex.query(api.bills.get, { billId }),
      convex.query(api.billReceipts.listReceipts, { billId }),
      // Its page too, so that from here on it opens with no connection.
      router.preloadRoute({ to: '/quick-bill', search: {} }),
    ])
    if (!page || page.some((match) => match.status === 'error')) {
      toast.error('Връзката прекъсна. Опитай пак.')
      return
    }
    const draft = { ...data, receipts }
    const sure = await confirm(
      getMoveToPhoneCopy({
        left: leftBehindByMove(draft),
        replaces: readQuickBill() !== null,
      }),
    )
    if (!sure) return
    if (!copyDraftToPhone(billId, draft)) {
      toast.error('Телефонът не можа да запази сметката. Тя остава с линк.')
      return
    }
    await navigate({ to: '/quick-bill', search: {}, replace: true })
  }

  async function move() {
    if (movingRef.current || saysOffline()) return
    movingRef.current = true
    setMoving(true)
    try {
      await copy()
    } catch (error) {
      toast.error(getConvexErrorMessage(error))
    } finally {
      movingRef.current = false
      setMoving(false)
    }
  }

  return { move, moving }
}

const REFUSED = {
  joined: 'Някой вече е на сметката, затова тя остава с линк.',
  changed: 'Сметката се промени от друг телефон, затова остава с линк.',
}

/** The same when the copy is in use already, so both stay. */
const BOTH_STAY = {
  joined:
    'Някой вече е на сметката с линк, затова и тя остава в „Отворени сметки“.',
  changed:
    'Сметката с линк се промени от друг телефон, затова и тя остава в „Отворени сметки“.',
}

/**
 * The draft behind a moved Бърза сметка goes from here: on its own page and
 * on Home, in case the phone closed in between.
 */
export function useFinishMoveToPhone() {
  const { isAuthenticated } = useConvexAuth()
  const finish = useMutation(api.moveToPhone.finish)
  const navigate = useNavigate()
  const router = useRouter()
  const waiting = useQuickBill()?.movedFrom?.billId

  useEffect(() => {
    if (!isAuthenticated || !waiting) return
    void finishMove(({ billId, content }) =>
      finish({ billId: billId as Id<'bills'>, content }),
    ).then(
      (refused) => {
        if (!refused) return
        toast.error((refused.kept ? BOTH_STAY : REFUSED)[refused.reason])
        // The copy is gone from its own page; Home lists the draft.
        if (refused.kept || router.history.location.pathname === '/') return
        void navigate({
          to: '/bills/$billId',
          params: { billId: refused.billId },
          search: { step: 1 },
          replace: true,
        })
      },
      // The draft is still there and so is the copy: the next visit asks again.
      (error: unknown) => console.warn('Draft not removed yet', error),
    )
  }, [isAuthenticated, waiting, finish, navigate, router])
}
