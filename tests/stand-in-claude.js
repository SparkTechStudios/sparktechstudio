// Takes Anthropic's place for evals.test.js, so the real command runs without a key, a connection or a cent.
// STAND_IN says which of a case's example answers it gives: right, wrong or never. "refused" turns every question down.
// "lost" drops the connection after the first question went out, and a number is the status that question gets back. Every later one is answered.
import { cases } from '../evals/assistant/cases.js'
import { knowledge } from '../src/site/facts.js'

const mode = process.env.STAND_IN
let asks = 0

globalThis.fetch = async (url, { headers, body }) => {
  const asked = JSON.parse(body)
  if (url !== 'https://api.anthropic.com/v1/messages' || headers['x-api-key'] !== 'stand-in') throw new Error('asked in the wrong place')
  if (asked.system !== knowledge()) throw new Error('that is not the prompt of the site')
  if (mode === 'refused') return Response.json({ type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }, { status: 401 })
  asks += 1
  if (mode === 'lost' && asks === 1) throw new TypeError('fetch failed')
  if (Number(mode) && asks === 1) return Response.json({ type: 'error', error: { message: 'stand-in' } }, { status: Number(mode), headers: { 'retry-after-ms': '1' } })

  const turns = asked.messages.map(m => m.content)
  const c = cases.find(c => JSON.stringify([c.ask].flat()) === JSON.stringify(turns))
  const [text] = c.examples[mode] ?? c.examples.wrong
  // The most this question can cost: three letters to a token (English has about four), and the longest answer allowed
  const usage = { input_tokens: Math.ceil(body.length / 3), output_tokens: asked.max_tokens }
  return Response.json({ model: asked.model, content: [{ type: 'text', text }], stop_reason: 'end_turn', usage })
}
