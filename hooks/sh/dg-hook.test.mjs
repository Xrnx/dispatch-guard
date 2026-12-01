// Plain node tests for the settings-hook port: `node --test hooks/sh/`. Not part of the plugin harness (which uses hooks/*.test.ts).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, utimesSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as C from './checks.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const SCRIPT = join(HERE, 'dg-hook.mjs')

// A sandbox: no mod store, no skills, own state dir.
const sandbox = (over = {}) => {
  const root = mkdtempSync(join(tmpdir(), 'dgsh-'))
  const dirs = { mod: join(root, 'store'), skills: join(root, 'skills'), state: join(root, 'state') }
  mkdirSync(dirs.mod); mkdirSync(dirs.skills)
  const env = { ...process.env, DG_SH_MOD_DIR: dirs.mod, DG_SH_SKILLS_DIR: dirs.skills, DG_SH_STATE_DIR: dirs.state, ...over }
  delete env.CLAUDE_PLUGIN_DATA
  let sid = 's1'
  const run = (event, input, raw) => {
    const r = spawnSync('node', [SCRIPT, event], { input: raw ?? JSON.stringify({ session_id: sid, ...input }), env, encoding: 'utf8' })
    return { out: r.stdout, err: r.stderr, code: r.status }
  }
  const state = () => JSON.parse(readFileSync(join(dirs.state, `${sid}.json`), 'utf8'))
  return { root, dirs, env, run, state, setSid: (s) => { sid = s } }
}
const prompt = (sb, text, pid) => sb.run('UserPromptSubmit', { prompt: text, prompt_id: pid, transcript_path: '' })
const tool = (sb, name, input, resp = { ok: true }) => sb.run('PostToolUse', { tool_name: name, tool_input: input, tool_response: resp, tool_use_id: 't', duration_ms: 5 })
const stop = (sb, text, extra = {}) => sb.run('Stop', { stop_hook_active: false, last_assistant_message: text, background_tasks: [], ...extra })
const blocked = (r) => (r.out.trim() === '' ? null : JSON.parse(r.out))
const PAD = ' Done and checked as asked.' // "done" is a claim word, so the short-reply exemption does not apply

// ---- mod detection -------------------------------------------------------------------------------------------------
test('mod detection: a fresh dispatch-guard*.json in the store -> exit 0, no output, no state, for every event', () => {
  const sb = sandbox()
  writeFileSync(join(sb.dirs.mod, 'dispatch-guard-state.json'), '{}')
  for (const ev of ['UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Stop']) {
    const r = sb.run(ev, { prompt: 'hi', prompt_id: 'p1', tool_name: 'memory_write', tool_input: { path: '/preferences.md' }, last_assistant_message: `Want me to push it if you like?${PAD}` })
    assert.equal(r.code, 0); assert.equal(r.out, '')
  }
  assert.equal(existsSync(sb.dirs.state), false)
})
test('mod detection: a file older than the window, or a different name, does not count', () => {
  const sb = sandbox()
  const f = join(sb.dirs.mod, 'dispatch-guard-old.json'); writeFileSync(f, '{}')
  const old = new Date(Date.now() - 13 * 3600_000); utimesSync(f, old, old)
  writeFileSync(join(sb.dirs.mod, 'other-plugin.json'), '{}')
  assert.match(prompt(sb, 'hi', 'p1').out, /orchestrator card \(live\)/)
})
test('mod detection: window is overridable (1h window, 2h-old file -> inactive; 3h window -> active)', () => {
  const f = (sb) => { const p = join(sb.dirs.mod, 'dispatch-guard-x.json'); writeFileSync(p, '{}'); const t = new Date(Date.now() - 2 * 3600_000); utimesSync(p, t, t) }
  const a = sandbox({ DG_SH_MOD_WINDOW_HOURS: '1' }); f(a); assert.notEqual(prompt(a, 'hi', 'p1').out, '')
  const b = sandbox({ DG_SH_MOD_WINDOW_HOURS: '3' }); f(b); assert.equal(prompt(b, 'hi', 'p1').out, '')
})

