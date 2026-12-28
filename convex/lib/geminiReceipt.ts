import type { RawReceipt } from '../../shared/receipt-read'

// Override via GEMINI_MODEL in Convex env if needed; the override must support thinkingLevel (Gemini 3+).
const GEMINI_MODEL = process.env.GEMINI_MODEL ?? 'gemini-3.8-flash'

const RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    restaurantName: { type: 'string' },
    currency: { type: 'string' },
    receiptTotal: { type: 'number' },
    discount: { type: 'number' },
    service: { type: 'number' },
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          quantity: { type: 'number' },
          quantityUnit: { type: 'string' },
          unitPrice: { type: 'number' },
          lineTotal: { type: 'number' },
          confidence: { type: 'string', enum: ['high', 'low'] },
        },
        required: ['name', 'quantity', 'unitPrice', 'lineTotal', 'confidence'],
      },
    },
  },
  required: ['currency', 'items'],
}

const PROMPT = `Extract the line items from this restaurant receipt. It may be in any language. Write amounts as decimals (e.g. 328.21), not cents, exactly as printed: never convert them. When prices are printed in two currencies, use the EUR ones.

currency: the ISO 4217 code of the amounts you copied (e.g. EUR, BGN, GBP, RSD). When the receipt prints no currency, work it out from its country: the address, the tax number, the language. Bulgarian receipts are in EUR from 2026 on and in BGN (лв) before that, going by the printed date; with no date, EUR. For a "$" or another shared sign, decide by the country. Write XXX when you cannot tell.

items: the food and drink that was ordered, one entry per printed line. EXCLUDE totals, tax (ДДС/VAT), tips (бакшиш), payment lines, discounts and service charges.
- quantity: the number printed in front of the price, exactly as printed, decimals included. It is 1 when none is printed. Things sold by weight print the weight: for "0,420 x 38,00 = 15,96" the quantity is 0.42.
- quantityUnit: only for things sold by weight or volume, the unit printed next to that number or price (e.g. "кг"). Leave it out when none is printed, and for portions and pieces (бр., порц.).
- unitPrice: the price of one unit, 38.00 in that example.
- lineTotal: the amount the receipt charges for the whole line, 15.96 in that example. Copy it from the paper, do not calculate it. When only one amount is printed on the line, it is the line total.

discount: everything the receipt takes off (отстъпка, ТО, промоция, discount) that is printed on lines of its own, added up, as a positive number. Leave the items at their printed price. Leave it out when there is none, and when the item prices already include it.
service: a service or cover charge the receipt adds (такса обслужване, сервиз, куверт), as a positive number. Leave it out when there is none. A suggested tip that is not part of the total is not a service charge.
receiptTotal: the final amount to pay, after discounts and with the service charge. Leave it out when it is not visible.

name: exactly as printed, in the language and alphabet of the receipt. Never translate, transliterate or explain it, and do not complete shortened words. Only the letter case may change: write a name printed in capitals in normal case ("ШОПСКА САЛАТА" becomes "Шопска салата"), keeping brand names and abbreviations as they are. Keep the serving size as printed. Leave out the order count, item numbers and cash register codes. Join a name that runs over two lines. restaurantName: exactly as printed.

If a name is unreadable but its price is clear, set name to "Нечетлив ред" and confidence "low". Do not invent a price to keep a line. Set confidence "low" also when the name, the quantity or a price is uncertain, "high" only when all of them are clearly readable.`

/**
 * A Gemini call slower than this fails, through the read's normal failure
 * path. It sits below a read's window (`SCAN_IN_FLIGHT_MS`, 3 minutes), so
 * a slow call is never paid for and then thrown away by `expireScan`.
 */
export const GEMINI_TIMEOUT_MS = 150_000

export async function scanReceiptImage(
  apiKey: string,
  imageBase64: string,
  mimeType: string,
): Promise<RawReceipt> {
  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`,
    {
      method: 'POST',
      signal: AbortSignal.timeout(GEMINI_TIMEOUT_MS),
      // The key goes in a header: a URL ends up in logs and error messages.
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify({
        contents: [
          {
            parts: [
              {
                text: PROMPT,
              },
              { inline_data: { mime_type: mimeType, data: imageBase64 } },
            ],
          },
        ],
        generationConfig: {
          responseMimeType: 'application/json',
          responseSchema: RESPONSE_SCHEMA,
          // Thinking tokens bill as output; receipt extraction does not need deep reasoning.
          thinkingConfig: { thinkingLevel: 'low' },
        },
      }),
    },
  )
  if (!response.ok) {
    throw new Error(
      `Gemini API error: ${response.status} ${await response.text()}`,
    )
  }
  const json = (await response.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>
  }
  const text = json.candidates?.[0]?.content?.parts?.[0]?.text
  if (!text) throw new Error('Empty Gemini response')
  return JSON.parse(text) as RawReceipt
}
