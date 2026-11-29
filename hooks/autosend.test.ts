import { expect, test } from 'claude-code/testing'
import { setRules, CHECK_TOOL, autoSendChunks } from './register'
import { bundledRules } from './rulepack'

// cand-autosend: the final reply J sees is the last draft check_reply passed, verbatim.
const engine = (on: any, reply: () => any[]) => {
  const mem: Record<string, unknown> = {}
  on('store.get', (_$: any, e: any) => ({ value: mem[e.key] }))
  on('store.set', (_$: any, e: any) => { mem[e.key] = e.value; return { value: undefined } })
  setRules(bundledRules())
  on('http.fetch', () => ({ value: { status: 404, ok: false, headers: {}, text: '404: Not Found' } }))
  on('model.complete', () => ({ value: { isAnswered: true, text: '{"ok":true,"problems":[]}', usage: {} } }))
  on('session.id', () => ({ value: 'session-AS' }))
  on('turn.start', (_$: any, e: any) => ({ turnId: e.turnId }))
  on('tool.call', () => ({ result: {}, text: '' }))
  on('prompt.submit', (_$: any, e: any) => ({ text: e.text, context: e.context }))
  // The model beneath: streams whatever the test queued, then its stop.
  on('turn.step', async function* (_$: any, e: any) {
    const cs = reply()
    for (const c of cs) yield c
    const stop = cs.find(c => c.kind === 'stop')
    return { turnId: e.turnId, index: e.index, answer: cs.filter(c => c.kind === 'text').map(c => c.text).join(''), toolUses: cs.filter(c => c.kind === 'tool').map(c => ({ name: c.name, input: {} })), stopReason: stop?.stopReason ?? 'end_turn', usage: null }
  })
  return mem
}
// The test's model streams chunks it made (a test bottom has no engine refs); the pure helper below is also run on ref-carrying chunks.
const text = (t: string): any[] => [{ kind: 'thinking', index: 0, text: 'hm' }, { kind: 'text', index: 1, text: t.slice(0, 5) }, { kind: 'text', index: 1, text: t.slice(5) }, { kind: 'stop', stopReason: 'end_turn', usage: null }]
const toolStep = (): any[] => [{ kind: 'text', index: 0, text: 'Checking.' }, { kind: 'tool', index: 1, id: 'tu1', name: 'Read' }, { kind: 'input', index: 1, json: '{}' }, { kind: 'stop', stopReason: 'tool_use', usage: null }]
const withRefs = (cs: any[]): any[] => [{ kind: 'engine', ref: 100 }, ...cs.map((c, i) => ({ ...c, ref: i + 1 }))]
const step = async ($: any, i: number, agentId?: string) => {
  const s = $.turn.step({ turnId: 't1', index: i, model: 'm', messageCount: 1, ...(agentId === undefined ? {} : { agentId }) })
  const out: any[] = []
  let x: any
  while (!(x = await s.next()).done) out.push(x.value)
  return { out, said: out.filter(c => c.kind === 'text').map(c => c.text).join(''), r: x.value }
}
const PASSED = 'Noted. Two options left.'
const REWORDED = 'Noted. Three options left, both cheap.'

test('autosend: a final reply that differs from the passed draft is rewritten to the passed text', async ($, on) => {
  let q = text(REWORDED)
  const mem = engine(on, () => q)
  await $.turn.start({ text: 'go', turnId: 't1' } as any)
  expect(((await $.tool.call({ tool: CHECK_TOOL, text: PASSED } as any)) as any).result).toMatch(/^PASS /)
  const { out, said, r } = await step($, 1)
  expect(said).toBe(PASSED)
  expect(out.filter(c => c.kind === 'text')).toHaveLength(1)
  expect(out.find(c => c.kind === 'stop')).toBeDefined()
  expect(out[0]).toEqual({ kind: 'thinking', index: 0, text: 'hm' })
  expect(r.answer).toBe(PASSED)
  expect(JSON.stringify(mem)).toMatch(/autosend-replaced/)
  // consumed: a later final step in the same turn (a post-send follow-up) goes out as written
  q = text('Nothing to add here.')
  expect((await step($, 2)).said).toBe('Nothing to add here.')
})