// ---- card -----------------------------------------------------------------------------------------------------------
test('card: injected once per session (newest SKILL.md, frontmatter stripped, one-line header), then silent', () => {
  const sb = sandbox()
  for (const [name, body, age] of [['a', 'OLD CARD', 5000], ['b', 'NEW CARD BODY', 10]]) {
    const d = join(sb.dirs.skills, name, 'orchestrator'); mkdirSync(d, { recursive: true })
    const p = join(d, 'SKILL.md'); writeFileSync(p, `---\nname: "orchestrator"\ndescription: "x"\n---\n\n# Orchestrator\n${body}\n`)
    const t = new Date(Date.now() - age * 1000); utimesSync(p, t, t)
  }
  const r1 = prompt(sb, 'first', 'p1')
  assert.equal(r1.out.split('\n')[0], '[dispatch-guard settings-hook] orchestrator card (live)')
  assert.match(r1.out, /NEW CARD BODY/); assert.doesNotMatch(r1.out, /OLD CARD|description:/)
  assert.equal(prompt(sb, 'second', 'p2').out, '')
  assert.equal(prompt(sb, 'third', 'p3').out, '')
  assert.equal(sb.state().cardSpent, true)
})
test('card: no skill found -> the embedded fallback text', () => {
  const sb = sandbox()
  const r = prompt(sb, 'hi', 'p1')
  const fb = readFileSync(join(HERE, 'card-fallback.txt'), 'utf8')
  assert.match(fb, /^---\nname: "orchestrator"/)
  assert.match(r.out, /# Orchestrator/)
  assert.equal(r.out.split('\n')[0], '[dispatch-guard settings-hook] orchestrator card (live)')
})
test('card: other sessions get their own once-only card', () => {
  const sb = sandbox()
  assert.notEqual(prompt(sb, 'a', 'p1').out, '')
  sb.setSid('s2'); assert.notEqual(prompt(sb, 'a', 'p1').out, '')
})

// ---- stop: silence rules -----------------------------------------------------------------------------------------------
test('stop_hook_active true -> silent even on a live miss', () => {
  const sb = sandbox(); prompt(sb, 'go', 'p1')
  assert.equal(stop(sb, `Want me to push it if you like?${PAD}`, { stop_hook_active: true }).out, '')
})
test('clean reply -> no output at all; short reply -> no output', () => {
  const sb = sandbox(); prompt(sb, 'go', 'p1')
  assert.equal(stop(sb, `Merged the change and ran the tests; 12 passed.${PAD}`).out, '')
  assert.equal(stop(sb, 'Yes.').out, '')
  assert.equal(stop(sb, '').out, '')
})

// ---- ported live checks: positive and negative (fixtures from hooks/*.test.ts) ---------------------------------------
const F = { asked: '', corpus: '', looked: true, anyTool: true, jTurn: true, acted: false, landed: false, saved: false, askTool: false, wrote: false, launch: false, changed: false, acts: [], open: false }
const ids = (t, f = {}) => C.deepProblems(t, { ...F, ...f }).map(p => p.id)
const status = (id) => C.classify(id)

test('offer-guard (live): positives and negatives from dispatch-guard.test.ts', () => {
  for (const a of ['Done. Want me to push it?', 'I can run it again if you need.', 'Just ping me.', 'Happy to draft the reply.']) assert.equal(C.offers(a), true, a)
  assert.ok(ids('Done. Want me to push it?').includes('offer-guard'))
  assert.ok(!ids('Happy to report all 96 pass.').includes('offer-guard'))
  assert.ok(!ids('Want me to push?\nWhich governing law do you prefer?').includes('offer-guard'))
  assert.ok(!ids('Want me to push it? (needs you)').includes('offer-guard'))
  assert.equal(status('offer-guard'), 'live')
})
test('parked-fix (live in the medium path): fires without a write, silent with one or "(needs you)"', () => {
  assert.ok(ids("I'd rewrite the loader.").includes('parked-fix'))
  assert.ok(ids('One option is to cache it.').includes('parked-fix'))
  assert.ok(!ids("I'd rewrite the loader.", { acted: true }).includes('parked-fix'))
  assert.ok(!ids('Rewrote the loader; tests pass.').includes('parked-fix'))
  assert.ok(!ids("I'd rewrite the loader. (needs you)").includes('parked-fix'))
  assert.equal(status('parked-fix'), 'live')
})
test('miss-landing (live): real fixtures', () => {
  assert.ok(ids('Review done.\n- **Gap:** para 19 uses an undefined term.\n- **Miss:** I skipped the read-back.').includes('miss-landing'))
  assert.ok(ids("- **Gap:** I didn't read the full statute.").includes('miss-landing'))
  assert.ok(!ids('Review done.\n- **Gap:** para 19 uses an undefined term.').includes('miss-landing'))
  assert.ok(!ids('- **Miss:** I skipped the read-back.', { landed: true }).includes('miss-landing'))
  assert.ok(!ids('- **Miss:** I skipped the read-back. No fix needed.').includes('miss-landing'))
})
test('unsaved-promise (live)', () => {
  assert.ok(ids('From now on I check the file first.').includes('unsaved-promise'))
  assert.ok(!ids('From now on I check the file first.', { saved: true }).includes('unsaved-promise'))
  assert.ok(!ids('Checked the file.').includes('unsaved-promise'))
})
test('claim-ahead (live): real DRAFT-REVIEW fixtures', () => {
  const D11 = '- **Prevention:** done in my agent-brief template: every reported number must say what it counts and excludes. Scoreboard row logged.'
  const D18 = 'Next: 0.6.28 zip here when both agents land (running, ETA midday, estimate).'
  const edit = C.actsOf({ tool: 'Edit', file_path: '/home/claude/improve/queue.md', old_string: 'x', new_string: 'agent brief rules: define every reported metric by what it counts and excludes;' })
  assert.ok(ids(D11).includes('claim-ahead'))
  assert.ok(!ids(D11, { acts: edit, acted: true }).includes('claim-ahead'))
  assert.ok(ids(D18).includes('claim-ahead'))
  assert.ok(!ids(D18, { open: true }).includes('claim-ahead'))
  assert.ok(!ids(D18, { acts: C.actsOf({ tool: 'Agent', subagent_type: 'general', description: 'build 0.6.28 zip', prompt: 'build' }, 'agentId: a1 started'), launch: true }).includes('claim-ahead'))
  assert.equal(status('claim-ahead'), 'live')
})
test('dangling-ref (live): real fixtures', () => {
  assert.deepEqual(C.danglingRefs('Pick one — see D2.\n\nD1: plan A or B?'), ['D2'])
  assert.deepEqual(C.danglingRefs('Draft done.\nQuestions below.'), ['"below"'])
  assert.deepEqual(C.danglingRefs('I will send the options in my next message.'), ['"next message"'])
  assert.deepEqual(C.danglingRefs('Two decisions below.\nD1: governing law SG?\nD2: escrow?'), [])
  assert.deepEqual(C.danglingRefs('Answer D1 and D2.\n\n**D1** — which SPA?\n**D2.** sign today?'), [])
  assert.deepEqual(C.danglingRefs('Revenue for Q3 2026 rose; clause 4(c) applies; the M2 model works.'), [])
  assert.equal(status('dangling-ref'), 'live')
})
test('running-proof / idle-guard / eta-proof (live): fire and stay silent', () => {
  assert.equal(C.unproven('**Next:** valuer gets both names — running (Sonnet), ETA 00:05.', false), true)
  assert.equal(C.unproven('**Next:** valuer — running (Sonnet), ETA 00:05.', true), false)
  assert.equal(C.unproven('Nothing is running now.', false), false)
  assert.equal(C.idleClaim('Queue empty, nothing running.'), true)
  assert.equal(C.idleClaim('Queue empty. (needs you)'), false)
  assert.equal(C.idleClaim('Merged the change.'), false)
  assert.equal(C.rawEta('The agent needs ETA 20 min to finish.'), true)
  assert.equal(C.rawEta('ETA 20 min (4 × 5)'), false)
  assert.equal(C.rawEta('No timing here.'), false)
})
test('e2e stop: running-proof, idle-guard, eta-proof each block; launch evidence silences running-proof', () => {
  let sb = sandbox(); prompt(sb, 'go', 'p1')
  assert.match(blocked(stop(sb, `Merged. Next: build (running, ETA 10:30).${PAD}`)).reason, /running\) claimed but nothing launched/)
  sb = sandbox(); prompt(sb, 'go', 'p1'); tool(sb, 'Agent', { subagent_type: 'general', description: 'build', prompt: 'build' }, { agentId: 'agent-abc123', status: 'async_launched' })
  assert.equal(stop(sb, `Merged. Next: build (running, ETA 10:30).${PAD}`).out, '')
  sb = sandbox(); prompt(sb, 'go', 'p1')
  assert.match(blocked(stop(sb, `Merged; queue empty and nothing running.${PAD}`)).reason, /Idle guard/)
  sb = sandbox(); prompt(sb, 'go', 'p1')
  assert.match(blocked(stop(sb, `Merged. The agent needs ETA 20 min.${PAD}`)).reason, /eta-proof/)
})
test('e2e stop: claim-ahead backed by this turn\'s Edit passes, unbacked blocks', () => {
  const line = `- **Prevention:** done in queue.md: every reported number says what it counts.${PAD}`
  let sb = sandbox(); prompt(sb, 'go', 'p1')
  assert.match(blocked(stop(sb, line)).reason, /Claim ahead of work/)
  sb = sandbox(); prompt(sb, 'go', 'p1'); tool(sb, 'Edit', { file_path: '/home/claude/improve/queue.md', old_string: 'a', new_string: 'every reported number says what it counts' })
  assert.equal(stop(sb, line).out, '')
})

