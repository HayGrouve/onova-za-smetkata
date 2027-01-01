import { expect, it } from 'vitest'
import { closeQuestionOfBill } from './close-blockers.ts'

it('asks the same before closing from the dock and from the menu', () => {
  const question = closeQuestionOfBill({
    bill: { hostParticipantId: 'host', tipCents: 100 },
    participants: ['host', 'Мария', 'Петър', 'Иван'].map((id, sortOrder) => ({
      _id: id,
      name: id,
      sortOrder,
    })),
    items: [{ _id: 'beer', name: 'Бира', unitPriceCents: 333, quantity: 3 }],
    assignments: ['Мария', 'Петър', 'host'].map((participantId, unitIndex) => ({
      itemId: 'beer',
      participantId,
      unitIndex,
    })),
    payments: ['Мария', 'Петър'].map((participantId) => ({
      participantId,
      amountCents: 366,
      paidByParticipantId: 'Мария',
    })),
    sentRequests: [],
  })
  expect(question.title).toBe('Приключваш ли?')
  expect(
    question.rows?.map(({ label, value }) =>
      `${label}: ${value}`.replaceAll('\u00a0', ' '),
    ),
  ).toEqual([
    'Мария: платени 3,66 €',
    'Петър: платено от Мария 3,66 €',
    'Иван: нищо не взе',
    'Ти: 3,67 €',
  ])
})