test('autosend: a final reply identical to the passed draft passes through untouched', async ($, on) => {
  const q = text(PASSED)
  engine(on, () => q)
  await $.turn.start({ text: 'go', turnId: 't1' } as any)
  await $.tool.call({ tool: CHECK_TOOL, text: PASSED } as any)
  const { out, said } = await step($, 1)
  expect(said).toBe(PASSED)
  expect(out).toEqual(q)
})

test('autosend: a turn with no check_reply is unaffected', async ($, on) => {
  const q = text(REWORDED)
  engine(on, () => q)
  await $.turn.start({ text: 'go', turnId: 't1' } as any)
  const { out, said } = await step($, 0)
  expect(said).toBe(REWORDED)
  expect(out).toEqual(q)
})

test('autosend: a tool-calling step is untouched and keeps the draft for the final step', async ($, on) => {
  let q = toolStep()
  engine(on, () => q)
  await $.turn.start({ text: 'go', turnId: 't1' } as any)
  await $.tool.call({ tool: CHECK_TOOL, text: PASSED } as any)
  expect((await step($, 1)).out).toEqual(q)
  q = text(REWORDED)
  expect((await step($, 2)).said).toBe(PASSED)
})

test('autosend: a passed draft already sent with SendUserMessage is not substituted again; a new turn clears it', async ($, on) => {
  const q = text(REWORDED)
  engine(on, () => q)
  await $.turn.start({ text: 'go', turnId: 't1' } as any)
  await $.tool.call({ tool: CHECK_TOOL, text: PASSED } as any)
  await $.tool.call({ tool: 'SendUserMessage', message: PASSED } as any)
  expect((await step($, 1)).said).toBe(REWORDED)
  await $.turn.start({ text: 'go', turnId: 't2' } as any)
  await $.tool.call({ tool: CHECK_TOOL, text: PASSED } as any)
  await $.turn.start({ text: 'next', turnId: 't3' } as any)
  expect((await step($, 0)).said).toBe(REWORDED)
})

test('autosend: a subagent step is never rewritten', async ($, on) => {
  const q = text(REWORDED)
  engine(on, () => q)
  await $.turn.start({ text: 'go', turnId: 't1' } as any)
  await $.tool.call({ tool: CHECK_TOOL, text: PASSED } as any)
  expect((await step($, 1, 'a1')).out).toEqual(q)
  expect((await step($, 2)).said).toBe(PASSED)
})

test('autoSendChunks: only a final text answer that differs is rewritten', () => {
  expect(autoSendChunks(text(PASSED), PASSED, 'end_turn')).toBeUndefined()
  expect(autoSendChunks(text(`  ${PASSED}\n`), PASSED, 'end_turn')).toBeUndefined()
  expect(autoSendChunks(toolStep(), PASSED, 'tool_use')).toBeUndefined()
  expect(autoSendChunks(text(REWORDED), PASSED, null)).toBeUndefined()
  expect(autoSendChunks(text(REWORDED), PASSED, 'refusal')).toBeUndefined()
  expect(autoSendChunks([{ kind: 'stop', stopReason: 'end_turn', usage: null } as any], PASSED, 'end_turn')).toBeUndefined()
  const out = autoSendChunks(withRefs(text(REWORDED)), PASSED, 'max_tokens')!
  expect(out).toEqual([{ kind: 'engine', ref: 100 }, { kind: 'thinking', index: 0, text: 'hm', ref: 1 }, { kind: 'text', index: 1, text: PASSED, ref: 2 }, { kind: 'stop', stopReason: 'end_turn', usage: null, ref: 4 }])
})