// ---- dark and off ------------------------------------------------------------------------------------------------------
test('status table: dark ids are dark, off ids are off, live ids are live', () => {
  for (const id of ['stop-figures', 'stop-sources', 'stop-writes', 'promise-proof', 'open-question', 'unbacked-absolute', 'stop-dates', 'closure-line', 'efficiency-fix']) assert.equal(status(id), 'dark', id)
  for (const id of ['style', 'verify-proof', 'leap-line', 'arith-proof', 'lookup-first', 'board-dispatch', 'done-claim', 'source-addendum']) assert.equal(status(id), 'off', id)
  for (const id of ['offer-guard', 'parked-fix', 'miss-landing', 'unsaved-promise', 'claim-ahead', 'dangling-ref', 'running-proof', 'idle-guard', 'eta-proof']) assert.equal(status(id), 'live', id)
})
test('dark check fires on its fixture (unit) and logs without blocking (e2e)', () => {
  assert.ok(ids('I saved the rule file.', { acted: false }).includes('stop-writes'))
  assert.ok(!ids('I saved the rule file.', { acted: true }).includes('stop-writes'))
  assert.ok(ids('We meet on Monday 1 December 2026.').includes('stop-dates'))
  assert.ok(!ids('We meet on Tuesday 1 December 2026.').includes('stop-dates'))
  assert.ok(ids('Not sure whether it works.', { anyTool: false }).includes('open-question'))
  const sb = sandbox(); prompt(sb, 'go', 'p1')
  const r = stop(sb, `I saved the rule file.${PAD}`) // stop-writes (dark) only
  assert.equal(r.out, '')
  const d = sb.state().dark
  assert.ok(d.some(x => x.id === 'stop-writes' && x.dark === true))
})
test('closure-line (footer id) logs dark, never blocks: real fixture', () => {
  const L = 'Prevention: queued the rule in queue.md.' // real fixture: "queued" in prose still defers
  assert.ok(ids(L, { changed: true }).includes('closure-line'))
  assert.ok(!ids('Prevention: added a step-back rule to queue.md at 20:40.').includes('closure-line'))
  const sb = sandbox(); prompt(sb, 'go', 'p1')
  assert.equal(stop(sb, `${L}${PAD}`).out, '')
  assert.ok(sb.state().dark.some(x => x.id === 'closure-line'))
})

