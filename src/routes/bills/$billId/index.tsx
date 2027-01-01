import { createFileRoute } from '@tanstack/react-router'
import { useQuery } from 'convex/react'
import { useEffect, useState } from 'react'
import { withReducedMotion } from '#/components/motion-root.tsx'
import { BillAdvancedSettings } from '#/components/bills/bill-advanced-settings.tsx'
import { ExtraFields } from '#/components/bills/extra-fields.tsx'
import { OcrActivityBar } from '#/components/bills/ocr-activity-bar.tsx'
import { ParticipantList } from '#/components/bills/participant-list.tsx'
import { ReceiptScanReviewSheet } from '#/components/bills/receipt-scan-review-sheet.tsx'
import { TipField } from '#/components/bills/tip-field.tsx'
import type { BillStep } from '#/lib/bill-steps.ts'
import { AssembleLines } from '#/components/host/assemble-lines.tsx'
import { Fold } from '#/components/host/fold.tsx'
import { HostBillView } from '#/components/host/host-bill-view.tsx'
import { GuidanceBar } from '#/components/host-onboarding/guidance-bar.tsx'
import { BillHeaderTitleSync } from '#/components/layout/bill-header-title.tsx'
import { Rule } from '#/components/receipt/paper.tsx'
import { ReceiptLoading } from '#/components/receipt/receipt-states.tsx'
import { phaseForStep, stepForPhase } from '#/components/receipt/timeline.tsx'
import { Button } from '#/components/ui/button.tsx'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '#/components/ui/dialog.tsx'
import { useBillEditorController } from '#/hooks/use-bill-editor-controller.ts'
import {
  nextBillStop,
  useFinalBillSteps,
} from '#/hooks/use-final-bill-steps.ts'
import { useMoveToPhone } from '#/hooks/use-move-to-phone.ts'
import { useRequireHostAuth } from '#/hooks/use-require-host-auth.ts'
import { buildNoIndexHead } from '#/lib/site-meta.ts'
import {
  clampBillEditorStep,
  fromBillEditorDateInputValue,
} from '../../../../shared/bill-editing-controller.ts'
import { percentBaseCents } from '../../../../shared/bill-extras.ts'
import { shownBillName } from '../../../../shared/default-bill-name.ts'
import { validateBillMetadataField } from '../../../../shared/bill-metadata-schema.ts'
import type { FunctionReturnType } from 'convex/server'
import { api } from '../../../../convex/_generated/api'
import type { Id } from '../../../../convex/_generated/dataModel'

type BillData = NonNullable<FunctionReturnType<typeof api.bills.get>>

export const Route = createFileRoute('/bills/$billId/')({
  validateSearch: (search: Record<string, unknown>) => ({
    step: clampBillEditorStep(search.step),
  }),
  head: () => buildNoIndexHead('Сметка'),
  component: withReducedMotion(BillEditor),
})

function BillEditor() {
  const params = Route.useParams()
  const billId = params.billId as Id<'bills'>
  const { isAuthenticated, isLoading: authLoading } = useRequireHostAuth(
    `/bills/${billId}`,
  )
  const data = useQuery(api.bills.get, isAuthenticated ? { billId } : 'skip')

  if (authLoading || !isAuthenticated) {
    return <ReceiptLoading lines={7} />
  }

  if (data === undefined) {
    return <BillEditorSkeleton />
  }

  return <BillEditorContent billId={billId} data={data} />
}

function BillEditorSkeleton() {
  return <ReceiptLoading lines={7} />
}

