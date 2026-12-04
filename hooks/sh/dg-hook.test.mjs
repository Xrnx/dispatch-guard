// Plain node tests for the settings-hook port: `node --test hooks/sh/`. Not part of the plugin harness (which uses hooks/*.test.ts).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync, spawn } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, utimesSync, readdirSync, statSync, appendFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import * as C from './checks.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const SCRIPT = join(HERE, 'dg-hook.mjs')
const SCRIPT_URL = `file://${SCRIPT}`

// A sandbox: no mod store, no skills, own state dir.
const sandbox = (over = {}) => {
  const root = mkdtempSync(join(tmpdir(), 'dgsh-'))
  const dirs = { mod: join(root, 'store'), skills: join(root, 'skills'), state: join(root, 'state') }
  mkdirSync(dirs.mod); mkdirSync(dirs.skills)
  const env = { ...process.env, DG_SH_MOD_DIR: dirs.mod, DG_SH_SKILLS_DIR: dirs.skills, DG_SH_STATE_DIR: dirs.state, DG_SH_DIGEST_DIR: dirs.state + '-digest', ...over }
  delete env.CLAUDE_PLUGIN_DATA
  let sid = 's1'
  const run = (event, input, raw) => {
    const r = spawnSync('node', [SCRIPT, event], { input: raw ?? JSON.stringify({ session_id: sid, ...input }), env, encoding: 'utf8' })
    return { out: r.stdout, err: r.stderr, code: r.status }
  }
  // the folded state, read the way the hook reads it
  const state = (id = sid) => JSON.parse(spawnSync('node', ['--input-type=module', '-e', `import { loadState } from ${JSON.stringify(SCRIPT_URL)}; process.stdout.write(JSON.stringify(loadState(${JSON.stringify(id)})))`], { env, encoding: 'utf8' }).stdout)
  const runAsync = (event, input) => new Promise((res) => {
    const p = spawn('node', [SCRIPT, event], { env, stdio: ['pipe', 'pipe', 'ignore'] })
    let o = ''
    p.stdout.on('data', d => { o += d })
    p.on('close', code => res({ out: o, code }))
    p.stdin.end(JSON.stringify({ session_id: sid, ...input }))
  })
  const files = () => (existsSync(dirs.state) ? readdirSync(dirs.state).sort() : [])
  return { root, dirs, env, run, runAsync, state, files, sid: () => sid, setSid: (s) => { sid = s } }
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
  for (const ev of ['UserPromptSubmit', 'PostToolUse', 'Stop']) {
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
  assert.equal(existsSync(join(sb.dirs.state, 's1.card')), true)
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

const SPLIT_CARD = '# Orchestrator\nCore line. Dir: `{SKILL_DIR}`; sections `dispatch.md`, `ship.md`, `handover.md`.\n\n<!-- section: dispatch.md -->\n# Orchestrator: dispatch (agents)\nD body.\n\n<!-- section: ship.md -->\n# Orchestrator: ship\nS body.\n\n<!-- section: handover.md -->\n# Orchestrator: handover\nH body.\n'
const skillCard = (sb, body) => { const d = join(sb.dirs.skills, 'a', 'orchestrator'); mkdirSync(d, { recursive: true }); writeFileSync(join(d, 'SKILL.md'), `---\nname: "orchestrator"\n---\n\n${body}`) }
test('0.6.79 card split: each section marker starts its own section; core and section files end with no marker', async () => {
  const { splitCard } = await import(SCRIPT_URL)
  const sp = splitCard(SPLIT_CARD)
  assert.ok(sp !== undefined)
  assert.doesNotMatch(sp.core, /<!-- section:/)
  assert.deepEqual(Object.keys(sp.sections), ['dispatch', 'ship', 'handover'])
  for (const [n, t] of Object.entries(sp.sections)) {
    assert.ok(t.startsWith(`<!-- section: ${n}.md -->\n# Orchestrator: ${n}`), n)
    assert.equal(t.trimEnd().split('\n').pop().includes('<!-- section:'), false, n)
  }
  assert.equal(sp.sections.handover, '<!-- section: handover.md -->\n# Orchestrator: handover\nH body.\n')
  // a marker naming another section -> not split (the full card is injected)
  assert.equal(splitCard(SPLIT_CARD.replace('<!-- section: ship.md -->', '<!-- section: other.md -->')), undefined)
  // the shipped fallback card splits cleanly too
  const fb = readFileSync(join(HERE, 'card-fallback.txt'), 'utf8').replace(/^---\n[\s\S]*?\n---\n/, '')
  const fsp = splitCard(fb)
  assert.ok(fsp !== undefined); assert.doesNotMatch(fsp.core, /<!-- section:/)
  for (const t of Object.values(fsp.sections)) assert.equal(/<!-- section:[^\n]*-->\s*$/.test(t), false)
  // e2e: the injected core and the written files carry no trailing marker
  const sb = sandbox(); skillCard(sb, SPLIT_CARD)
  const r = prompt(sb, 'hi', 'p1')
  assert.doesNotMatch(r.out, /<!-- section:/); assert.match(r.out, /Core line/); assert.doesNotMatch(r.out, /D body/)
  for (const n of ['dispatch', 'ship', 'handover']) {
    const t = readFileSync(join(sb.dirs.state, 'cards', `${n}.md`), 'utf8')
    assert.ok(t.startsWith(`<!-- section: ${n}.md -->`)); assert.equal(/<!-- section:[^\n]*-->\s*$/.test(t), false)
  }
})
test('0.6.79 compaction: PreCompact frees the card marker silently; SessionStart compact re-injects once; the next prompt is silent', () => {
  const sb = sandbox()
  assert.match(prompt(sb, 'a', 'p1').out, /# Orchestrator/)
  assert.equal(prompt(sb, 'b', 'p2').out, '')
  const pc = sb.run('PreCompact', { trigger: 'auto', custom_instructions: '' })
  assert.equal(pc.out, ''); assert.equal(pc.code, 0)
  assert.equal(existsSync(join(sb.dirs.state, 's1.card')), false)
  const ss = sb.run('SessionStart', { source: 'compact' })
  assert.match(ss.out, /^\[dispatch-guard settings-hook\] orchestrator card \(live\)\n# Orchestrator/)
  assert.equal(sb.run('SessionStart', { source: 'compact' }).out, '') // a second run: no double card
  assert.equal(prompt(sb, 'c', 'p3').out, '') // same turn as the SessionStart card: no second card
})
test('0.6.86 card once per chat: first prompt injects (a); unchanged card is skipped (skip case)', () => {
  const sb = sandbox()
  assert.match(prompt(sb, 'a', 'p1').out, CARD_RE)
  assert.match(readFileSync(join(sb.dirs.state, 's1.card'), 'utf8'), /^h:[0-9a-f]{16}$/)
  for (const n of [2, 3, 4]) assert.equal(prompt(sb, 'x', `p${n}`).out, '')
})
test('0.6.86 card changed (b): a different card hash re-injects once, then silent; a pre-0.6.86 marker adopts the hash silently', () => {
  const sb = sandbox()
  const skill = (body) => { const d = join(sb.dirs.skills, 'a', 'orchestrator'); mkdirSync(d, { recursive: true }); writeFileSync(join(d, 'SKILL.md'), `---\nname: "orchestrator"\n---\n# Orchestrator\n${body}\n`) }
  skill('CARD ONE'); assert.match(prompt(sb, 'a', 'p1').out, /CARD ONE/)
  assert.equal(prompt(sb, 'b', 'p2').out, '')
  skill('CARD TWO'); const r = prompt(sb, 'c', 'p3'); assert.match(r.out, /CARD TWO/); assert.doesNotMatch(r.out, /CARD ONE/)
  assert.equal(prompt(sb, 'd', 'p4').out, '')
  writeFileSync(join(sb.dirs.state, 's1.card'), new Date().toISOString()) // 0.6.85 marker, no hash
  assert.equal(prompt(sb, 'e', 'p5').out, '')
  assert.match(readFileSync(join(sb.dirs.state, 's1.card'), 'utf8'), /^h:/)
  assert.equal(prompt(sb, 'f', 'p6').out, '')
})
test('0.6.86 compaction (c): PreCompact then SessionStart(compact) re-injects once, and a hash-matching marker stays silent after', () => {
  const sb = sandbox()
  prompt(sb, 'a', 'p1'); sb.run('PreCompact', {})
  assert.match(sb.run('SessionStart', { source: 'compact' }).out, CARD_RE)
  assert.equal(sb.run('SessionStart', { source: 'compact' }).out, '')
  assert.equal(prompt(sb, 'b', 'p2').out, '')
})
test('0.6.79 compaction fallback: no SessionStart -> the first prompt after PreCompact re-injects the card, once', () => {
  const sb = sandbox()
  prompt(sb, 'a', 'p1')
  sb.run('PreCompact', { trigger: 'manual' })
  assert.match(prompt(sb, 'b', 'p2').out, /# Orchestrator/)
  assert.equal(prompt(sb, 'c', 'p3').out, '')
})
test('0.6.79 SessionStart: only source "compact" acts (startup/resume/clear/missing -> silent, no marker); mod active -> silent', () => {
  const sb = sandbox()
  for (const source of ['startup', 'resume', 'clear', undefined]) assert.equal(sb.run('SessionStart', { source }).out, '')
  assert.equal(existsSync(join(sb.dirs.state, 's1.card')), false)
  writeFileSync(join(sb.dirs.mod, 'dispatch-guard-x.json'), '{}')
  assert.equal(sb.run('SessionStart', { source: 'compact' }).out, '')
  assert.equal(sb.run('PreCompact', { trigger: 'auto' }).out, '')
})
test('0.6.79 manifest: SessionStart matcher "compact" and PreCompact run dg-hook.mjs; neither is blocking-capable output', () => {
  const s = JSON.parse(readFileSync(join(HERE, '..', '..', 'sh-plugin', 'hooks.json'), 'utf8'))
  assert.equal(s.hooks.SessionStart.length, 1); assert.equal(s.hooks.SessionStart[0].matcher, 'compact')
  assert.match(s.hooks.SessionStart[0].hooks[0].command, /dg-hook\.mjs" SessionStart$/)
  assert.match(s.hooks.PreCompact[0].hooks[0].command, /dg-hook\.mjs" PreCompact$/)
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
  for (const id of ['offer-guard', 'parked-fix', 'miss-landing', 'unsaved-promise', 'claim-ahead', 'dangling-ref']) assert.equal(status(id), 'live', id)
  for (const id of ['running-proof', 'idle-guard', 'eta-proof']) assert.equal(status(id), 'carry', id)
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
  assert.match(b.reason, /\| \+\d+ more \| Reply with only the words that change, one short line per flag; never repeat a line already sent\.$/)
  assert.equal(b.reason.includes('\n'), false)
  assert.equal(b.reason.split(' | ').length, 5) // 3 misses, +N more, 0.6.74 tail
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
// ---- fail-open --------------------------------------------------------------------------------------------------------------
test('fail-open: malformed stdin, empty stdin, JSON null, unknown event -> exit 0, silent; error logged', () => {
  const sb = sandbox()
  for (const ev of ['UserPromptSubmit', 'PostToolUse', 'Stop']) {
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
  assert.equal(r.status, 0); assert.equal(r.stderr, ''); assert.equal(r.stdout, '') // the card is not printed when its slot cannot be claimed
})
test('state dir: CLAUDE_PLUGIN_DATA is used when set', () => {
  const sb = sandbox(); const data = join(sb.root, 'plugdata')
  const env = { ...sb.env, CLAUDE_PLUGIN_DATA: data }; delete env.DG_SH_STATE_DIR
  spawnSync('node', [SCRIPT, 'UserPromptSubmit'], { input: JSON.stringify({ session_id: 'abc', prompt: 'x', prompt_id: 'p' }), env })
  assert.ok(existsSync(join(data, 'abc.log')) && existsSync(join(data, 'abc.card')))
})

// ---- end-to-end: one session through every event --------------------------------------------------------------------------------
test('e2e: UserPromptSubmit -> PostToolUse -> Stop', () => {
  const sb = sandbox()
  assert.match(prompt(sb, 'please fix the loader', 'p1').out, /orchestrator card/)
  assert.equal(tool(sb, 'Edit', { file_path: '/a.ts', old_string: 'a', new_string: 'b' }).out, '')
  assert.equal(stop(sb, `Fixed the loader in /a.ts; tests pass.${PAD}`).out, '')
  assert.match(blocked(stop(sb, `Want me to also push it if you like?${PAD}`)).reason, /offer-guard/)
  assert.deepEqual(sb.files().map(f => f.replace(/blk-\w+/, 'blk')), ['cards', 's1.blk', 's1.card', 's1.log']) // 0.6.78: the fallback card's section files
})

// ======================================================================================================================
// Hardening tests (items 1-8 of the settings-hook review)
// ======================================================================================================================
const postIn = (name, input, extra = {}) => ({ tool_name: name, tool_input: input, tool_response: { ok: true }, tool_use_id: 't', ...extra })
const CARD_RE = /orchestrator card \(live\)/

// ---- 1. concurrency-safe state ----------------------------------------------------------------------------------------
test('item 1: 60 parallel PostToolUse runs on one session are all recorded', async () => {
  const sb = sandbox(); prompt(sb, 'go', 'p1')
  const rs = await Promise.all(Array.from({ length: 60 }, (_, i) => sb.runAsync('PostToolUse', postIn('Grep', { pattern: `n${i}` }, { prompt_id: 'p1' }))))
  assert.ok(rs.every(r => r.code === 0 && r.out === ''))
  const calls = sb.state().calls
  assert.equal(calls.length, 60)
  assert.equal(new Set(calls.map(c => c.input)).size, 60)
})
test('item 1: PostToolUse racing the first UserPromptSubmit -> the card is injected exactly once, nothing lost', async () => {
  const sb = sandbox()
  const jobs = []
  for (let i = 0; i < 12; i++) jobs.push(sb.runAsync('PostToolUse', postIn('Read', { file_path: `/f${i}` }, { prompt_id: 'p1' })))
  jobs.push(sb.runAsync('UserPromptSubmit', { prompt: 'first', prompt_id: 'p1' }))
  jobs.push(sb.runAsync('UserPromptSubmit', { prompt: 'first again', prompt_id: 'p1' }))
  for (let i = 12; i < 24; i++) jobs.push(sb.runAsync('PostToolUse', postIn('Read', { file_path: `/f${i}` }, { prompt_id: 'p1' })))
  const rs = await Promise.all(jobs)
  assert.equal(rs.filter(r => CARD_RE.test(r.out)).length, 1)
  assert.equal(sb.state().calls.length, 24)
  assert.equal(prompt(sb, 'later', 'p2').out, '')
})
test('item 1: corrupt state (snapshot and log lines) never re-injects the card or throws', () => {
  const sb = sandbox()
  assert.match(prompt(sb, 'a', 'p1').out, CARD_RE)
  writeFileSync(join(sb.dirs.state, 's1.json'), '{not json'); appendFileSync(join(sb.dirs.state, 's1.log'), '\n{"k":"prompt","pi\n\u0000\u0000garbage\n')
  const r = prompt(sb, 'b', 'p2')
  assert.equal(r.code, 0); assert.equal(r.out, '')
  tool(sb, 'Grep', { pattern: 'x' })
  assert.equal(sb.state().calls.length, 1) // the log carries on past the bad lines
  writeFileSync(join(sb.dirs.state, 's1.log'), '')
  assert.equal(prompt(sb, 'c', 'p3').out, '')
})
test('item 1: log over its cap is compacted into a snapshot; nothing recorded is lost; storage stays bounded', async () => {
  const sb = sandbox({ DG_SH_LOG_CAP: '30000', DG_SH_CMP_GRACE_MS: '0' }); prompt(sb, 'go', 'p1')
  for (let i = 0; i < 20; i++) tool(sb, 'Grep', { pattern: `s${i}` }, { ok: true, text: 'y'.repeat(4000) })
  await Promise.all(Array.from({ length: 30 }, (_, i) => sb.runAsync('PostToolUse', postIn('Grep', { pattern: `p${i}` }, { prompt_id: 'p1' }))))
  const calls = sb.state().calls
  assert.equal(calls.length, 50)
  assert.equal(new Set(calls.map(c => c.input)).size, 50)
  const f = sb.files()
  assert.ok(f.includes('s1.json'), f.join())
  assert.equal(f.filter(x => x.includes('.cmp-') || x.endsWith('.lock')).length, 0)
  assert.ok(statSync(join(sb.dirs.state, 's1.log')).size < 60000)
})

// ---- 2. unwritable state dir ------------------------------------------------------------------------------------------
test('item 2: unwritable state dir -> the card is never printed, on any prompt', () => {
  const sb = sandbox(); const bad = join(sb.root, 'afile'); writeFileSync(bad, 'x')
  const env = { ...sb.env, DG_SH_STATE_DIR: join(bad, 'sub') }
  for (const pid of ['p1', 'p2', 'p3']) {
    const r = spawnSync('node', [SCRIPT, 'UserPromptSubmit'], { input: JSON.stringify({ session_id: 's', prompt: 'x', prompt_id: pid }), env, encoding: 'utf8' })
    assert.equal(r.status, 0); assert.equal(r.stdout, ''); assert.equal(r.stderr, '')
  }
})

// ---- 3. evidence is not truncated -------------------------------------------------------------------------------------
test('item 3: Edit with the matching text past 3,000 chars of new_string -> the claim is backed, no block', () => {
  const sb = sandbox(); prompt(sb, 'go', 'p1')
  tool(sb, 'Edit', { file_path: '/home/claude/notes.md', old_string: 'a', new_string: `${'filler'.repeat(700)} pricing rule added` })
  assert.equal(stop(sb, `Prevention: saved in the pricing rule section.${PAD}`).out, '')
  // control: with no Edit the same reply blocks
  const sb2 = sandbox(); prompt(sb2, 'go', 'p1')
  assert.match(blocked(stop(sb2, `Prevention: saved in the pricing rule section.${PAD}`)).reason, /Claim ahead of work/)
})
test('item 3: evidence past the verbatim cap (60,000 chars) still matches by word', () => {
  const sb = sandbox(); prompt(sb, 'go', 'p1')
  tool(sb, 'Write', { file_path: '/home/claude/big.md', content: `${'filler '.repeat(20_000)} pricing rule added` })
  assert.ok(sb.state().turn.acts[0].hay.length < 100_000)
  assert.equal(stop(sb, `Prevention: saved in the pricing rule section.${PAD}`).out, '')
})

// ---- 4. long replies: clip and time guard -----------------------------------------------------------------------------
test('item 4: a 100,000-word reply returns in under 5 s with exit 0', () => {
  const sb = sandbox(); prompt(sb, 'go', 'p1')
  const text = `${Array.from({ length: 7000 }, (_, i) => `Line ${i} see D${i} and the clause 4(c) of word${i} stands in place here today ok.`).join('\n')}\n${PAD}`
  assert.ok(text.split(/\s+/).length >= 100_000)
  const t0 = Date.now()
  const r = stop(sb, text)
  assert.ok(Date.now() - t0 < 5000, `took ${Date.now() - t0} ms`)
  assert.equal(r.code, 0)
})
test('item 4: only the last 20,000 chars (from a line start) are checked', () => {
  const bad = 'Want me to push it if you like?'
  const filler = Array.from({ length: 3000 }, (_, i) => `Merged item ${i} and ran its tests fine.`).join('\n')
  let sb = sandbox(); prompt(sb, 'go', 'p1')
  assert.doesNotMatch(stop(sb, `${bad}\n${filler}\n${PAD}`).out, /offer-guard/) // the miss is before the last 20,000 chars (0.6.81: the reply is long, so only the follow-up ask may come)
  sb = sandbox(); prompt(sb, 'go', 'p1')
  assert.match(blocked(stop(sb, `${filler}\n${bad}\n${PAD}`)).reason, /offer-guard/)
  assert.ok(sb.state().own.every(o => o.length <= 20_000))
})
test('item 4: time guard -> checks over budget exit 0 silently', () => {
  const sb = sandbox({ DG_SH_CHECK_BUDGET_MS: '1' }); prompt(sb, 'go', 'p1')
  const r = stop(sb, `Want me to push it if you like?${PAD}`)
  assert.equal(r.code, 0); assert.equal(r.out, '')
  assert.match(readFileSync(join(sb.dirs.state, 'errors.log'), 'utf8'), /budget/)
  assert.equal(existsSync(join(sb.dirs.state, 's1.log')) && sb.state().own.length, 0) // nothing recorded for the skipped run
})

// ---- 5. no save gate / no PreToolUse ----------------------------------------------------------------------------------
test('item 5: the main hooks.json lists the hooks module only (0.6.68); the companion manifest owns the command and agent hooks', () => {
  const h = JSON.parse(readFileSync(join(HERE, '..', 'hooks.json'), 'utf8'))
  assert.deepEqual(h.modules, ['./register.ts'])
  assert.deepEqual(Object.keys(h.hooks), [])
  const s = JSON.parse(readFileSync(join(HERE, '..', '..', 'sh-plugin', 'hooks.json'), 'utf8'))
  assert.deepEqual(Object.keys(s.hooks).sort(), ['PostToolUse', 'PostToolUseFailure', 'PreCompact', 'PreToolUse', 'SessionStart', 'Stop', 'UserPromptSubmit'])
  assert.equal(s.modules, undefined)
  for (const ev of ['UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure']) assert.match(s.hooks[ev][0].hooks[0].command, new RegExp(`dg-hook\\.mjs" ${ev}$`))
})
test('item 5: PreToolUse is silent (never blocks, prints nothing; 0.6.83 records the attempt) and the save-gate code is gone', () => {
  const sb = sandbox(); prompt(sb, 'go', 'p1')
  const r = sb.run('PreToolUse', { tool_name: 'mcp__memory__memory_write', tool_input: { path: '/preferences.md', content: 'x' } })
  assert.equal(r.out, ''); assert.equal(r.code, 0); assert.equal(r.err, '')
  assert.equal(C.saveGateHit, undefined); assert.equal(C.SAVE_GATE_MATCHER, undefined)
  assert.equal(readFileSync(join(HERE, 'dg-hook.mjs'), 'utf8').includes('save-gate'), false)
})

// ---- 6. carry lines -----------------------------------------------------------------------------------------------------
test('item 6: running-proof / idle-guard / eta-proof never block; carried once to the next prompt', () => {
  const cases = [
    [`Merged. Next: build (running, ETA 10:30).${PAD}`, /\(running\) claimed but nothing launched/],
    [`Merged; queue empty and nothing running.${PAD}`, /Idle guard/],
    [`Merged. The agent needs ETA 20 min.${PAD}`, /eta-proof/],
  ]
  for (const [text, re] of cases) {
    const sb = sandbox(); prompt(sb, 'go', 'p1')
    assert.equal(stop(sb, text, { prompt_id: 'p1' }).out, '') // no Stop output
    const r = prompt(sb, 'next', 'p2')
    assert.match(r.out, /^\[dispatch-guard\] carried from last reply: /); assert.match(r.out, re)
    assert.equal(prompt(sb, 'again', 'p3').out, '') // once only
  }
})
test('item 6: blocking and carry misses together -> block for the blocking ones, carry the rest', () => {
  const sb = sandbox(); prompt(sb, 'go', 'p1')
  const b = blocked(stop(sb, `Want me to push it if you like?\nThe agent needs ETA 20 min.${PAD}`))
  assert.match(b.reason, /offer-guard/); assert.doesNotMatch(b.reason, /eta-proof/)
  assert.match(prompt(sb, 'next', 'p2').out, /carried from last reply: eta-proof/)
})
test('item 6: carry wording is the mod\'s message text', () => {
  const P = JSON.parse(readFileSync(join(HERE, 'patterns.json'), 'utf8'))
  const sb = sandbox(); prompt(sb, 'go', 'p1')
  stop(sb, `Merged; queue empty and nothing running.${PAD}`)
  assert.equal(prompt(sb, 'next', 'p2').out, `[dispatch-guard] carried from last reply: ${P['idle-guard'].messages.line}\n`)
})

// An agent launched in an earlier turn leaves an open launch id (nothing in the settings hooks reports it finished); Stop's background_tasks decides whether it still counts.
const RUNNING_REPLY = `Planted synthetic line, not a real status: the build is (running, ETA 5 min).${PAD}`
const oldLaunchSession = () => {
  const sb = sandbox()
  prompt(sb, 'first', 'p1')
  tool(sb, 'Agent', { description: 'build thing', run_in_background: true }, { agentId: 'agentold1', status: 'async_launched' })
  assert.deepEqual(sb.state().openLaunches, ['agentold1'])
  stop(sb, 'Launched.' + PAD, { prompt_id: 'p1', background_tasks: [{ id: 'agentold1' }] })
  prompt(sb, 'second', 'p2')
  tool(sb, 'Bash', { command: 'git status' }, { stdout: 'clean' })
  return sb
}
test('item 6: an earlier-turn launch never reported finished does not exempt a later turn when Stop lists no background task', () => {
  const sb = oldLaunchSession()
  assert.equal(stop(sb, RUNNING_REPLY, { prompt_id: 'p2', background_tasks: [] }).out, '')
  const r = prompt(sb, 'third', 'p3')
  assert.match(r.out, /^\[dispatch-guard\] carried from last reply: \(running\) claimed but nothing launched this turn/)
  assert.equal(prompt(sb, 'fourth', 'p4').out, '') // printed once, then cleared
})
test('item 6: an earlier-turn launch with a non-empty background_tasks still exempts', () => {
  const sb = oldLaunchSession()
  stop(sb, RUNNING_REPLY, { prompt_id: 'p2', background_tasks: [{ id: 'agentold1' }] })
  assert.equal(prompt(sb, 'third', 'p3').out, '')
})
test('item 6: a launch made in the current turn still exempts, whatever background_tasks says', () => {
  const sb = oldLaunchSession()
  tool(sb, 'Agent', { description: 'build other', run_in_background: true }, { agentId: 'agentnew2', status: 'async_launched' })
  stop(sb, RUNNING_REPLY, { prompt_id: 'p2', background_tasks: [] })
  assert.equal(prompt(sb, 'third', 'p3').out, '')
})
test('item 6: Stop input without a background_tasks field falls back to the recorded launch ids', () => {
  const sb = oldLaunchSession()
  sb.run('Stop', { stop_hook_active: false, last_assistant_message: RUNNING_REPLY, prompt_id: 'p2' })
  assert.equal(prompt(sb, 'third', 'p3').out, '')
})

// ---- 7. Stop without prompt_id --------------------------------------------------------------------------------------------
test('item 7: Stop with no prompt_id blocks once per prompt count; a second Stop before the next prompt is silent', () => {
  const sb = sandbox()
  const bad = `Want me to push it if you like?${PAD}`
  assert.equal(blocked(stop(sb, bad)).decision, 'block') // no prompt seen yet
  assert.equal(stop(sb, bad).out, '')
  prompt(sb, 'go', 'p1')
  assert.equal(blocked(stop(sb, bad)).decision, 'block')
  assert.equal(stop(sb, bad).out, '')
  assert.equal(stop(sb, `Another: want me to push it?${PAD}`).out, '')
  prompt(sb, 'next', 'p2')
  assert.equal(blocked(stop(sb, bad)).decision, 'block')
})
test('item 7: parallel Stops of one turn -> one block', async () => {
  const sb = sandbox(); prompt(sb, 'go', 'p1')
  const rs = await Promise.all(Array.from({ length: 6 }, () => sb.runAsync('Stop', { stop_hook_active: false, last_assistant_message: `Want me to push it if you like?${PAD}`, background_tasks: [] })))
  assert.equal(rs.filter(r => r.out !== '').length, 1)
})

// ---- 8. prune -----------------------------------------------------------------------------------------------------------------
test('item 8: files older than 14 days are pruned on UserPromptSubmit; fresh ones stay', () => {
  const sb = sandbox(); prompt(sb, 'go', 'p1')
  const old = new Date(Date.now() - 15 * 86400_000); const young = new Date(Date.now() - 13 * 86400_000)
  for (const f of ['x.log', 'x.json', 'x.card', 'x.blk-abc']) { writeFileSync(join(sb.dirs.state, f), '{}'); utimesSync(join(sb.dirs.state, f), old, old) }
  writeFileSync(join(sb.dirs.state, 'y.log'), '{}'); utimesSync(join(sb.dirs.state, 'y.log'), young, young)
  prompt(sb, 'again', 'p2')
  assert.deepEqual(sb.files().filter(f => f.startsWith('x.')), [])
  assert.ok(sb.files().includes('y.log') && sb.files().includes('s1.log') && sb.files().includes('s1.card'))
})
test('item 8: errors.log over 200 KB is cut to its last 100 KB', () => {
  const sb = sandbox(); prompt(sb, 'go', 'p1')
  const p = join(sb.dirs.state, 'errors.log')
  writeFileSync(p, `${'a'.repeat(250 * 1024)}END`)
  prompt(sb, 'again', 'p2')
  const t = readFileSync(p, 'utf8')
  assert.equal(t.length, 100 * 1024); assert.ok(t.endsWith('END'))
  writeFileSync(p, 'small'); prompt(sb, 'again', 'p3'); assert.equal(readFileSync(p, 'utf8'), 'small')
})

// ======================================================================================================================
// Fixes 1-6 (0.6.67)
// ======================================================================================================================
test('fix 1: 61 Edits, then an Edit to pricing-rule.md, then a Prevention claim about it -> backed, no block', () => {
  const sb = sandbox(); prompt(sb, 'save the rule', 'p1')
  for (let i = 0; i < 61; i++) tool(sb, 'Edit', { file_path: `/w/f${i}.ts`, old_string: 'a', new_string: `b${i}` })
  tool(sb, 'Edit', { file_path: '/w/pricing-rule.md', old_string: 'x', new_string: 'Prevention: new section' })
  const r = stop(sb, 'Prevention: saved in the pricing rule section.')
  assert.equal(r.code, 0); assert.equal(r.out, '')
  assert.equal(sb.state().turn.acts.length, 62)
})
test('fix 2: another run renaming the log between append and size check -> no errors.log entry', () => {
  const sb = sandbox({ DG_SH_LOG_CAP: '1' })
  // the hook script with statSync of the log made to throw ENOENT (what a concurrent compaction rename causes)
  const r = spawnSync('node', ['--input-type=module', '-e', `
    import { createRequire, syncBuiltinESMExports } from 'node:module'; const fs = createRequire(import.meta.url)('node:fs')
    const orig = fs.statSync; fs.statSync = (p, ...a) => { if (String(p).endsWith('.log')) { const e = new Error('ENOENT: gone'); e.code = 'ENOENT'; throw e } return orig(p, ...a) }
    syncBuiltinESMExports()
    const m = await import(${JSON.stringify(SCRIPT_URL)})
    await m.main('PostToolUse', JSON.stringify({ session_id: 's1', tool_name: 'Grep', tool_input: {}, tool_response: { ok: true } }))
  `], { env: sb.env, encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  assert.equal(existsSync(join(sb.dirs.state, 'errors.log')), false)
  assert.equal(sb.state().calls.length, 1)
})
test('fix 3: a card marker 15 days old on a live session is refreshed, never pruned, never re-injected', () => {
  const sb = sandbox(); assert.match(prompt(sb, 'a', 'p1').out, CARD_RE)
  const m = join(sb.dirs.state, 's1.card'); const old = new Date(Date.now() - 15 * 86400_000); utimesSync(m, old, old)
  assert.equal(prompt(sb, 'b', 'p2').out, ''); assert.equal(prompt(sb, 'c', 'p3').out, '')
  assert.ok(Date.now() - statSync(m).mtimeMs < 60_000)
  const idle = new Date(Date.now() - 15 * 86400_000); utimesSync(m, idle, idle); sb.setSid('other'); prompt(sb, 'z', 'q1') // another session's prompt prunes an idle marker
  assert.equal(existsSync(m), false)
})
test('fix 4: no usable session_id -> every event exits 0, silent, writes nothing', () => {
  for (const raw of ['[]', '{}', '{"session_id":""}', '{"session_id":"  "}', '{"session_id":null}', '{"session_id":5,"prompt":"x"}', '{"prompt":"hi","prompt_id":"p"}']) {
    const sb = sandbox()
    for (const ev of ['UserPromptSubmit', 'PostToolUse', 'Stop']) { const r = sb.run(ev, null, raw); assert.equal(r.code, 0, raw); assert.equal(r.out, '', raw) }
    assert.equal(existsSync(sb.dirs.state), false, raw)
  }
})
test('fix 5: state dir under /proc -> exit 0, silent, well under 2 s, for each event', () => {
  const sb = sandbox()
  for (const ev of ['UserPromptSubmit', 'PostToolUse', 'Stop']) {
    const t0 = Date.now()
    const r = spawnSync('node', [SCRIPT, ev], { input: JSON.stringify({ session_id: 's', prompt: 'x', prompt_id: 'p', tool_name: 'Edit', tool_input: {}, tool_response: { ok: true }, last_assistant_message: `Want me to push it if you like?${PAD}` }), env: { ...sb.env, DG_SH_STATE_DIR: '/proc/nope/x' }, encoding: 'utf8', timeout: 6000, killSignal: 'SIGKILL' })
    assert.equal(r.status, 0, `${ev}: ${r.status} ${r.signal}`); assert.equal(r.stdout, ''); assert.ok(Date.now() - t0 < 2000, `${ev} took ${Date.now() - t0} ms`)
  }
})
test('fix 5: hard exit timer is set at the top of the script (8 s, unref)', () => {
  assert.match(readFileSync(SCRIPT, 'utf8'), /setTimeout\(\(\) => process\.exit\(0\), 8000\)\.unref\(\)/)
})
test('fix 6: tiny log cap, parallel events racing compaction -> every event recorded (5 runs)', async () => {
  for (let run = 0; run < 5; run++) {
    const sb = sandbox({ DG_SH_LOG_CAP: '400' }); prompt(sb, 'go', 'p1')
    const N = 60
    await Promise.all(Array.from({ length: N }, (_, i) => sb.runAsync('PostToolUse', postIn('Grep', { pattern: `n${i}` }, { prompt_id: 'p1' }))))
    const calls = sb.state().calls
    assert.equal(new Set(calls.map(c => c.input)).size, N, `run ${run}: ${calls.length} of ${N}`)
    assert.equal(sb.run('UserPromptSubmit', { prompt: 'x', prompt_id: 'p2' }).out, '')
    assert.equal(existsSync(join(sb.dirs.state, 'errors.log')), false, `run ${run}: errors.log`)
  }
})
test('fix 6: a line appended to the old inode after the fold is still read', () => {
  const sb = sandbox({ DG_SH_LOG_CAP: '1' }); prompt(sb, 'go', 'p1'); tool(sb, 'Grep', { pattern: 'a' })
  const cmp = sb.files().find(f => f.includes('.log.cmp-')); assert.ok(cmp, sb.files().join())
  appendFileSync(join(sb.dirs.state, cmp), `\n${JSON.stringify({ k: 'post', t: 'x', pid: 'p1', err: false, call: { tool: 'Late', input: '', ok: 'ok' }, f: {}, acts: [], corpus: '' })}\n`)
  assert.ok(sb.state().calls.some(c => c.tool === 'Late'))
})

// ---- 0.6.69: digest for the agent-type Stop hook's judge ----------------------------------------------------------------
const dgBox = (over = {}) => {
  const sb = sandbox()
  const dir = join(sb.root, 'digest')
  sb.env.DG_SH_DIGEST_DIR = dir
  return { sb, dir, file: (sid = 's1') => join(dir, `${sid}.md`), read: (sid = 's1') => readFileSync(join(dir, `${sid}.md`), 'utf8') }
}
test('digest: written on the prompt, with J ask and system-reminder blocks and hook lines stripped', () => {
  const { sb, file, read } = dgBox()
  prompt(sb, 'Fix the <system-reminder>SECRET REMINDER</system-reminder>parser please\n[dispatch-guard] carried from last reply: X\nthanks', 'p1')
  assert.ok(existsSync(file()))
  const d = read()
  assert.match(d, /== J ASK \(this turn\) ==\nFix the\s+parser please\nthanks/)
  assert.doesNotMatch(d, /SECRET REMINDER|carried from last reply/)
})
test('digest: updated per PostToolUse in order with ok/error, input and result; sent messages and agent launches listed', () => {
  const { sb, read } = dgBox()
  prompt(sb, 'do it', 'p1')
  tool(sb, 'Read', { file_path: '/a/b.txt' }, 'contents of b')
  tool(sb, 'Bash', { command: 'false' }, { is_error: true, error: 'exit 1' })
  tool(sb, 'mcp__x__SendUserMessage', { message: 'hello J' }, 'sent')
  tool(sb, 'Agent', { description: 'check things', model: 'haiku', run_in_background: true }, 'launched')
  const d = read()
  assert.match(d, /1\. Read \| in: \{"file_path":"\/a\/b.txt"\} \| ok \| out: contents of b/)
  assert.match(d, /2\. Bash \| .* \| error \| out: /)
  assert.match(d, /== SENT TO J THIS TURN ==\n- mcp__x__SendUserMessage: .*hello J/)
  assert.match(d, /== AGENT LAUNCHES THIS TURN ==\n- check things \| model: haiku \| background: yes/)
  assert.ok(d.indexOf('1. Read') < d.indexOf('4. Agent'))
})
test('digest: a new prompt resets the turn lists and keeps the previous 3 turns as one line each (<=150 chars)', () => {
  const { sb, read } = dgBox()
  for (let i = 1; i <= 5; i++) { prompt(sb, `turn ${i} ${'x'.repeat(400)}`, `p${i}`); tool(sb, 'Read', { file_path: `/f${i}` }) }
  prompt(sb, 'turn 6 now', 'p6')
  const d = read()
  assert.match(d, /== TOOL CALLS THIS TURN[^\n]*\n\(none\)/)
  const prev = d.split('== PREVIOUS TURNS (oldest first, J prompt each) ==\n')[1].split('\n\n')[0].split('\n')
  assert.equal(prev.length, 3)
  assert.match(prev[0], /turn 3 /); assert.match(prev[2], /turn 5 /)
  for (const l of prev) assert.ok(l.length <= 150 + 4)
})
test('digest: caps hold (ask 2000, per-call fields head 300 + tail 300, total 12000, newest calls kept)', () => {
  const { sb, read } = dgBox()
  prompt(sb, 'A'.repeat(5000), 'p1')
  let d = read()
  assert.ok(d.includes('A'.repeat(2000))); assert.ok(!d.includes('A'.repeat(2001)))
  for (let i = 1; i <= 140; i++) tool(sb, 'Bash', { command: `echo ${i} ${'c'.repeat(500)}` }, 'r'.repeat(900) + ` end${i}`)
  for (let i = 0; i < 6; i++) tool(sb, 'SendUserMessage', { message: 'm'.repeat(2000) + i })
  d = read()
  assert.ok(d.length <= 12_000, `len ${d.length}`)
  assert.ok(!d.includes('r'.repeat(301))); assert.ok(!d.includes('c'.repeat(601))) // 0.6.73: a field up to 600 chars is shown whole; longer ones as head 300 + tail 300
  assert.match(d, /\(\d+ earlier calls omitted\)/)
  assert.match(d, /\d+\. Bash \|/); assert.ok(d.includes('146. SendUserMessage'))
  assert.ok(!d.includes('1. Bash | in: {"command":"echo 1 '))
})
test('0.6.73 digest: a long command and a long result keep their tail as well as their head', () => {
  const { sb, read } = dgBox()
  prompt(sb, 'push it', 'p1')
  tool(sb, 'Bash', { command: 'run-tests ' + 'x'.repeat(900) + ' && git push origin work:refs/heads/work' }, 'y'.repeat(900) + ' abc1234 refs/heads/work')
  tool(sb, 'Bash', { command: 'ls' }, 'short result')
  const d = read()
  const line = d.split('\n').find(l => l.startsWith('1. Bash'))
  assert.ok(line.includes('{"command":"run-tests xxx')); assert.ok(line.includes('git push origin work:refs/heads/work'))
  assert.ok(line.includes('abc1234 refs/heads/work')); assert.ok(line.includes(' … '))
  assert.ok(!line.includes('x'.repeat(301))); assert.ok(!line.includes('y'.repeat(301)))
  assert.ok(d.includes('2. Bash | in: {"command":"ls"} | ok | out: short result'))
})
test('digest: atomic write leaves no temp file', () => {
  const { sb, dir } = dgBox()
  prompt(sb, 'hi', 'p1'); for (let i = 0; i < 5; i++) tool(sb, 'Read', { file_path: `/x${i}` })
  assert.deepEqual(readdirSync(dir), ['s1.hist.md', 's1.md']) // 0.6.83: J's message goes to the history file
})
test('digest: session_id is sanitised in the file name', () => {
  const { sb, dir } = dgBox()
  sb.setSid('a/b.c d'); prompt(sb, 'hi', 'p1')
  assert.deepEqual(readdirSync(dir), ['a_b_c_d.hist.md', 'a_b_c_d.md'])
})
test('digest: silent and no file with the mod active, no session_id, or an unwritable dir', () => {
  const { sb, dir } = dgBox()
  writeFileSync(join(sb.dirs.mod, 'dispatch-guard-state.json'), '{}')
  prompt(sb, 'hi', 'p1'); tool(sb, 'Read', {})
  assert.equal(existsSync(dir), false)
  rmFile(join(sb.dirs.mod, 'dispatch-guard-state.json'))
  const r1 = sb.run('UserPromptSubmit', {}, JSON.stringify({ prompt: 'hi' }))
  const r2 = sb.run('PostToolUse', {}, JSON.stringify({ tool_name: 'Read', tool_input: {}, session_id: '  ' }))
  assert.equal(r1.out, ''); assert.equal(r2.out, ''); assert.equal(existsSync(dir), false)
  const blocker = join(sb.root, 'afile'); writeFileSync(blocker, 'x')
  sb.env.DG_SH_DIGEST_DIR = join(blocker, 'sub')
  const r3 = tool(sb, 'Read', {}); const r4 = prompt(sb, 'again', 'p2')
  assert.equal(r3.code, 0); assert.equal(r4.code, 0); assert.equal(r3.out, '')
  assert.doesNotMatch(r4.out.replace(/\[dispatch-guard settings-hook\][\s\S]*/, ''), /./)
  sb.env.DG_SH_DIGEST_DIR = '/proc/dgsh-nope/x'
  const t0 = Date.now(); const r5 = tool(sb, 'Read', {})
  assert.equal(r5.code, 0); assert.ok(Date.now() - t0 < 3000)
})
import { rmSync as rmFile } from 'node:fs'
test('digest: Stop writes nothing to the digest dir; prune removes digests older than 14 days on the prompt', () => {
  const { sb, dir, file } = dgBox()
  prompt(sb, 'hi', 'p1')
  const before = readFileSync(file(), 'utf8')
  stop(sb, 'ok')
  assert.equal(readFileSync(file(), 'utf8'), before)
  const old = join(dir, 'old.md'); writeFileSync(old, 'x')
  const t = new Date(Date.now() - 15 * 86400_000); utimesSync(old, t, t)
  const fresh = join(dir, 'fresh.md'); writeFileSync(fresh, 'x')
  prompt(sb, 'second', 'p2')
  assert.equal(existsSync(old), false); assert.equal(existsSync(fresh), true); assert.equal(existsSync(file()), true)
})

// ---- 0.6.69: static checks on sh-plugin/hooks.json -----------------------------------------------------------------------
const SHJ = JSON.parse(readFileSync(join(HERE, '..', '..', 'sh-plugin', 'hooks.json'), 'utf8'))
const stopHooks = SHJ.hooks.Stop[0].hooks
test('hooks.json: Stop has exactly one agent hook and one command hook (byte-identical to 176d718), no prompt hook', () => {
  assert.equal(stopHooks.filter(h => h.type === 'prompt').length, 0)
  assert.equal(stopHooks.filter(h => h.type === 'command').length, 1)
  assert.equal(stopHooks.filter(h => h.type === 'agent').length, 1)
  assert.equal(stopHooks.length, 2)
  const r = spawnSync('git', ['show', '176d718:sh-plugin/hooks.json'], { cwd: HERE, encoding: 'utf8' })
  if (r.status !== 0) return // no history here (e.g. a shallow checkout)
  const old = JSON.parse(r.stdout).hooks.Stop[0].hooks
  assert.equal(JSON.stringify(stopHooks.find(h => h.type === 'command')), JSON.stringify(old.find(h => h.type === 'command')))
})
test('hooks.json: the agent prompt has $ARGUMENTS, the digest path pattern, the stop_hook_active short-circuit, the missing-digest rule, and stays under 5100 chars', () => {
  const a = stopHooks.find(h => h.type === 'agent')
  assert.ok(a.prompt.includes('$ARGUMENTS'))
  assert.ok(a.prompt.includes('/tmp/dispatch-guard-sh-digest/<S>.md'))
  assert.match(a.prompt, /If stop_hook_active is true, return \{"ok":true\} now and read nothing/)
  assert.match(a.prompt, /missing or unreadable, apply SECTION B only, to last_assistant_message alone/)
  assert.doesNotMatch(a.prompt, /missing or unreadable, return \{"ok":true\}/)
  assert.ok(a.prompt.length < 5100, `len ${a.prompt.length}`)
  assert.equal(a.model, 'haiku'); assert.equal(a.timeout, 60)
})
test('hooks.json: section B (turn-end check) is verbatim from the approved prompt hook at 109cebe', () => {
  const r = spawnSync('git', ['show', '109cebe:sh-plugin/hooks.json'], { cwd: HERE, encoding: 'utf8' })
  if (r.status !== 0) return // no history here (e.g. a shallow checkout)
  const old = JSON.parse(r.stdout).hooks.Stop[0].hooks.find(h => h.type === 'prompt').prompt
  const start = 'Return {"ok":false,"reason":"<exact action(s) the assistant must do now, before ending>"} only if the reply leaves work'
  assert.ok(old.includes(start))
  const want = old.slice(old.indexOf(start))
  assert.ok(want.endsWith('Otherwise return {"ok":true}.'))
  assert.ok(stopHooks.find(h => h.type === 'agent').prompt.includes(want))
})

// ---- 0.6.70: failed calls recorded; the judge's own digest reads not recorded ---------------------------------------------
const fail = (sb, name, input, error, extra = {}) => sb.run('PostToolUseFailure', { tool_name: name, tool_input: input, error, is_interrupt: false, tool_use_id: 't', duration_ms: 5, ...extra })
test('0.6.70 failure: a failed Bash call is in the log and the digest as error plus its error text (<=300 chars), silent, exit 0', () => {
  const { sb, read } = dgBox()
  prompt(sb, 'do it', 'p1')
  const r = fail(sb, 'Bash', { command: 'npm test' }, 'Exit code 1\nError: Cannot find module express ' + 'z'.repeat(500))
  assert.equal(r.code, 0); assert.equal(r.out, ''); assert.equal(r.err, '')
  const c = sb.state().calls
  assert.equal(c.length, 1); assert.equal(c[0].tool, 'Bash'); assert.equal(c[0].ok, 'error'); assert.equal(c[0].failed, true)
  const d = read()
  assert.match(d, /1\. Bash \| in: \{"command":"npm test"\} \| error \| out: Exit code 1 Error: Cannot find module express /)
  const line = d.split('\n').find(l => l.startsWith('1. Bash'))
  assert.ok(line.split('| out: ')[1].length <= 603) // 0.6.73: head 300 + " … " + tail 300
})
test('0.6.70 failure: a failed call is evidence like a recorded call (claim-ahead backed by a failed Bash), not by nothing', () => {
  const line = `- **Prevention:** done in queue.md: every reported number says what it counts.${PAD}`
  let sb = sandbox(); prompt(sb, 'go', 'p1')
  assert.match(blocked(stop(sb, line)).reason, /Claim ahead of work/)
  const cmd = `sed -i 's/a/every reported number says what it counts/' /home/claude/improve/queue.md`
  sb = sandbox(); prompt(sb, 'go', 'p1'); tool(sb, 'Bash', { command: cmd })
  assert.equal(stop(sb, line).out, '') // the successful twin
  sb = sandbox(); prompt(sb, 'go', 'p1'); fail(sb, 'Bash', { command: cmd }, 'Exit code 1\nsed: no such file')
  assert.equal(stop(sb, line).out, '')
  const t = sb.state().turn
  assert.equal(t.anyTool, true); assert.equal(t.looked, true)
})
test('0.6.70 failure: a failed Read counts as having looked (same flags as a successful Read)', () => {
  const a = sandbox(); prompt(a, 'go', 'p1'); tool(a, 'Read', { file_path: '/x' }, 'text')
  const b = sandbox(); prompt(b, 'go', 'p1'); fail(b, 'Read', { file_path: '/x' }, 'File does not exist')
  const ta = a.state().turn, tb = b.state().turn
  for (const k of ['anyTool', 'looked', 'wrote', 'changed', 'acted', 'landed']) assert.equal(tb[k], ta[k], k)
})
test('0.6.70 failure: malformed input -> exit 0, silent; no session_id -> silent, no state; mod active -> silent', () => {
  const sb = sandbox()
  for (const raw of ['{not json', '', 'null', '[]', '{"session_id":"s1"}', '{"session_id":"s1","tool_name":5,"tool_input":"x","error":{"a":1}}']) {
    const r = sb.run('PostToolUseFailure', null, raw); assert.equal(r.code, 0, raw); assert.equal(r.out, '', raw)
  }
  const sb2 = sandbox()
  const r2 = sb2.run('PostToolUseFailure', null, JSON.stringify({ tool_name: 'Bash', tool_input: {}, error: 'x', session_id: ' ' }))
  assert.equal(r2.code, 0); assert.equal(r2.out, ''); assert.equal(existsSync(sb2.dirs.state), false)
  const sb3 = sandbox(); writeFileSync(join(sb3.dirs.mod, 'dispatch-guard-state.json'), '{}')
  const r3 = fail(sb3, 'Bash', { command: 'x' }, 'e'); assert.equal(r3.code, 0); assert.equal(r3.out, ''); assert.equal(existsSync(sb3.dirs.state), false)
})
test('0.6.70 digest-read: Read/Grep/Glob inside the digest dir are not recorded as evidence and do not rewrite the digest; 0.6.71: each leaves a judge-read marker', () => {
  const { sb, dir, file, read } = dgBox()
  prompt(sb, 'do it', 'p1')
  const before = read(); const m0 = statSync(file()).mtimeMs
  const n0 = readFileSync(join(sb.dirs.state, 's1.log'), 'utf8')
  const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
  sleep(30)
  tool(sb, 'Read', { file_path: file() }, 'digest text')
  tool(sb, 'Read', { file_path: join(dir, '..', 'digest', 's1.md') }, 'digest text') // path with ..
  tool(sb, 'Grep', { pattern: 'x', path: dir }, 'm')
  tool(sb, 'Glob', { pattern: '*.md', path: dir }, 'm')
  tool(sb, 'Glob', { pattern: join(dir, '*.md') }, 'm')
  fail(sb, 'Read', { file_path: file() }, 'File does not exist')
  assert.equal(sb.state().calls.length, 0)
  const added = readFileSync(join(sb.dirs.state, 's1.log'), 'utf8').slice(n0.length).split('\n').filter(l => l.trim() !== '').map(l => JSON.parse(l))
  assert.equal(added.length, 6) // 0.6.71: each judge read leaves one marker, and nothing else
  assert.ok(added.every(e => e.k === 'judge-read' && typeof e.t === 'string'))
  assert.deepEqual(added.map(e => e.tool), ['Read', 'Read', 'Grep', 'Glob', 'Glob', 'Read'])
  assert.equal(read(), before); assert.equal(statSync(file()).mtimeMs, m0)
})
test('0.6.70 digest-read: a Read of another path (incl. a sibling dir sharing the prefix) is still recorded; Bash on the digest dir too', () => {
  const { sb, dir, read } = dgBox()
  prompt(sb, 'do it', 'p1')
  tool(sb, 'Read', { file_path: '/a/b.txt' }, 'b')
  tool(sb, 'Read', { file_path: dir + '-other/s1.md' }, 'b')
  tool(sb, 'Grep', { pattern: 'x' }, 'm')
  tool(sb, 'Bash', { command: `cat ${dir}/s1.md` }, 'text')
  assert.equal(sb.state().calls.length, 4)
  const d = read()
  assert.match(d, /1\. Read \| in: \{"file_path":"\/a\/b.txt"\}/); assert.match(d, /4\. Bash/)
})
test('0.6.70 subagent: a call with agent_id/agent_type is recorded and tagged [subagent ...] in the digest; a main-session call is untagged', () => {
  const { sb, read } = dgBox()
  prompt(sb, 'do it', 'p1')
  sb.run('PostToolUse', { tool_name: 'Read', tool_input: { file_path: '/s.txt' }, tool_response: 'x', agent_id: 'agent-abc', agent_type: 'Explore' })
  fail(sb, 'Bash', { command: 'false' }, 'Exit code 1', { agent_id: 'agent-abc', agent_type: 'Explore' })
  tool(sb, 'Read', { file_path: '/m.txt' }, 'y')
  const d = read()
  assert.match(d, /1\. Read \[subagent Explore\] \| in: /); assert.match(d, /2\. Bash \[subagent Explore\] \| in: .*\| error \| out: Exit code 1/)
  assert.match(d, /3\. Read \| in: /)
  const c = sb.state().calls; assert.equal(c.length, 3); assert.equal(c[0].agent_id, 'agent-abc'); assert.equal(c[0].agent_type, 'Explore')
})

test('0.6.74 send-back tail: the judge prompt and the rule-check send-back both ask for the changed words only', () => {
  const TAIL = 'Reply with only the words that change, one short line per flag; never repeat a line already sent.'
  const hooks = JSON.parse(readFileSync(new URL('../../sh-plugin/hooks.json', import.meta.url), 'utf8'))
  const agent = hooks.hooks.Stop.flatMap(h => h.hooks).find(h => h.type === 'agent')
  assert.ok(agent.prompt.endsWith(TAIL))
  const src = readFileSync(new URL('./dg-hook.mjs', import.meta.url), 'utf8')
  assert.ok(src.includes(`const DG_SENDBACK_TAIL = '${TAIL}'`))
  assert.ok(src.includes("${lines.join(' | ')} | ${DG_SENDBACK_TAIL}`"))
})

test('0.6.75 sent note: SendUserMessage gets the one-line context; other tools, failures and subagents get none', () => {
  const sb = sandbox(); prompt(sb, 'go', 'p1')
  const r = sb.run('PostToolUse', postIn('SendUserMessage', { message: 'hello' }, { prompt_id: 'p1' }))
  const o = JSON.parse(r.out)
  assert.equal(o.hookSpecificOutput.hookEventName, 'PostToolUse')
  assert.match(o.hookSpecificOutput.additionalContext, /^\[dispatch-guard\] J now has that message on screen\. The final reply adds only what is new/)
  assert.equal(sb.run('PostToolUse', postIn('mcp__x__SendUserMessage', { message: 'hello' }, { prompt_id: 'p1' })).out, r.out)
  assert.equal(sb.run('PostToolUse', postIn('Bash', { command: 'ls' }, { prompt_id: 'p1' })).out, '')
  assert.equal(sb.run('PostToolUse', postIn('SendUserFile', { files: ['a'] }, { prompt_id: 'p1' })).out, '')
  assert.equal(sb.run('PostToolUseFailure', { tool_name: 'SendUserMessage', tool_input: { message: 'x' }, error: 'boom', prompt_id: 'p1' }).out, '')
  assert.equal(sb.run('PostToolUse', postIn('SendUserMessage', { message: 'hello' }, { prompt_id: 'p1', agent_id: 'a1', agent_type: 'general-purpose' })).out, '')
})
test('0.6.75 repeat-dark: a final reply that mostly repeats a sent message is logged, never sent back; a new one is not logged', async () => {
  const { repeatShare } = await import('./dg-hook.mjs')
  const msg = 'Both cards rate average against your buy bar: the Weapon Gold pads cost 1,400 gems at 1.12x and the Common Gold pads cost 3,000 gems at 1.00x, both repeats from the earlier store rotation at tier two pricing levels. Reaching another gust through those boards needs twenty thousand points each, which means fourteen thousand gems through weapon pads or nine thousand through common pads plus extra purchases elsewhere.'
  assert.equal(repeatShare(msg, msg), 1)
  assert.equal(repeatShare('Short note.', msg), 0)
  assert.ok(repeatShare('The valuer artifact now records the last seen date on each card, and the skill file carries the updated instruction for future store screenshots you send over for checking purposes when another rotation arrives.', msg) < 0.6)
  const sb = sandbox(); prompt(sb, 'go', 'p1')
  sb.run('PostToolUse', postIn('SendUserMessage', { message: msg }, { prompt_id: 'p1' }))
  assert.doesNotMatch(stop(sb, msg, { prompt_id: 'p1' }).out, /repeat-dark|repeats|already sent/i) // 0.6.81: sent + final text is substantive, so only the follow-up ask may come
  const log = readdirSync(sb.dirs.state).filter(f => f.endsWith('.log')).map(f => readFileSync(join(sb.dirs.state, f), 'utf8')).join('')
  assert.match(log, /"k":"repeat-dark"/)
})

test('0.6.76 lookup file: full search and fetch results go to <sid>.web.md, other tools do not; the digest and the judge prompt point to it', () => {
  const sb = sandbox(); prompt(sb, 'find blank ones', 'p1')
  const mid = `${'a'.repeat(2000)} MIDDLE-FACT titanium TC4 ${'b'.repeat(2000)}`
  sb.run('PostToolUse', { tool_name: 'WebSearch', tool_input: { query: 'titanium keycaps' }, tool_response: mid, prompt_id: 'p1' })
  sb.run('PostToolUse', { tool_name: 'Bash', tool_input: { command: 'ls' }, tool_response: 'NOT-A-LOOKUP', prompt_id: 'p1' })
  sb.run('PostToolUseFailure', { tool_name: 'WebFetch', tool_input: { url: 'https://x.test' }, error: 'FAILED-FETCH', prompt_id: 'p1' })
  const files = readdirSync(sb.dirs.state + '-digest')
  const web = files.find(f => f.endsWith('.web.md'))
  assert.ok(web, files.join(','))
  const w = readFileSync(join(sb.dirs.state + '-digest', web), 'utf8')
  assert.match(w, /=== LOOKUP \S+ WebSearch \| in: \{"query":"titanium keycaps"\} ===/)
  assert.ok(w.includes('MIDDLE-FACT titanium TC4'))
  assert.ok(!w.includes('NOT-A-LOOKUP')); assert.ok(!w.includes('FAILED-FETCH'))
  const dg = readFileSync(join(sb.dirs.state + '-digest', files.find(f => f.endsWith('.md') && !f.endsWith('.web.md') && !f.endsWith('.hist.md'))), 'utf8')
  assert.ok(!dg.includes('MIDDLE-FACT')); assert.match(dg, /ending \.web\.md/)
  const hooks = JSON.parse(readFileSync(new URL('../../sh-plugin/hooks.json', import.meta.url), 'utf8'))
  const agent = hooks.hooks.Stop.flatMap(h => h.hooks).find(h => h.type === 'agent')
  assert.match(agent.prompt, /Read <S>\.hist\.md beside it[^.]*<S>\.web\.md/) // 0.6.80: one sentence names both files
})
test('0.6.76 lookup file: stays bounded, newest results kept from an entry start', () => {
  const sb = sandbox(); prompt(sb, 'go', 'p1')
  for (let i = 0; i < 6; i++) sb.run('PostToolUse', { tool_name: 'WebFetch', tool_input: { url: `https://x.test/${i}` }, tool_response: `PAGE-${i} ${'z'.repeat(25_000)}`, prompt_id: 'p1' })
  const web = readdirSync(sb.dirs.state + '-digest').find(f => f.endsWith('.web.md'))
  const w = readFileSync(join(sb.dirs.state + '-digest', web), 'utf8')
  assert.ok(w.length <= 40_000, String(w.length))
  assert.ok(w.includes('PAGE-5')); assert.ok(!w.includes('PAGE-0'))
  assert.match(w, /^\(older lookups dropped\)\n=== LOOKUP /)
})

test('0.6.78 card core: a card with section files named in its core is cut to the core; sections are written as files and {SKILL_DIR} points to them', () => {
  const sb = sandbox()
  const d = join(sb.dirs.skills, 'a', 'orchestrator'); mkdirSync(d, { recursive: true })
  const core = '# Orchestrator\nCORE RULES. Dir: `{SKILL_DIR}`\n- agents -> `dispatch.md` + `ship.md`\n- handover -> `handover.md`\n\n## Never block\nCORE END'
  const full = `---\nname: "orchestrator"\ndescription: "x"\n---\n\n${core}\n\n# Orchestrator: dispatch (agents, board)\nDISPATCH BODY\n\n# Orchestrator: ship (edits)\nSHIP BODY\n\n# Orchestrator: handover\nHANDOVER BODY\n`
  writeFileSync(join(d, 'SKILL.md'), full)
  const out = prompt(sb, 'first', 'p1').out
  assert.match(out, /CORE RULES/); assert.match(out, /CORE END/)
  assert.doesNotMatch(out, /DISPATCH BODY|SHIP BODY|HANDOVER BODY|\{SKILL_DIR\}/)
  const cards = join(sb.dirs.state, 'cards')
  assert.ok(out.includes(`Dir: \`${cards}\``))
  assert.equal(readFileSync(join(cards, 'dispatch.md'), 'utf8'), '# Orchestrator: dispatch (agents, board)\nDISPATCH BODY\n')
  assert.match(readFileSync(join(cards, 'ship.md'), 'utf8'), /SHIP BODY/)
  assert.match(readFileSync(join(cards, 'handover.md'), 'utf8'), /HANDOVER BODY/)
})
test('0.6.78 card core: a card missing a named section, or without {SKILL_DIR}, is injected whole', () => {
  for (const body of ['# Orchestrator\nDir: `{SKILL_DIR}` `dispatch.md` `ship.md`\n\n# Orchestrator: dispatch\nDISPATCH BODY\n', '# Orchestrator\nsee `dispatch.md`\n\n# Orchestrator: dispatch\nDISPATCH BODY\n']) {
    const sb = sandbox()
    const d = join(sb.dirs.skills, 'a', 'orchestrator'); mkdirSync(d, { recursive: true })
    writeFileSync(join(d, 'SKILL.md'), `---\nname: "orchestrator"\ndescription: "x"\n---\n\n${body}`)
    assert.match(prompt(sb, 'first', 'p1').out, /DISPATCH BODY/)
    assert.equal(existsSync(join(sb.dirs.state, 'cards')), false)
  }
})
test('0.6.78 card core: the embedded fallback card is cut the same way and its sections land as files', () => {
  const sb = sandbox()
  const out = prompt(sb, 'hi', 'p1').out
  assert.doesNotMatch(out, /^# Orchestrator: /m)
  assert.ok(out.length < 6000, String(out.length))
  for (const n of ['dispatch', 'ship', 'handover']) assert.match(readFileSync(join(sb.dirs.state, 'cards', `${n}.md`), 'utf8'), new RegExp(`^<!-- section: ${n}\\.md -->\\n# Orchestrator: ${n}`)) // 0.6.79: the marker starts its section
})

// ---- 0.6.80: earlier turns' tool calls for the judge (<sid>.hist.md) ---------------------------------------------------
const histOf = (dir, sid = 's1') => { const p = join(dir, `${sid}.hist.md`); return existsSync(p) ? readFileSync(p, 'utf8') : '' }
test('0.6.80 history: a new prompt moves the ending turn\'s calls to <sid>.hist.md (head/tail in and out, turn header with J ask); the digest points to it; prompts stay silent', () => {
  const { sb, dir, read } = dgBox()
  prompt(sb, 'check the release steps', 'p1')
  tool(sb, 'mcp__memory__memory_read', { path: '/areas/x.md' }, 'Release steps: build zip, HASHMATCH-42 compare by hash')
  tool(sb, 'Read', { file_path: '/work/notes.txt' }, 'NOTES-BODY')
  assert.ok(!histOf(dir).includes('NOTES-BODY')) // the turn is still open: its calls are in the digest only (J's message is already in the history)
  const r = prompt(sb, 'and the next one?', 'p2')
  assert.equal(r.out, '') // no card twice, nothing printed for the history
  const h = histOf(dir)
  assert.match(h, /\n=== TURN \S+ \| J asked: check the release steps ===\n1\. mcp__memory__memory_read \| in: \{"path":"\/areas\/x\.md"\} \| ok \| out: Release steps: build zip, HASHMATCH-42/)
  assert.match(h, /2\. Read \| in: \{"file_path":"\/work\/notes\.txt"\} \| ok \| out: NOTES-BODY/)
  const d = read()
  assert.match(d, /== TOOL CALLS THIS TURN[^\n]*\n\(none\)/); assert.match(d, /ending \.hist\.md/)
  prompt(sb, 'third', 'p3') // a turn with no calls adds nothing
  assert.equal((histOf(dir).match(/=== TURN /g) ?? []).length, 1) // a turn with no calls adds no TURN block
})
test('0.6.80 history: search and fetch results are not repeated (pointer to .web.md); failed calls and subagent tags kept', () => {
  const { sb, dir } = dgBox()
  prompt(sb, 'look it up', 'p1')
  tool(sb, 'WebSearch', { query: 'q1' }, 'WEB-RESULT-BODY '.repeat(50))
  sb.run('PostToolUseFailure', { tool_name: 'Bash', tool_input: { command: 'make' }, error: 'BUILD-ERR' })
  sb.run('PostToolUse', { tool_name: 'Grep', tool_input: { pattern: 'x' }, tool_response: 'SUB-OUT', agent_id: 'a1', agent_type: 'Explore' })
  prompt(sb, 'next', 'p2')
  const h = histOf(dir)
  assert.ok(!h.includes('WEB-RESULT-BODY')); assert.match(h, /1\. WebSearch \| in: \{"query":"q1"\} \| ok \| out: \(full text in the \.web\.md file/)
  assert.match(h, /2\. Bash \| .*\| error \| out: BUILD-ERR/)
  assert.match(h, /3\. Grep \[subagent Explore\] \| .*SUB-OUT/)
})
test('0.6.80 history: the judge\'s own digest reads are not recorded', () => {
  const { sb, dir } = dgBox()
  prompt(sb, 'go', 'p1')
  tool(sb, 'Read', { file_path: join(dir, 's1.md') }, 'DIGEST-SELF')
  tool(sb, 'Read', { file_path: join(dir, 's1.hist.md') }, 'HIST-SELF')
  prompt(sb, 'next', 'p2')
  assert.ok(!histOf(dir).includes('=== TURN ') && !histOf(dir).includes('SELF'))
})
test('0.6.80 history: bounded at 30,000 chars, newest turns kept from a turn header', () => {
  const { sb, dir } = dgBox()
  for (let i = 1; i <= 25; i++) { prompt(sb, `turn ${i}`, `p${i}`); for (let k = 0; k < 2; k++) tool(sb, 'Bash', { command: `T${i}-${k} ${'c'.repeat(700)}` }, 'r'.repeat(700)) }
  prompt(sb, 'last', 'p99')
  const h = histOf(dir)
  assert.ok(h.length <= 30_000, String(h.length))
  assert.match(h, /^\(older turns dropped\)\n=== (TURN|J MESSAGE) /)
  assert.ok(h.includes('T25-1')); assert.ok(!h.includes('T1-0 '))
  assert.ok(!readdirSync(dir).some(f => f.includes('.tmp-')))
})
test('0.6.80 history: unwritable digest dir -> silent, exit 0, the prompt still recorded', () => {
  const sb = sandbox({ DG_SH_DIGEST_DIR: '/proc/nope/dg' })
  prompt(sb, 'a', 'p1'); tool(sb, 'Read', { file_path: '/x' }, 'y')
  const r = prompt(sb, 'b', 'p2')
  assert.equal(r.code, 0); assert.equal(r.out, ''); assert.equal(r.err, '')
  assert.equal(sb.state().nPrompts, 2)
})
// Replay of the 3 Dec false-flag pattern: a claim sourced only by an EARLIER turn's tool output must be findable by the judge in the
// files it is told to Read; a claim with no evidence anywhere must still be absent from all of them (so the judge still flags it).
test('0.6.80 replay (3 Dec pattern): prior-turn-only evidence is in the judge\'s files; an unsourced claim is in none; SECTION A says so', () => {
  const { sb, dir, read } = dgBox()
  prompt(sb, 'what are the release steps?', 'p1')
  tool(sb, 'mcp__memory__memory_read', { path: '/areas/orchestrator-skill.md' }, `${'m'.repeat(800)} companion zip via build-sh-zip.sh after node --test ${'n'.repeat(800)}`)
  prompt(sb, 'ok, summarise them', 'p2') // turn 2: no tool calls; the reply re-states turn 1's finding
  const sourced = 'build-sh-zip.sh after node --test'
  const unsourced = 'released to 412 installs'
  const files = [read(), histOf(dir), existsSync(join(dir, 's1.web.md')) ? readFileSync(join(dir, 's1.web.md'), 'utf8') : '']
  assert.ok(!files[0].includes(sourced)) // the digest alone (this turn) would have flagged it: the 3 Dec false flag
  assert.ok(files[1].includes(sourced)) // from the middle of a 1,650-char read: a read keeps head and tail 1,000 each in the history
  for (const f of files) assert.ok(!f.includes(unsourced))
  const agent = JSON.parse(readFileSync(new URL('../../sh-plugin/hooks.json', import.meta.url), 'utf8')).hooks.Stop.flatMap(h => h.hooks).find(h => h.type === 'agent')
  const a = agent.prompt.split('SECTION B (turn-end check)')[0]
  assert.match(a, /<S>\.hist\.md/)
  assert.match(a, /A call there counts like one this turn/)
  assert.match(a, /never Read other paths to check a claim/)
  assert.match(a, /treat a file or memory as read unless a call read it/)
  assert.match(a, /flag for a source you cannot open/)
  assert.match(a, /flag only what none backs/) // the check is not loosened: no evidence anywhere -> still flagged
})
test('0.6.80 history: a read keeps head and tail 1,000 chars each; other tools keep 300 each (as the digest)', () => {
  const { sb, dir, read } = dgBox()
  prompt(sb, 'go', 'p1')
  tool(sb, 'Read', { file_path: '/f' }, `${'a'.repeat(700)} READ-MID ${'b'.repeat(700)}`)
  tool(sb, 'Bash', { command: 'cat /f' }, `${'a'.repeat(700)} BASH-MID ${'b'.repeat(700)}`)
  tool(sb, 'mcp__memory__memory_read', { path: '/p' }, `${'x'.repeat(3000)} FAR-MID ${'y'.repeat(3000)}`)
  assert.ok(!read().includes('READ-MID')) // the digest is unchanged: 300 + 300
  prompt(sb, 'next', 'p2')
  const h = histOf(dir)
  assert.ok(h.includes('READ-MID')); assert.ok(!h.includes('BASH-MID')); assert.ok(!h.includes('FAR-MID'))
  assert.ok(h.includes('x'.repeat(1000))); assert.ok(!h.includes('x'.repeat(1001)))
})

// 0.6.81 post-send Efficiency/Leap follow-up (ported from the mod's postSendAsk, medium mode).
const LONG = Array.from({ length: 12 }, (_, i) => `Line ${i}: checked the clause numbering and cross references in schedule ${i} against the base draft.`).join('\n')
const work = (sb) => tool(sb, 'Bash', { command: 'make build' }, 'built') // a non-read-only call
const pendingFile = (sb, sid = 's1') => join(sb.dirs.state, `${sid}.postask`)
test('0.6.83 post-send ask: a substantive reply after tool work never blocks; it waits in a marker and rides the next prompt once', () => {
  const sb = sandbox(); prompt(sb, 'go', 'p1'); work(sb)
  assert.equal(stop(sb, LONG, { prompt_id: 'p1' }).out, '') // no block, no forced turn
  assert.ok(existsSync(pendingFile(sb)))
  assert.equal(existsSync(join(sb.dirs.state + '-digest', 's1.stop.md')), false) // SECTION C marker only when the hook blocks: the agent judge still runs
  const n = prompt(sb, 'next', 'p2')
  assert.match(n.out, /^\[dispatch-guard\] Post-send: J already has your previous reply\. Never repeat it\. Efficiency: /)
  assert.match(n.out, /giving a line is the default\. Put it as an \*\*Efficiency:\*\* or \*\*Leap:\*\* line at the end of your reply to this message; add nothing, and do not mention it, only when you have looked and there is none\./)
  assert.doesNotMatch(n.out, /follow-up message|visible output|Nothing to add/)
  assert.equal(existsSync(pendingFile(sb)), false) // cleared: delivered once
  assert.equal(prompt(sb, 'third', 'p3').out, '') // a second prompt carries no ask
})
test('0.6.83 post-send ask: a rule flag blocks with the flag only; the ask goes to the marker', () => {
  const sb = sandbox(); prompt(sb, 'go', 'p1'); work(sb)
  const r = blocked(stop(sb, `${LONG}\nWant me to push it if you like?${PAD}`, { prompt_id: 'p1' }))
  assert.match(r.reason, /offer-guard/); assert.doesNotMatch(r.reason, /Post-send/)
  assert.match(r.reason, /Reply with only the words that change, one short line per flag; never repeat a line already sent\.$/)
  assert.ok(existsSync(pendingFile(sb))); assert.ok(existsSync(join(sb.dirs.state + '-digest', 's1.stop.md')))
  assert.match(prompt(sb, 'next', 'p2').out, /Post-send/)
})
test('0.6.85 post-send ask: also set on a turn with no calls or only read-only calls, and never blocks', () => {
  const none = sandbox(); prompt(none, 'go', 'p1')
  assert.equal(stop(none, LONG, { prompt_id: 'p1' }).out, ''); assert.ok(existsSync(pendingFile(none)))
  const ro = sandbox(); prompt(ro, 'go', 'p1'); tool(ro, 'Read', { file_path: '/f' }); tool(ro, 'mcp__memory__memory_read', { path: '/p' })
  assert.equal(stop(ro, LONG, { prompt_id: 'p1' }).out, ''); assert.ok(existsSync(pendingFile(ro)))
})
test('0.6.81 follow-up: silent when there is nothing to add (short reply, or both lines already there)', async () => {
  const { followUpAsk } = await import('./dg-hook.mjs')
  const sb = sandbox(); prompt(sb, 'go', 'p1')
  assert.equal(stop(sb, 'Done: pushed.\nNothing else open.', { prompt_id: 'p1' }).out, '')
  assert.equal(stop(sb, `${LONG}\n**Efficiency:** none.\n**Leap:** none.`, { prompt_id: 'p2' }).out, '')
  assert.equal(followUpAsk('One line only, however long it runs on and on.'), undefined)
  assert.equal(followUpAsk('```\n' + LONG + '\n```\nok'), undefined) // code blocks do not count
  assert.ok(followUpAsk(Array.from({ length: 5 }, (_, i) => `- item ${i}`).join('\n'))) // 5 list lines count
  assert.match(followUpAsk(`${LONG}\n**Leap:** x`), /Post-send/) // one line present: still asked
})
test('0.6.83 post-send ask: no marker when the reply is short or already has both lines; the mod live -> silent', () => {
  const sb = sandbox(); prompt(sb, 'go', 'p1'); work(sb)
  stop(sb, 'Done: pushed.\nNothing else open.', { prompt_id: 'p1' }); assert.equal(existsSync(pendingFile(sb)), false)
  const sbm = sandbox(); writeFileSync(join(sbm.dirs.mod, 'dispatch-guard_synced-x.json'), '{}'); prompt(sbm, 'go', 'p1'); work(sbm)
  assert.equal(stop(sbm, LONG, { prompt_id: 'p1' }).out, ''); assert.equal(existsSync(pendingFile(sbm)), false)
  const bad = sandbox(); prompt(bad, 'go', 'p1')
  const rb = bad.run('Stop', { stop_hook_active: false, last_assistant_message: LONG, prompt_id: 'p1', background_tasks: 'x' })
  assert.equal(rb.code, 0)
})
test('0.6.83 item 1: a call with PreToolUse but no result is listed as attempted, no result recorded; a call with a result is not', () => {
  const { sb, dir, read } = dgBox()
  prompt(sb, 'release it', 'p1')
  const cmd = { command: 'git push origin release-sh-0.6.82' }
  assert.equal(sb.run('PreToolUse', { tool_name: 'Bash', tool_input: cmd, prompt_id: 'p1' }).out, '')
  sb.run('PreToolUse', { tool_name: 'Read', tool_input: { file_path: '/ok.txt' }, prompt_id: 'p1' })
  tool(sb, 'Read', { file_path: '/ok.txt' }, 'fine')
  const d = read()
  assert.match(d, /\d+\. attempted: Bash \{"command":"git push origin release-sh-0\.6\.82"\} \| no result recorded \(refused or failed\)/)
  assert.ok(!/attempted: Read/.test(d)); assert.match(d, /Read \| in: \{"file_path":"\/ok\.txt"\} \| ok/)
  sb.run('PreToolUse', { tool_name: 'Agent', tool_input: { description: 'build' }, prompt_id: 'p1' })
  fail(sb, 'Agent', { description: 'build' }, 'Permission for this action was denied by the Claude Code auto mode classifier')
  assert.match(read(), /Agent \| in: \{"description":"build"\} \| error \| out: Permission for this action was denied/) // a failed call keeps tool, input and the error text
  prompt(sb, 'next', 'p2')
  assert.match(histOf(dir), /attempted: Bash .*release-sh-0\.6\.82.* \| no result recorded \(refused or failed\)/) // earlier turns keep it too
})
test('0.6.83 item 2: each J message goes to the history file at UserPromptSubmit (3,000 chars, head and tail), for any later turn', () => {
  const { sb, dir } = dgBox()
  prompt(sb, 'measured: 11,095,261 cached tokens over 48 requests', 'p1')
  prompt(sb, 'what per step?', 'p2'); prompt(sb, 'and now?', 'p3')
  const h = histOf(dir)
  assert.match(h, /\n=== J MESSAGE \S+ [^\n]*===\nmeasured: 11,095,261 cached tokens over 48 requests\n/)
  assert.ok(h.includes('what per step?'))
  const big = `HEADWORD ${'m'.repeat(5000)} TAILWORD`
  prompt(sb, big, 'p4')
  const h2 = histOf(dir)
  assert.ok(h2.includes('HEADWORD') && h2.includes('TAILWORD') && h2.includes('[... cut ...]'))
  assert.ok(!h2.includes('m'.repeat(1600)))
  assert.ok(h2.length <= 30_000)
})
test('0.6.83 item 3 + 1 + 2: SECTION A wording (labelled claims, attempted lines, J figures) is in the agent prompt, which stays under 5100 chars', () => {
  const agent = JSON.parse(readFileSync(new URL('../../sh-plugin/hooks.json', import.meta.url), 'utf8')).hooks.Stop.flatMap(h => h.hooks).find(h => h.type === 'agent')
  const a = agent.prompt.split('SECTION B (turn-end check)')[0]
  assert.match(a, /or a claim the reply labels inferred, unverified, an estimate or its own count\/read-back \(\(a\) still applies\)/)
  assert.match(a, /An "attempted:" line backs only that the call was attempted and refused or failed\./)
  assert.match(a, /A figure or fact in any J message this chat is sourced, as is arithmetic on them\./)
  assert.match(a, /\(earlier turns' calls, J's messages\)/)
  assert.ok(agent.prompt.length < 5100, String(agent.prompt.length))
})
test('0.6.81 one interruption per turn: a command-hook send-back leaves the marker the agent hook checks before any ok false; a new prompt clears it', () => {
  const hooks = JSON.parse(readFileSync(new URL('../../sh-plugin/hooks.json', import.meta.url), 'utf8'))
  const a = hooks.hooks.Stop.flatMap(h => h.hooks).find(h => h.type === 'agent')
  assert.ok(a.prompt.includes('SECTION C: before any ok false, Read <S>.stop.md beside the digest; if it exists, return {"ok":true}.'))
  assert.ok(a.prompt.indexOf('SECTION C') < a.prompt.indexOf('SECTION A (evidence rules)'))
  const sb = sandbox(); sb.setSid('s/1'); prompt(sb, 'go', 'p1')
  const mark = join(sb.dirs.state + '-digest', 's_1.stop.md') // <S> as the agent prompt derives it
  // both would fire: the rule check (offer) and the agent's section B (an offer is work left open)
  const r = blocked(stop(sb, `${LONG}\nWant me to push it if you like?${PAD}`, { prompt_id: 'p1' }))
  assert.match(r.reason, /offer-guard/)
  assert.ok(existsSync(mark), 'marker written with the send-back')
  assert.equal(stop(sb, LONG, { prompt_id: 'p1' }).out, '') // and the command hook itself stays silent for the rest of the turn
  prompt(sb, 'next', 'p2')
  assert.ok(!existsSync(mark), 'a new J prompt clears it')
  assert.equal(stop(sb, 'Done: pushed.\nNothing else open.', { prompt_id: 'p2' }).out, '')
  assert.ok(!existsSync(mark), 'a silent Stop writes no marker, so the agent hook may still speak')
})