// ---- block cadence -------------------------------------------------------------------------------------------------------
test('block at most once per turn; a new turn can block again', () => {
  const sb = sandbox(); prompt(sb, 'go', 'p1')
  const bad = `Want me to push it if you like?${PAD}`
  assert.equal(blocked(stop(sb, bad)).decision, 'block')
  assert.equal(stop(sb, bad).out, '')
  assert.equal(stop(sb, `Another: want me to push it?${PAD}`).out, '')
  prompt(sb, 'next', 'p2')
  assert.equal(blocked(stop(sb, bad)).decision, 'block')
})
test('block reason: one line per miss, max 3, then "+N more"', () => {
  const sb = sandbox(); prompt(sb, 'go', 'p1')
  const text = ['Want me to push it if you like?', "I'd rewrite the loader.", 'See D2 below.', '- **Miss:** I skipped the read-back.', 'From now on I check first.', `Next: x (running, ETA 10:30).${PAD}`].join('\n')
  const b = blocked(stop(sb, text))
  assert.equal(b.decision, 'block'); assert.match(b.reason, /^\[dispatch-guard\] /)
  assert.match(b.reason, /\| \+\d+ more$/)
  assert.equal(b.reason.includes('\n'), false)
  assert.equal(b.reason.split(' | ').length, 4)
})