function BillEditorContent({
  billId,
  data,
}: {
  billId: Id<'bills'>
  data: BillData
}) {
  const { step } = Route.useSearch()
  const navigate = Route.useNavigate()

  function goToStep(next: BillStep, options?: { resetScroll?: boolean }) {
    void navigate({
      search: { step: next },
      state: next === step ? true : nextBillStop,
      resetScroll: options?.resetScroll ?? true,
    })
  }

  useFinalBillSteps(billId, data.bill.status, step)

  const editor = useBillEditorController({ billId, data, step, goToStep })
  const {
    bill,
    participants,
    items,
    labels,
    metadata,
    amountsKey,
    fieldErrors,
    derived,
    onboardingActive,
    receiptUploaded,
    guidanceBar,
    guidanceFocus,
    receiptScan,
    clearFieldError,
    scheduleValidatedSave,
    handleTipValidCents,
    handleExtraCents,
    forgetAmount,
    setMetadata,
    setFieldErrors,
    setAddGuestFocused,
    saveEdits,
  } = editor

  // Step 2 is the people of the same receipt: open them and bring them up.
  const [peopleOpen, setPeopleOpen] = useState(step === 2)
  useEffect(() => {
    if (step !== 2) return
    setPeopleOpen(true)
    const frame = window.requestAnimationFrame(() => {
      const people = document.getElementById('bill-people')
      people?.scrollIntoView({ behavior: 'smooth', block: 'start' })
      people?.focus({ preventScroll: true })
    })
    return () => window.cancelAnimationFrame(frame)
  }, [step])

  const mayMove = useQuery(
    api.moveToPhone.possible,
    bill.status === 'draft' && step <= 2 ? { billId } : 'skip',
  )
  const { move, moving } = useMoveToPhone(billId, saveEdits)
  // Everything is read and checked: what the phone copies is the whole bill.
  const canMove =
    mayMove === true && items.length > 0 && !receiptScan.status.quietDock

  const [extrasOpen, setExtrasOpen] = useState(false)

  // Closed from „Маса“: no other step shows on the way to its one page.
  const phase = bill.status === 'final' ? 'settle' : phaseForStep(step)
  // Names are optional: Guests add themselves from the link, and a bill with
  // no restaurant goes on as „Сметка 31.12“.
  const noLinesYet =
    receiptScan.status.tone === 'busy'
      ? 'Още четем бележката.'
      : 'Добави поне един ред.'
  const blockers = items.length === 0 ? [noLinesYet] : []

  const restaurantField = (
    <div>
      <label htmlFor="restaurantName" className="sr-only">
        Име на заведението
      </label>
      <textarea
        id="restaurantName"
        rows={1}
        value={metadata.restaurantName}
        onChange={(event) => {
          // One name on as many lines as it needs, never a line break in it.
          const value = event.target.value.replace(/\s*\n\s*/g, ' ')
          setMetadata((prev) => ({ ...prev, restaurantName: value }))
          if (fieldErrors.restaurantName) clearFieldError('restaurantName')
          scheduleValidatedSave('restaurantName', value)
        }}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
          event.preventDefault()
          event.currentTarget.blur()
        }}
        enterKeyHint="done"
        // „Сметка 31.12“ until a name is typed or read from a receipt.
        placeholder={
          bill.restaurantNameIsDefault ? bill.restaurantName : 'Заведение'
        }
        className="paper-input paper-input-quiet field-sizing-content block resize-none font-display text-[22px] leading-[1.15] font-bold uppercase"
        aria-invalid={Boolean(fieldErrors.restaurantName)}
        aria-describedby={
          fieldErrors.restaurantName
            ? 'restaurantName-error restaurantName-hint'
            : 'restaurantName-hint'
        }
      />
      {fieldErrors.restaurantName ? (
        <p
          id="restaurantName-error"
          className="mt-1 text-[11px] font-semibold text-destructive"
        >
          {fieldErrors.restaurantName}
        </p>
      ) : null}
      <p id="restaurantName-hint" className="sr-only">
        По желание. Попълва се от снимката, гостите го виждат.
      </p>
    </div>
  )

  // Nothing to tip or take off an empty bill, unless it already has some.
  const extras =
    items.length > 0 ||
    (bill.tipCents ?? 0) +
      (bill.discountCents ?? 0) +
      (bill.serviceCents ?? 0) >
      0 ? (
      <>
        <TipField
          key={`tip-${bill._id}-${amountsKey}`}
          itemsSubtotalCents={percentBaseCents(
            'tip',
            derived.itemsSubtotalCents,
            bill,
          )}
          linesCents={derived.itemsSubtotalCents}
          value={metadata.tip}
          onValueChange={(value) => {
            setMetadata((prev) => ({ ...prev, tip: value }))
            if (fieldErrors.tip) clearFieldError('tip')
            const validated = validateBillMetadataField('tip', value)
            if (!validated.ok) {
              setFieldErrors((prev) => ({ ...prev, tip: validated.message }))
              forgetAmount('tip')
              return
            }
            clearFieldError('tip')
          }}
          onValidCents={handleTipValidCents}
          error={fieldErrors.tip}
          onClearError={() => clearFieldError('tip')}
          aside={
            <Button
              type="button"
              variant="link"
              className="h-11 px-0 text-[12px] font-normal text-ink-muted"
              aria-expanded={extrasOpen}
              onClick={() => setExtrasOpen((open) => !open)}
            >
              Отстъпка или такса
            </Button>
          }
        />
        {extrasOpen ? (
          <div className="mt-3">
            <ExtraFields
              key={`extras-${bill._id}-${amountsKey}`}
              linesCents={derived.itemsSubtotalCents}
              discountCents={bill.discountCents ?? 0}
              serviceCents={bill.serviceCents ?? 0}
              onChange={handleExtraCents}
              onInvalid={forgetAmount}
            />
          </div>
        ) : null}
        <Rule />
      </>
    ) : null

  const folds = (
    <div className="divide-y divide-rule">
      <section
        id="bill-people"
        aria-label="Кой беше на масата?"
        tabIndex={-1}
        className="scroll-mt-24 outline-none"
      >
        <Fold
          title="Кой беше на масата?"
          detail={participants.length > 1 ? participants.length : 'по желание'}
          open={peopleOpen}
          onOpenChange={setPeopleOpen}
        >
          {bill.guestsMayAdd !== false && bill.status === 'draft' ? (
            <p className="mb-2 text-[11px] text-ink-muted">
              По желание. Гостите могат да се добавят сами от линка.
            </p>
          ) : null}
          <ParticipantList
            billId={billId}
            participants={participants}
            labels={labels}
            hostParticipantId={bill.hostParticipantId}
            readOnly={bill.status === 'final'}
            suggestedGroupName={
              bill.restaurantNameIsDefault ? '' : bill.restaurantName
            }
            participantsGuidance={
              onboardingActive
                ? {
                    focus: guidanceFocus,
                    onAddGuestFocusChange: setAddGuestFocused,
                  }
                : undefined
            }
          />
        </Fold>
      </section>
      <BillAdvancedSettings
        note={metadata.note}
        date={metadata.date}
        noteError={fieldErrors.note}
        dateError={fieldErrors.date}
        onNoteChange={(value) => {
          setMetadata((prev) => ({ ...prev, note: value }))
          if (fieldErrors.note) clearFieldError('note')
          scheduleValidatedSave('note', value)
        }}
        onDateChange={(value) => {
          setMetadata((prev) => ({ ...prev, date: value }))
          if (fieldErrors.date) clearFieldError('date')
          scheduleValidatedSave('date', value, {
            dateMs: fromBillEditorDateInputValue(value),
          })
        }}
      />
    </div>
  )

  const assembleBody = (
    <AssembleLines
      billId={billId}
      items={items}
      bill={bill}
      receiptScan={receiptScan}
      receiptUploaded={receiptUploaded}
      guidanceFocus={guidanceFocus}
      extras={extras}
      folds={folds}
    />
  )

  return (
    <>
      <OcrActivityBar
        isUploading={receiptScan.isUploading}
        isScanning={receiptScan.isScanning}
      />
      <BillHeaderTitleSync title={shownBillName(bill)} />
      <HostBillView
        billId={billId}
        data={data}
        phase={phase}
        onPhase={(next) => goToStep(stepForPhase(next))}
        onAddPeople={() => goToStep(2)}
        guidance={guidanceBar ? <GuidanceBar {...guidanceBar} /> : null}
        guidanceFocus={onboardingActive ? guidanceFocus : undefined}
        assemble={{
          title: restaurantField,
          body: assembleBody,
          blockers,
          // Straight from the lines to the table and its QR code: the people
          // folded below are optional.
          primary: {
            label: 'Покажи QR кода',
            onClick: () => goToStep(3),
            ready: blockers.length === 0,
            // Steps back (outlined) while photos are being read or need a check.
            quiet: receiptScan.status.quietDock,
          },
          below: canMove ? (
            <Button
              type="button"
              variant="link"
              className="mt-1 -mb-1.5 h-11 w-full text-[13px]"
              disabled={moving}
              onClick={() => void move()}
            >
              Без линк, подаваме си телефона
            </Button>
          ) : null,
          popToken: guidanceFocus.nextButtonPopToken,
          onPopEnd: guidanceFocus.onNextButtonPopEnd,
        }}
      />

      <Dialog
        open={receiptScan.preScanDialogOpen}
        onOpenChange={receiptScan.setPreScanDialogOpen}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Вече има редове на бележката</DialogTitle>
            <DialogDescription>
              Да добавим ли разпознатите редове към тези, или да ги заменим?
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => receiptScan.setPreScanDialogOpen(false)}
            >
              Отказ
            </Button>
            <Button
              variant="outline"
              onClick={() => void receiptScan.handlePreScanChoice('replace')}
            >
              Замени
            </Button>
            <Button onClick={() => void receiptScan.handlePreScanChoice('add')}>
              Добави
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {receiptScan.activeScanId && (
        <ReceiptScanReviewSheet
          open={receiptScan.reviewSheetOpen}
          onOpenChange={receiptScan.setReviewSheetOpen}
          importMode={receiptScan.importMode}
          receiptPosition={receiptScan.reviewReceiptPosition}
          receiptUrl={receiptScan.reviewReceiptUrl}
          duplicateOfNumber={receiptScan.reviewDuplicateNumber}
          besideOwnLines={receiptScan.reviewBesideOwnLines}
          asksCurrency={receiptScan.reviewAsksCurrency}
          allowsImport={receiptScan.allowsReviewImport}
          onImportSuccess={receiptScan.handleReviewImported}
          onRemovePhoto={receiptScan.removeReviewedPhoto}
          scanId={receiptScan.activeScanId}
          scanReviewGuidance={onboardingActive ? guidanceFocus : undefined}
        />
      )}
    </>
  )
}
