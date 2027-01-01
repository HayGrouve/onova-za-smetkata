import { createKeptValue } from '#/lib/kept-value.ts'

/** How a transfer left this phone; the server is told only „transfer“. */
export type PayWay = 'revolut' | 'iban'

const kept = createKeptValue('onova-guest-pay-way')

/** The last transfer's way, for the bill it was for. */
export const payWays = {
  read(billId: string): PayWay | null {
    const raw = kept.read()
    if (raw === `${billId}:revolut`) return 'revolut'
    return raw === `${billId}:iban` ? 'iban' : null
  },
  write: (billId: string, way: PayWay) => kept.write(`${billId}:${way}`),
}