// ---- PostToolUse / PreToolUse ----------------------------------------------------------------------------------------------
test('PostToolUse records tool, short input (<=300), ok/error, time; bounded to 200', () => {
  const sb = sandbox(); prompt(sb, 'go', 'p1')
  tool(sb, 'Bash', { command: 'x'.repeat(1000) })
  tool(sb, 'Read', { file_path: '/a' }, { is_error: true, error: 'nope' })
  const c = sb.state().calls
  assert.equal(c[0].tool, 'Bash'); assert.ok(c[0].input.length <= 300); assert.equal(c[0].ok, 'ok'); assert.match(c[0].t, /^\d{4}-/)
  assert.equal(c[1].ok, 'error')
  for (let i = 0; i < 205; i++) tool(sb, 'Grep', { pattern: String(i) })
  assert.equal(sb.state().calls.length, 200)
})
test('PreToolUse save gate is dark: rule-home save logs, never denies; handoff path and other paths ignored', () => {
  const sb = sandbox(); prompt(sb, 'go', 'p1')
  for (const [name, input] of [['mcp__memory__memory_write', { path: '/preferences.md', content: 'x' }], ['mcp__memory__memory_str_replace', { path: '/skills/x/SKILL.md' }], ['propose_skills', { skills: [] }]]) {
    const r = sb.run('PreToolUse', { tool_name: name, tool_input: input, tool_use_id: 't' })
    assert.equal(r.out, ''); assert.equal(r.code, 0)
  }
  assert.equal(sb.state().dark.filter(x => x.id === 'save-gate').length, 3)
  for (const [name, input] of [['mcp__memory__memory_write', { path: '/areas/handoffs/x.md' }], ['mcp__memory__memory_write', { path: '/topics/gear.md' }], ['mcp__memory__memory_read', { path: '/preferences.md' }]])
    assert.equal(sb.run('PreToolUse', { tool_name: name, tool_input: input }).out, '')
  assert.equal(sb.state().dark.filter(x => x.id === 'save-gate').length, 3)
  assert.equal(C.SAVE_GATE_MATCHER, 'memory_write|memory_str_replace|memory_append|propose_skills')
})

// ---- fail-open --------------------------------------------------------------------------------------------------------------
test('fail-open: malformed stdin, empty stdin, JSON null, unknown event -> exit 0, silent; error logged', () => {
  const sb = sandbox()
  for (const ev of ['UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Stop']) {
    const r = sb.run(ev, null, '{not json'); assert.equal(r.code, 0); assert.equal(r.out, '')
  }
  assert.equal(sb.run('Stop', null, '').out, '')
  assert.equal(sb.run('Stop', null, 'null').code, 0)
  assert.equal(sb.run('Bogus', { x: 1 }).code, 0)
  assert.match(readFileSync(join(sb.dirs.state, 'errors.log'), 'utf8'), /SyntaxError|JSON/)
})
test('fail-open: an unwritable state dir does not surface an error', () => {
  const sb = sandbox(); const bad = join(sb.root, 'afile'); writeFileSync(bad, 'x')
  const r = spawnSync('node', [SCRIPT, 'UserPromptSubmit'], { input: JSON.stringify({ session_id: 's', prompt: 'x' }), env: { ...sb.env, DG_SH_STATE_DIR: join(bad, 'sub') }, encoding: 'utf8' })
  assert.equal(r.status, 0); assert.equal(r.stderr, '')
})
test('state dir: CLAUDE_PLUGIN_DATA is used when set', () => {
  const sb = sandbox(); const data = join(sb.root, 'plugdata')
  const env = { ...sb.env, CLAUDE_PLUGIN_DATA: data }; delete env.DG_SH_STATE_DIR
  spawnSync('node', [SCRIPT, 'UserPromptSubmit'], { input: JSON.stringify({ session_id: 'abc', prompt: 'x', prompt_id: 'p' }), env })
  assert.ok(existsSync(join(data, 'abc.json')))
})

// ---- end-to-end: one session through every event --------------------------------------------------------------------------------
test('e2e: UserPromptSubmit -> PreToolUse -> PostToolUse -> Stop', () => {
  const sb = sandbox()
  assert.match(prompt(sb, 'please fix the loader', 'p1').out, /orchestrator card/)
  assert.equal(sb.run('PreToolUse', { tool_name: 'Edit', tool_input: { file_path: '/a.ts' } }).out, '')
  assert.equal(tool(sb, 'Edit', { file_path: '/a.ts', old_string: 'a', new_string: 'b' }).out, '')
  assert.equal(stop(sb, `Fixed the loader in /a.ts; tests pass.${PAD}`).out, '')
  assert.match(blocked(stop(sb, `Want me to also push it if you like?${PAD}`)).reason, /offer-guard/)
  assert.deepEqual(readdirSync(sb.dirs.state).sort(), ['s1.json'])
})
