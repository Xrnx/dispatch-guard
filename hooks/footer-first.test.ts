import { expect, test } from 'claude-code/testing'
import { setRules, CHECK_TOOL, CHECK_SPEC } from './register'
import { bundledRules } from './rulepack'

const engine = (on: any) => {
  const mem: Record<string, unknown> = {}
  on('store.get', (_$: any, e: any) => ({ value: mem[e.key] }))
  on('store.set', (_$: any, e: any) => { mem[e.key] = e.value; return { value: undefined } })
  setRules(bundledRules())
  on('http.fetch', () => ({ value: { status: 404, ok: false, headers: {}, text: '404: Not Found' } }))
  on('model.complete', () => ({ value: { isAnswered: true, text: '{"ok":true,"problems":[]}', usage: {} } }))
  on('session.id', () => ({ value: 'session-FF' }))
  on('turn.start', (_$: any, e: any) => ({ turnId: e.turnId }))
  on('tool.call', () => ({ result: {}, text: '' }))
  on('prompt.submit', (_$: any, e: any) => ({ text: e.text, context: e.context }))
}
const turn = (id: string) => ({ text: 'go', turnId: id } as any)
const check = (t: string) => ({ tool: CHECK_TOOL, text: t } as any)
const BADC = 'Correction: the date was wrong.'
const CLEAN = 'Noted. Two options left.'

// 0.6.58: footer lines left pre-send (J 29 Nov: "send the main message first (no efficiency or leap)"); the post-send Stop block asks for them.
test('0.6.58 pre-send: "Efficiency: none" and a Correction without Prevention no longer fail check_reply on footer grounds', async ($, on) => {
  engine(on)
  await $.turn.start(turn('t1'))
  const f = await $.tool.call(check(`${BADC}\n**Efficiency:** none`)) as any
  expect(f.result).not.toMatch(/Correction without a "Prevention:" line/)
  expect(f.result).not.toMatch(/Efficiency: none/)
})

test('footer-first: a clean draft with "Efficiency: none" still passes round 1 (pass/fail unchanged)', async ($, on) => {
  engine(on)
  await $.turn.start(turn('t1'))
  expect(((await $.tool.call(check(`${CLEAN}\n**Efficiency:** none`))) as any).result).toMatch(/^PASS /)
})

test('0.6.58 pre-send: a Prevention line without "Why you caught it" is not a pre-send problem', async ($, on) => {
  engine(on)
  await $.turn.start(turn('t1'))
  const f = await $.tool.call(check('Fixed.\nPrevention: added a check.\nCorrection: date wrong.')) as any
  expect(f.result).not.toMatch(/Why you caught it/)
})

test('0.6.61 check_reply description: plain wording, no footer sentence', () => {
  expect(CHECK_SPEC.description).not.toMatch(/lines before the first call/)
  expect(CHECK_SPEC.description.startsWith('Deep mode only: ')).toBe(true)
  expect(CHECK_SPEC.description).toMatch(/Fix and recheck until PASS/)
  expect(CHECK_SPEC.description).toMatch(/write only that text as your reply/)
  expect(CHECK_SPEC.description).not.toMatch(/footers out of the draft/)
})
