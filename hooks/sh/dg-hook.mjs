#!/usr/bin/env node
// dispatch-guard settings-hook: runs the core checks as plain command hooks in chats where the plugin's hooks module (hooks/register.ts) does not load.
// Medium mode only (no save gate: that is deep-mode only).
// Usage: node "${CLAUDE_PLUGIN_ROOT}/hooks/sh/dg-hook.mjs" <UserPromptSubmit|PreToolUse|PostToolUse|PostToolUseFailure|Stop|SessionStart|PreCompact>   (hook JSON on stdin)
// Never throws to the user: any error -> exit 0, silent, error appended to <state dir>/errors.log.
//
// State is safe under concurrent hook processes with no locking on the hot path:
//   <sid>.log   append-only event log, one JSON line per event (fs.appendFileSync = one O_APPEND write); every run folds it into state on read.
//   <sid>.card  marker created with the exclusive flag ('wx'): whoever creates it owns the once-per-session card; it holds the hash of the card last injected, a changed card is injected again (0.6.86); claimed BEFORE printing; PreCompact deletes it so the card returns after compaction.
//   <sid>.blk-<h>  same, per turn: the one Stop interruption of that turn.
//   <digest dir>/<sid>.hist.md  earlier turns' tool calls for the judge (0.6.80), appended at each prompt, bounded; <sid>.web.md  full recent search and fetch results (0.6.76).
//   <digest dir>/<sid>.md  per-session digest (J's ask, the turn's tool calls, sent messages, agent launches, recent turns) for the agent-type Stop hook's judge; rewritten atomically (temp + rename) on UserPromptSubmit, PostToolUse and PostToolUseFailure.
//   <sid>.json  snapshot written only by compaction (log over LOG_CAP): the log is renamed to <sid>.log.cmp-*, folded into the snapshot (temp + rename), then deleted.
import { readFileSync, writeFileSync, appendFileSync, mkdirSync, readdirSync, statSync, writeSync, renameSync, unlinkSync, rmSync, existsSync, openSync, closeSync, readSync, utimesSync, realpathSync } from 'node:fs'
import { join, resolve, dirname, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash, randomBytes } from 'node:crypto'
import { Worker } from 'node:worker_threads'
import * as C from './checks.mjs'

const env = process.env
// Hard exit: no invocation may outlive the hook timeout (10 s), whatever blocks.
const isMain = !!process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) setTimeout(() => process.exit(0), 8000).unref()
// Overridable for tests.
export const MOD_DIR = env.DG_SH_MOD_DIR ?? '/root/.claude/plugins/store'
export const MOD_RE = /^dispatch-guard.*\.json$/
export const MOD_WINDOW_HOURS = Number(env.DG_SH_MOD_WINDOW_HOURS ?? 12)
export const SKILLS_DIR = env.DG_SH_SKILLS_DIR ?? '/root/.claude/skills/synced'
const STATE_BASE = env.DG_SH_STATE_DIR ?? (env.CLAUDE_PLUGIN_DATA && env.CLAUDE_PLUGIN_DATA !== '' ? env.CLAUDE_PLUGIN_DATA : '/tmp/dispatch-guard-sh')
const LOG_CAP = Number(env.DG_SH_LOG_CAP ?? 2_000_000) // bytes; over it the log is compacted into the snapshot
const CHECK_BUDGET_MS = Number(env.DG_SH_CHECK_BUDGET_MS ?? 5000)
const MAX_CALLS = 200
const MAX_ACTS = 400 // same cap as the hooks module (register.ts)
const BOUND_MS = 500 // every retry loop (mkdir, lock waits) is bounded by this much elapsed time and by BOUND_TRIES attempts
const BOUND_TRIES = 8
const CMP_GRACE_MS = Number(env.DG_SH_CMP_GRACE_MS ?? 60_000) // a compacted log file stays this long so a late append to its inode is still read
const CORPUS_CAP = 200_000
const STOP_TEXT_CAP = 20_000 // chars of the reply the checks see (the end of it)
const HAY_CAP = 60_000 // chars of one act's evidence kept verbatim
const HAY_TURN_CAP = 600_000 // chars of act evidence kept verbatim per turn
const TOKEN_CAP = 20_000 // chars of distinct words kept for evidence past the verbatim cap
const PRUNE_MS = 14 * 24 * 3600_000
// The digest the judge reads. The agent prompt names this path, so it must not depend on placeholder substitution (the docs only document $ARGUMENTS in prompt strings).
export const DIGEST_DIR = env.DG_SH_DIGEST_DIR ?? '/tmp/dispatch-guard-sh-digest'
export const DIGEST_CAP = 12_000
const DG_ASK_CAP = 2000
const DG_PREV_CAP = 150
const DG_PREV_N = 3
const DG_CALL_FIELD = 300
const DG_SENT_CAP = 3000 // chars for the sent-messages section
const DG_AGENT_CAP = 1500
const DG_SENT_NOTE = '[dispatch-guard] J now has that message on screen. The final reply adds only what is new; never write it again, in the same or other words.'
const DG_REPEAT_MIN_WORDS = 25
const DG_REPEAT_SHARE = 0.6
// 0.6.74/0.6.82: every send-back ends with this, so the model answers with the changed words alone, never a line J already read (J 3 Dec)
const DG_SENDBACK_TAIL = 'Reply with only the words that change, one short line per flag; never repeat a line already sent.'
const DG_KEEP = 150 // tool records kept per turn in state
const ERR_CAP = 200 * 1024
const ERR_KEEP = 100 * 1024
const HEADER = '[dispatch-guard settings-hook] orchestrator card (live)'
const CARRY_PREFIX = '[dispatch-guard] carried from last reply: '

const out = (s) => { try { writeSync(1, s) } catch { /* ignore */ } }
const sleepMs = (ms) => { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms) } catch { /* ignore */ } }
// The state dir exists, or false. Never mkdirSync(recursive): on a path the OS keeps refusing (e.g. under /proc) that call can spin forever.
// Bounded by BOUND_TRIES attempts and BOUND_MS elapsed per directory level, with a sleep between attempts; the result is cached for the process.
const mkBounded = (target) => {
  const start = Date.now()
  const mk = (p, depth) => {
    for (let i = 0; i < BOUND_TRIES && Date.now() - start < BOUND_MS; i++) {
      try { mkdirSync(p); return true } catch (e) {
        if (e?.code === 'EEXIST') { try { return statSync(p).isDirectory() } catch { return false } }
        if (e?.code !== 'ENOENT' || depth >= 32) return false
        const up = dirname(p)
        if (up === p || !mk(up, depth + 1)) return false
      }
      sleepMs(Math.min(10 * (i + 1), 100))
    }
    return false
  }
  return mk(target, 0)
}
let dirOk
const ensureDir = () => {
  if (dirOk !== undefined) return dirOk
  dirOk = mkBounded(STATE_BASE)
  return dirOk
}
const logError = (e) => {
  try {
    if (!ensureDir()) return
    appendFileSync(join(STATE_BASE, 'errors.log'), `${new Date().toISOString()} ${String(e?.stack ?? e).slice(0, 2000)}\n`)
  } catch { /* nothing more to do */ }
}

export const modActive = () => {
  try {
    const now = Date.now()
    for (const f of readdirSync(MOD_DIR)) {
      if (!MOD_RE.test(f)) continue
      const age = now - statSync(join(MOD_DIR, f)).mtimeMs
      if (age <= MOD_WINDOW_HOURS * 3600_000) return true
    }
  } catch { /* no store dir: mod not active */ }
  return false
}

// ---- state: append-only event log folded on read ----------------------------------------------------------------------
const safeId = (s) => String(s ?? 'nosession').replace(/[^\w.-]/g, '_').slice(0, 80) || 'nosession'
const base = (sid) => join(STATE_BASE, safeId(sid))
const logPath = (sid) => `${base(sid)}.log`
const snapPath = (sid) => `${base(sid)}.json`
const freshState = () => ({ v: 2, prompts: [], nPrompts: 0, calls: [], said: '', own: [], web: '', corpusPrev: '', openLaunches: [], dark: [], turn: null, carry: [], carryKey: '', folded: {} })
const newTurn = (pid, asked) => ({ pid, asked, corpus: '', hayLen: 0, anyTool: false, looked: false, wrote: false, acted: false, landed: false, saved: false, askTool: false, changed: false, launch: false, acts: [], ask: '', dg: [] })

// Evidence kept for claim-ahead matching: the first `room` chars verbatim, and for the rest the distinct whitespace-delimited words
// (each <= 200 chars, <= TOKEN_CAP chars in all). A key matches a word iff it matches inside the text, so word-level matching survives the cap.
const squeeze = (hay, room = HAY_CAP) => {
  const lim = Math.max(0, Math.min(HAY_CAP, room))
  if (hay.length <= lim) return hay
  const seen = new Set()
  let size = 0
  const words = []
  for (const w of hay.slice(Math.max(0, lim - 200)).split(/\s+/)) {
    const k = w.slice(0, 200)
    if (k === '' || seen.has(k)) continue
    if (size + k.length + 1 > TOKEN_CAP) break
    seen.add(k); size += k.length + 1; words.push(k)
  }
  return `${hay.slice(0, lim)} ${words.join(' ')}`
}

// The reducer: one event -> state. Pure on (state, event), so any interleaving of appends folds to the same kind of state.
function apply(st, ev) {
  switch (ev.k) {
    case 'prompt': {
      const prev = st.turn
      st.nPrompts += 1
      if (prev?.early === true && (prev.pid === ev.pid || prev.pid === 'unknown')) { // a PostToolUse raced ahead of this prompt: keep what it recorded
        prev.pid = ev.pid; prev.asked = ev.j; prev.ask = ev.ask ?? ''; prev.corpus = `${ev.corpus} ${prev.corpus}`.slice(0, CORPUS_CAP + 50_000); delete prev.early
      } else {
        if (prev) st.corpusPrev = `${st.corpusPrev} ${prev.corpus}`.slice(-100_000)
        st.turn = newTurn(ev.pid, ev.j)
        st.turn.corpus = ev.corpus
        st.turn.ask = ev.ask ?? ''
      }
      if (ev.j !== '') st.said = `${st.said}\n${ev.j}`.slice(-50_000)
      st.prompts.push({ id: ev.pid, t: ev.t, text: ev.text, j: ev.j150 ?? '' })
      if (st.prompts.length > 50) st.prompts.splice(0, st.prompts.length - 50)
      if (ev.fin.length > 0) st.openLaunches = st.openLaunches.filter(x => !ev.fin.includes(x))
      if (ev.carryTaken > 0) st.carry = st.carry.slice(ev.carryTaken)
      return
    }
    case 'pre': { // 0.6.83: a call attempted; removed again when its result (PostToolUse or PostToolUseFailure) is recorded
      if (!st.turn) { st.turn = newTurn(ev.pid ?? 'unknown', ''); st.turn.early = true }
      const t = st.turn
      t.pre = Array.isArray(t.pre) ? t.pre : []
      t.pre.push({ tool: ev.tool, in: ev.in })
      if (t.pre.length > DG_KEEP) t.pre.splice(0, t.pre.length - DG_KEEP)
      return
    }
    case 'post': {
      if (!st.turn) { st.turn = newTurn(ev.pid ?? 'unknown', ''); st.turn.early = true }
      const t = st.turn
      if (Array.isArray(t.pre) && ev.call) { const i = t.pre.findIndex(x => x.tool === ev.call.tool && x.in === ev.call.input); if (i >= 0) t.pre.splice(i, 1) }
      if (ev.dg) { t.dg = Array.isArray(t.dg) ? t.dg : []; t.dg.push(ev.dg); if (t.dg.length > DG_KEEP) t.dg.splice(0, t.dg.length - DG_KEEP) }
      st.calls.push({ ...ev.call, t: ev.t, pid: t.pid })
      if (st.calls.length > MAX_CALLS) st.calls.splice(0, st.calls.length - MAX_CALLS)
      if (ev.err) return
      t.anyTool = true
      for (const k of ['looked', 'wrote', 'changed', 'acted', 'landed', 'saved', 'askTool']) if (ev.f[k]) t[k] = true
      if (t.acts.length < MAX_ACTS) {
        for (const a of ev.acts) {
          const hay = squeeze(a.hay, HAY_TURN_CAP - t.hayLen)
          t.hayLen += hay.length
          t.acts.push({ ...a, hay })
        }
      }
      if (ev.web !== undefined && st.web.length < 100_000) st.web += ` ${ev.web}`
      if (ev.launchId !== undefined) { t.launch = true; if (!st.openLaunches.includes(ev.launchId)) st.openLaunches.push(ev.launchId); st.openLaunches = st.openLaunches.slice(-50) }
      if (t.corpus.length < CORPUS_CAP) t.corpus += ev.corpus
      return
    }
    case 'stop': {
      for (const d of ev.dark) st.dark.push({ t: ev.t, pid: ev.pid, id: d.id, line: d.line, dark: true })
      if (st.dark.length > 200) st.dark.splice(0, st.dark.length - 200)
      st.own.push(ev.own); if (st.own.length > 10) st.own.shift()
      if (ev.carry.length > 0 && st.carryKey !== ev.key) { st.carryKey = ev.key; for (const l of ev.carry) if (!st.carry.includes(l)) st.carry.push(l) }
      return
    }
    default:
  }
}

const readText = (text, st) => {
  for (const line of text.split('\n')) {
    if (line === '') continue
    let ev
    try { ev = JSON.parse(line) } catch { continue } // a torn or corrupt line costs only itself
    try { apply(st, ev) } catch { /* skip an event that does not fit */ }
  }
}
// snapshot, then un-folded compaction files, then the live log. Retries if a compaction removes a file mid-read.
function fold(sid, withLog = true) {
  for (let attempt = 0; ; attempt++) {
    try {
      const prefix = `${safeId(sid)}.log.cmp-`
      const cmps = readdirSync(STATE_BASE).filter(f => f.startsWith(prefix)).sort()
      let st = freshState()
      try { st = { ...freshState(), ...JSON.parse(readFileSync(snapPath(sid), 'utf8')) } } catch { /* absent or corrupt snapshot: start empty; the card marker, not state, decides the card */ }
      // folded: compaction file -> bytes already in the snapshot (an older snapshot kept a list of names: those are fully folded)
      if (Array.isArray(st.folded)) st.folded = Object.fromEntries(st.folded.map(f => [f, Number.MAX_SAFE_INTEGER]))
      else if (st.folded === null || typeof st.folded !== 'object') st.folded = {}
      const rd = {}
      for (const f of cmps) { // only what lies past the folded bytes: a line appended to the old inode after the fold is picked up here
        const buf = readFileSync(join(STATE_BASE, f))
        rd[f] = buf.length
        const from = Number(st.folded[f] ?? 0)
        if (buf.length > from) readText(buf.subarray(from).toString('utf8'), st)
      }
      if (withLog) { try { readText(readFileSync(logPath(sid), 'utf8'), st) } catch (e) { if (e?.code !== 'ENOENT') throw e } }
      st.cmps = cmps
      st.rd = rd
      return st
    } catch (e) { if (e?.code === 'ENOENT' && attempt < 3) continue; throw e }
  }
}
export const loadState = (sid) => { try { const st = fold(sid); delete st.cmps; delete st.rd; return st } catch { return freshState() } }

const appendEvent = (sid, ev) => {
  try {
    if (!ensureDir()) return false
    appendFileSync(logPath(sid), `\n${JSON.stringify(ev)}\n`)
  } catch (e) { logError(e); return false }
  try { if (statSync(logPath(sid)).size > LOG_CAP) compact(sid) } catch (e) { if (e?.code !== 'ENOENT') logError(e) } // ENOENT: another run's compaction renamed the log; nothing to do
  return true
}

// Compaction: best effort, one compactor at a time (mkdir lock). The log is renamed (atomic) so concurrent appends start a new log.
function compact(sid) {
  const lock = `${base(sid)}.lock`
  try { mkdirSync(lock) } catch {
    try { if (Date.now() - statSync(lock).mtimeMs > 30_000) rmSync(lock, { recursive: true, force: true }) } catch { /* ignore */ }
    return
  }
  try {
    const cmp = `${safeId(sid)}.log.cmp-${String(Date.now()).padStart(15, '0')}-${randomBytes(3).toString('hex')}`
    try { renameSync(logPath(sid), join(STATE_BASE, cmp)) } catch (e) { if (e?.code === 'ENOENT') return; throw e } // already compacted by another run
    const st = fold(sid, false)
    const cmps = st.cmps
    const rd = st.rd
    delete st.cmps; delete st.rd
    st.folded = Object.fromEntries(cmps.map(f => [f, rd[f]]))
    const tmp = `${snapPath(sid)}.tmp-${randomBytes(3).toString('hex')}`
    writeFileSync(tmp, JSON.stringify(st))
    renameSync(tmp, snapPath(sid))
    // A run that opened the old log just before the rename may still append to it. So a compaction file is kept for CMP_GRACE_MS and every read takes
    // its bytes past the folded offset; only files older than the grace period are removed (their tail was folded by this or an earlier compaction).
    for (const f of cmps) {
      const ts = Number(f.slice(f.indexOf('.log.cmp-') + 9, f.indexOf('.log.cmp-') + 24))
      if (!(Date.now() - ts < CMP_GRACE_MS)) { try { unlinkSync(join(STATE_BASE, f)) } catch { /* ignore */ } }
    }
  } finally { try { rmSync(lock, { recursive: true, force: true }) } catch { /* ignore */ } }
}

// A marker: true only for the one process that creates it. Any failure (including an unwritable dir) -> false.
const claim = (name, body = new Date().toISOString()) => {
  try { if (!ensureDir()) return false; writeFileSync(join(STATE_BASE, name), body, { flag: 'wx' }); return true } catch { return false }
}
// 0.6.86 (J 4 Dec, token use): the card marker also holds the hash of the card last injected in this session ("h:<16 hex>").
// The card is printed when the marker is new (first prompt, or freed by PreCompact) or holds a different hash (the card changed);
// otherwise nothing. A marker without a hash (written by 0.6.85 or earlier) adopts the current hash silently: no extra card on upgrade.
const cardHash = (card) => `h:${createHash('sha256').update(card).digest('hex').slice(0, 16)}`
const cardDue = (sid, card) => {
  const name = `${safeId(sid)}.card`; const h = cardHash(card)
  if (claim(name, h)) return true
  try {
    const f = join(STATE_BASE, name)
    const cur = readFileSync(f, 'utf8')
    if (cur === h) return false
    const tmp = `${f}.tmp-${randomBytes(4).toString('hex')}`; writeFileSync(tmp, h); renameSync(tmp, f)
    return /^h:[0-9a-f]{16}$/.test(cur)
  } catch { return false }
}
const blkName = (sid, key) => `${safeId(sid)}.blk-${createHash('sha1').update(key).digest('hex').slice(0, 16)}`
// "Once per turn": the prompt id when the event has one, else the number of prompts seen in the session.
const turnKey = (inp, st) => (inp.prompt_id !== undefined && inp.prompt_id !== null && String(inp.prompt_id) !== '' ? `p:${inp.prompt_id}` : `n:${st.nPrompts}`)

const short = (v, n = 300) => { let s; try { s = typeof v === 'string' ? v : JSON.stringify(v ?? '') } catch { s = String(v) } return s.length > n ? s.slice(0, n) : s }
const respText = (r) => typeof r === 'string' ? r : short(r, 400_000)

// ---- digest for the judge ----------------------------------------------------------------------------------------------
const dgId = (sid) => String(sid).replace(/[^A-Za-z0-9_-]/g, '_')
export const digestPath = (sid) => join(DIGEST_DIR, `${dgId(sid)}.md`)
// 0.6.81 one interruption per turn: written when this hook sends anything at Stop; the agent Stop hook (SECTION C) reads it before any ok:false; each prompt clears it.
// 0.6.83 (J 3 Dec "D1 yes"): the post-send ask never blocks a Stop; it waits in this marker and rides J's next prompt (once).
export const pendingAskPath = (sid) => join(STATE_BASE, `${safeId(sid)}.postask`)
export const stopMarkPath = (sid) => join(DIGEST_DIR, `${dgId(sid)}.stop.md`)
const markStop = (sid, key) => { try { if (mkBounded(DIGEST_DIR)) writeFileSync(stopMarkPath(sid), `${key} ${new Date().toISOString()}\n`) } catch (e) { logError(e) } }
const oneLine = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n)
// J's words only: no system-reminder or other non-J blocks (jText), no lines this hook injected itself.
const dgAsk = (prompt) => C.jText(prompt).split('\n').filter(l => !/^\s*\[dispatch-guard/.test(l)).join('\n').trim()
// Newest lines kept: lines (oldest first) are dropped from the front until the block fits `room` chars.
const newest = (lines, room, what) => {
  let kept = lines.slice()
  const size = (a) => a.reduce((n, l) => n + l.length + 1, 0)
  let dropped = 0
  while (kept.length > 1 && size(kept) + (dropped > 0 ? 40 : 0) > room) { kept.shift(); dropped++ }
  if (kept.length === 1 && kept[0].length > room) kept = [kept[0].slice(0, Math.max(0, room))]
  return dropped > 0 ? [`(${dropped} earlier ${what} omitted)`, ...kept] : kept
}
// 0.6.83 (J 3 Dec "Yes"): a call refused by a permission check before it ran fires neither PostToolUse nor PostToolUseFailure (this session's event log
// holds no event for the refused calls), so PreToolUse records each attempt; an attempt with no later result is listed here.
export const attemptLines = (turn, n = 0) => (Array.isArray(turn?.pre) ? turn.pre : []).map((x, i) => `${n + i + 1}. attempted: ${x.tool} ${x.in} | no result recorded (refused or failed)`)
export const buildDigest = (st) => {
  const t = st.turn ?? newTurn('unknown', '')
  const dg = Array.isArray(t.dg) ? t.dg : []
  const head = ['dispatch-guard-sh digest (plain text; written by the command hooks; the tool calls are the evidence for this turn)', 'Each "in" and "out" below is cut to its first and last 300 characters. Full text of this session\'s recent search and fetch results: the file beside this one ending .web.md (absent when there were none). Earlier turns\' tool calls: the file beside this one ending .hist.md (absent when there were none).']
  const ask = ['== J ASK (this turn) ==', (t.ask ?? '').slice(0, DG_ASK_CAP) || '(none recorded)']
  const prevs = st.prompts.slice(0, -1).slice(-DG_PREV_N).map((p, i, a) => `${i - a.length}: ${oneLine(p.j, DG_PREV_CAP)}`)
  const prev = ['== PREVIOUS TURNS (oldest first, J prompt each) ==', ...(prevs.length > 0 ? prevs : ['(none)'])]
  const sentAll = dg.filter(d => d.sent !== undefined).map(d => `- ${d.tool}: ${d.sent}`)
  const sent = ['== SENT TO J THIS TURN ==', ...(sentAll.length > 0 ? newest(sentAll, DG_SENT_CAP, 'messages') : ['(none)'])]
  const agAll = dg.filter(d => d.agent !== undefined).map(d => `- ${d.agent}`)
  const agents = ['== AGENT LAUNCHES THIS TURN ==', ...(agAll.length > 0 ? newest(agAll, DG_AGENT_CAP, 'launches') : ['(none)'])]
  const fixed = [head, ask, prev, sent, agents].map(b => b.join('\n')).join('\n\n')
  const callLines = dg.map((d, i) => `${i + 1}. ${d.tool}${d.sub !== undefined ? ` [${d.sub}]` : ''} | in: ${d.input} | ${d.ok} | out: ${d.res}`)
  callLines.push(...attemptLines(t, dg.length))
  const room = DIGEST_CAP - fixed.length - 60
  const calls = ['== TOOL CALLS THIS TURN (in order; newest kept) ==', ...(callLines.length > 0 ? newest(callLines, Math.max(0, room), 'calls') : ['(none)'])]
  return `${fixed}\n\n${calls.join('\n')}\n`.slice(0, DIGEST_CAP)
}
// 0.6.76 (J 3 Dec): the digest shows only the head and tail of each result, so a claim taken from the middle of a search result looked
// unsourced to the judge. The full text of the session's recent search and fetch results goes to a side file the judge can Read.
const DG_LOOKUP = /^(WebSearch|WebFetch)$|__(get_page_text|read_page)$/
const DG_LOOKUP_EACH = 20_000
const DG_LOOKUP_CAP = 40_000 // J 3 Dec: halved to bound the judge's reading
const DG_LOOKUP_KEEP = 25_000
const DG_LOOKUP_MARK = '\n=== LOOKUP '
export const lookupPath = (sid) => join(DIGEST_DIR, `${dgId(sid)}.web.md`)
const appendLookup = (sid, tool, input, rtext, sub) => {
  try {
    if (!mkBounded(DIGEST_DIR)) return
    const p = lookupPath(sid)
    appendFileSync(p, `${DG_LOOKUP_MARK}${new Date().toISOString()} ${tool}${sub !== undefined ? ` [${sub}]` : ''} | in: ${oneLine(short(input, 400), 400)} ===\n${String(rtext).slice(0, DG_LOOKUP_EACH)}\n`)
    if (statSync(p).size <= DG_LOOKUP_CAP) return
    const all = readFileSync(p, 'utf8')
    let tail = all.slice(-DG_LOOKUP_KEEP)
    const at = tail.indexOf(DG_LOOKUP_MARK)
    if (at > 0) tail = tail.slice(at)
    const tmp = `${p}.tmp-${randomBytes(4).toString('hex')}`
    writeFileSync(tmp, `(older lookups dropped)${tail}`)
    renameSync(tmp, p)
  } catch (e) { logError(e) }
}
// 0.6.80 (J 3 Dec, "D2 ok"): about 3 of 4 judge send-backs on 3 Dec were false "unsourced" flags on claims an EARLIER turn's tool call
// had sourced (the digest lists only this turn's calls). At each new prompt, the ending turn's calls go to <sid>.hist.md (same line
// format as the digest: head and tail of input and result); search and fetch results point to .web.md instead of repeating it.
// Bounded: past HIST_CAP the newest HIST_KEEP chars are kept, cut at a turn header.
const DG_HIST_CAP = 30_000
const DG_HIST_KEEP = 20_000
const DG_HIST_MARK = '\n=== TURN '
// 0.6.83 (J 3 Dec "Yes"): each J message goes to the history file at UserPromptSubmit, so a figure J stated in any earlier message is checkable.
// Chosen: 3,000 chars per message (head 1,500 + tail 1,500, cut marked), inside the same 30,000 cap / 20,000 keep; a trim cuts at either header.
const DG_HIST_JMARK = '\n=== J MESSAGE '
const DG_HIST_JMSG = 3000
const DG_HIST_HEAD = /\n=== (TURN|J MESSAGE) /
const DG_HIST_READ = /^Read$|memory_read$|read_file$|read_artifact$/
const DG_HIST_READ_FIELD = 1000
export const histPath = (sid) => join(DIGEST_DIR, `${dgId(sid)}.hist.md`)
export const histBlock = (turn, when) => {
  const dg = Array.isArray(turn?.dg) ? turn.dg : []
  if (dg.length === 0 && attemptLines(turn).length === 0) return ''
  const lines = dg.map((d, i) => `${i + 1}. ${d.tool}${d.sub !== undefined ? ` [${d.sub}]` : ''} | in: ${d.input} | ${d.ok} | out: ${DG_LOOKUP.test(d.tool) && d.ok === 'ok' ? '(full text in the .web.md file while kept there)' : (d.wide ?? d.res)}`)
  lines.push(...attemptLines(turn, dg.length))
  return `${DG_HIST_MARK}${when} | J asked: ${oneLine(turn.ask, DG_PREV_CAP) || '(none recorded)'} ===\n${lines.join('\n')}\n`
}
export const jMessageBlock = (text, when) => {
  const t = String(text ?? '').trim()
  if (t === '') return ''
  const body = t.length <= DG_HIST_JMSG ? t : `${t.slice(0, DG_HIST_JMSG / 2)} [... cut ...] ${t.slice(-DG_HIST_JMSG / 2)}`
  return `${DG_HIST_JMARK}${when} (J's words, any figure or fact in it is sourced) ===\n${body}\n`
}
const appendHist = (sid, turn, jMsg) => {
  try {
    const block = jMsg !== undefined ? jMessageBlock(jMsg, new Date().toISOString()) : histBlock(turn, new Date().toISOString())
    if (block === '' || !mkBounded(DIGEST_DIR)) return
    const p = histPath(sid)
    appendFileSync(p, block)
    if (statSync(p).size <= DG_HIST_CAP) return
    let tail = readFileSync(p, 'utf8').slice(-DG_HIST_KEEP)
    const at = tail.search(DG_HIST_HEAD)
    if (at > 0) tail = tail.slice(at)
    const tmp = `${p}.tmp-${randomBytes(4).toString('hex')}`
    writeFileSync(tmp, `(older turns dropped)${tail}`)
    renameSync(tmp, p)
  } catch (e) { logError(e) }
}
// Atomic: temp file in the same dir, then rename. Any failure -> nothing left behind, no error to the user.
const writeDigest = (sid) => {
  let tmp
  try {
    if (!mkBounded(DIGEST_DIR)) return
    const text = buildDigest(loadState(sid))
    tmp = join(DIGEST_DIR, `${dgId(sid)}.md.tmp-${randomBytes(4).toString('hex')}`)
    writeFileSync(tmp, text)
    renameSync(tmp, digestPath(sid))
  } catch (e) {
    logError(e)
    if (tmp !== undefined) { try { unlinkSync(tmp) } catch { /* ignore */ } }
  }
}
const pruneDigests = () => {
  try {
    const now = Date.now()
    for (const f of readdirSync(DIGEST_DIR)) {
      try { if (/\.md(\.tmp-[0-9a-f]+)?$/.test(f) && now - statSync(join(DIGEST_DIR, f)).mtimeMs > PRUNE_MS) unlinkSync(join(DIGEST_DIR, f)) } catch { /* ignore */ }
    }
  } catch { /* ignore */ }
}

// ---- housekeeping ------------------------------------------------------------------------------------------------------
function prune() {
  try {
    const now = Date.now()
    for (const f of readdirSync(STATE_BASE)) {
      if (f === 'errors.log' || f === 'cards') continue
      try { if (now - statSync(join(STATE_BASE, f)).mtimeMs > PRUNE_MS) rmSync(join(STATE_BASE, f), { recursive: true, force: true }) } catch { /* ignore */ }
    }
  } catch { /* ignore */ }
  try {
    const p = join(STATE_BASE, 'errors.log')
    const size = statSync(p).size
    if (size > ERR_CAP) {
      const buf = Buffer.alloc(ERR_KEEP)
      const fd = openSync(p, 'r')
      try { readSync(fd, buf, 0, ERR_KEEP, size - ERR_KEEP) } finally { closeSync(fd) }
      writeFileSync(p, buf)
    }
  } catch { /* ignore */ }
}

// ---- card ------------------------------------------------------------------------------------------------------------
const stripFrontmatter = (t) => t.replace(/^﻿?---\r?\n[\s\S]*?\r?\n---\r?\n?/, '')
// 0.6.78 (J 3 Dec, token use): the card's own text says its sections are read from files when needed; only the core is put in
// context and the sections ("# Orchestrator: <name> ...") are written to CARD_DIR as <name>.md. Anything unexpected -> the full card.
const CARD_DIR = join(STATE_BASE, 'cards')
const SECTION_MARK_TAIL = /(?:^|\r?\n)[ \t]*(<!-- section: [a-z][a-z0-9-]*\.md -->)[ \t]*\s*$/
export const splitCard = (t) => {
  if (!t.includes('{SKILL_DIR}')) return undefined
  const parts = t.split(/^(?=# Orchestrator: )/m)
  if (parts.length < 2) return undefined
  // 0.6.79: a "<!-- section: <name>.md -->" line just above a section heading starts that section; it never stays at the end of the chunk before it
  for (let i = 0; i < parts.length - 1; i++) {
    const mk = SECTION_MARK_TAIL.exec(parts[i])
    if (mk !== null) { parts[i] = parts[i].slice(0, mk.index); parts[i + 1] = `${mk[1]}\n${parts[i + 1]}` }
  }
  const sections = {}
  for (const part of parts.slice(1)) {
    const m = /^(?:<!-- section: ([a-z][a-z0-9-]*)\.md -->\r?\n)?# Orchestrator: ([a-z][a-z0-9-]*)/.exec(part)
    if (m === null || sections[m[2]] !== undefined || (m[1] !== undefined && m[1] !== m[2])) return undefined
    sections[m[2]] = `${part.trim()}\n`
  }
  const core = parts[0].trim()
  const need = [...core.matchAll(/`([a-z][a-z0-9-]*)\.md`/g)].map(m => m[1])
  if (core === '' || need.length === 0 || !need.every(n => sections[n] !== undefined)) return undefined
  return { core, sections }
}
const coreCard = (t) => {
  try {
    const sp = splitCard(t)
    if (sp === undefined || !mkBounded(CARD_DIR)) return t
    for (const [name, text] of Object.entries(sp.sections)) {
      const f = join(CARD_DIR, `${name}.md`)
      let same = false
      try { same = readFileSync(f, 'utf8') === text } catch { /* absent */ }
      if (!same) { const tmp = `${f}.tmp-${randomBytes(4).toString('hex')}`; writeFileSync(tmp, text); renameSync(tmp, f) }
    }
    return sp.core.replaceAll('{SKILL_DIR}', CARD_DIR)
  } catch (e) { logError(e); return t }
}
export const cardText = () => {
  let best
  try {
    for (const d of readdirSync(SKILLS_DIR)) {
      const p = join(SKILLS_DIR, d, 'orchestrator', 'SKILL.md')
      try { const m = statSync(p).mtimeMs; if (best === undefined || m > best.m) best = { p, m } } catch { /* absent */ }
    }
  } catch { /* no skills dir */ }
  if (best !== undefined) {
    try { const t = stripFrontmatter(readFileSync(best.p, 'utf8')).trim(); if (t !== '') return `${HEADER}\n${coreCard(t)}\n` } catch { /* fall through */ }
  }
  const fb = stripFrontmatter(readFileSync(C.cardFallbackPath, 'utf8')).trim()
  return `${HEADER}\n${coreCard(fb)}\n`
}

// ---- events ------------------------------------------------------------------------------------------------------------
function onPrompt(inp, sid) {
  // a live session is never pruned: refresh the card marker (and the snapshot) on every prompt, so only sessions idle for 14 days age out
  const nowD = new Date()
  for (const f of [`${safeId(sid)}.card`, `${safeId(sid)}.json`]) { try { utimesSync(join(STATE_BASE, f), nowD, nowD) } catch { /* absent */ } }
  const st = loadState(sid)
  try { unlinkSync(stopMarkPath(sid)) } catch { /* absent */ }
  const prompt = String(inp.prompt ?? '')
  let pendingAsk = false
  try { unlinkSync(pendingAskPath(sid)); pendingAsk = true } catch { /* none pending */ } // cleared here, so it is delivered once
  const j = C.jText(prompt)
  const ev = {
    k: 'prompt', t: new Date().toISOString(), pid: String(inp.prompt_id ?? `p${Date.now()}`), j, text: prompt.slice(0, 500),
    ask: dgAsk(prompt).slice(0, DG_ASK_CAP), j150: oneLine(dgAsk(prompt), DG_PREV_CAP),
    corpus: prompt.slice(0, 50_000), fin: C.finished(prompt), carryTaken: st.carry.length,
  }
  let card
  try { card = cardText() } catch (e) { logError(e) }
  // the card slot is claimed before anything is printed; if it cannot be claimed or written, nothing is printed
  if (card !== undefined && cardDue(sid, card)) out(card)
  if (pendingAsk) out(`[dispatch-guard] ${POSTSEND_ASK}\n`) // plain stdout, the route the card uses (UserPromptSubmit stdout reaches the model as context)
  const saved = appendEvent(sid, ev)
  // the turn that just ended goes to the history file; an "early" turn (a PostToolUse that raced this prompt) is this prompt's own
  const prev = st.turn
  if (saved && prev && !(prev.early === true && (prev.pid === ev.pid || prev.pid === 'unknown'))) appendHist(sid, prev)
  if (saved) appendHist(sid, undefined, dgAsk(prompt)) // 0.6.83: J's message itself, for any later turn's judge
  if (saved && st.carry.length > 0) out(`${CARRY_PREFIX}${st.carry.join(' ')}\n`)
  prune()
  if (saved) writeDigest(sid)
  pruneDigests()
}

// 0.6.79: after compaction the card is gone from context. Fallback first: PreCompact frees the card marker (prints nothing: its stdout
// would become compaction instructions; never blocks), so the next prompt injects the card again. Preferred: SessionStart with source
// "compact" claims the freed marker and prints the card itself; the next prompt then finds the marker taken and stays silent (one card).
function onPreCompact(sid) {
  try { unlinkSync(join(STATE_BASE, `${safeId(sid)}.card`)) } catch { /* absent */ }
}
function onSessionStart(inp, sid) {
  if (inp.source !== 'compact') return
  let card
  try { card = cardText() } catch (e) { logError(e) }
  if (card !== undefined && cardDue(sid, card)) out(card)
}

// The judge's own reads: Read/Grep/Glob aimed inside the digest dir are not the assistant's evidence (resolved path; symlinks followed where they exist).
const realOr = (p) => { try { return realpathSync(p) } catch { return p } }
const inDigestDir = (p) => { const d = resolve(DIGEST_DIR); return p === d || p.startsWith(d + sep) }
const isDigestRead = (tool, input, cwd) => {
  if (!/^(Read|Grep|Glob)$/.test(tool)) return false
  const cands = [input.file_path, input.path, tool === 'Glob' && typeof input.pattern === 'string' && input.pattern.startsWith('/') ? input.pattern : undefined].filter(x => typeof x === 'string' && x !== '')
  const root = typeof cwd === 'string' && cwd !== '' ? cwd : process.cwd()
  for (const c of cands) {
    const r = resolve(root, c)
    if (inDigestDir(r) || inDigestDir(realOr(r))) return true
    const d = realOr(resolve(DIGEST_DIR)) // the dir itself may sit behind a symlink
    if (r === d || r.startsWith(d + sep) || realOr(r).startsWith(d + sep)) return true
  }
  return false
}

// 0.6.83: PreToolUse records the attempt (see attemptLines). Prints nothing, never blocks.
function onPre(inp, sid) {
  const tool = String(inp.tool_name ?? '')
  const input = inp.tool_input && typeof inp.tool_input === 'object' ? inp.tool_input : {}
  if (tool === '' || isDigestRead(tool, input, inp.cwd)) return
  const pid = inp.prompt_id === undefined || inp.prompt_id === null ? undefined : String(inp.prompt_id)
  appendEvent(sid, { k: 'pre', t: new Date().toISOString(), pid, tool, in: short(input, 300) })
}
// failed: PostToolUseFailure (input.error is the error text). Recorded like a PostToolUse call, marked failed; counts as evidence like any recorded call.
function onPost(inp, sid, failed = false) {
  const tool = String(inp.tool_name ?? '')
  const input = inp.tool_input && typeof inp.tool_input === 'object' ? inp.tool_input : {}
  // A read inside the digest dir is the judge at work: leave a marker (so a silent judge run is traceable), but no evidence and no digest rewrite.
  if (isDigestRead(tool, input, inp.cwd)) { appendEvent(sid, { k: 'judge-read', t: new Date().toISOString(), pid: inp.prompt_id === undefined || inp.prompt_id === null ? undefined : String(inp.prompt_id), tool, failed }); return }
  const resp = failed ? (typeof inp.error === 'string' ? inp.error : short(inp.error ?? '', 400_000)) : inp.tool_response
  const isError = failed || !!(resp && typeof resp === 'object' && (resp.is_error === true || resp.isError === true || (resp.error !== undefined && resp.error !== null && resp.error !== '')))
  const rtext = respText(resp)
  const sub = [inp.agent_id, inp.agent_type].some(x => typeof x === 'string' && x !== '') ? `subagent${typeof inp.agent_type === 'string' && inp.agent_type !== '' ? ` ${oneLine(inp.agent_type, 40)}` : ''}` : undefined
  const ev = { k: 'post', t: new Date().toISOString(), pid: inp.prompt_id === undefined || inp.prompt_id === null ? undefined : String(inp.prompt_id), err: failed ? false : isError, call: { tool, input: short(input, 300), ok: isError ? 'error' : 'ok' } }
  if (failed) ev.call.failed = true
  if (sub !== undefined) { ev.call.agent_id = oneLine(inp.agent_id, 80); ev.call.agent_type = oneLine(inp.agent_type, 80) }
  // Head and tail of each field: the end of a long command or result (a push, a read-back) is evidence too.
const headTail = (v) => { const t = oneLine(short(v, 400_000), 400_000); return t.length <= 2 * DG_CALL_FIELD ? t : `${t.slice(0, DG_CALL_FIELD)} … ${t.slice(-DG_CALL_FIELD)}` }
  ev.dg = { tool, input: headTail(input), ok: isError ? 'error' : 'ok', res: headTail(rtext) }
  if (sub !== undefined) ev.dg.sub = sub
  // 0.6.80: a read's result is kept wider for the history file (head and tail 1,000 chars), since a later reply often re-states the middle of it
  if (DG_HIST_READ.test(tool) && !isError) { const t = oneLine(short(rtext, 400_000), 400_000); if (t.length > 2 * DG_CALL_FIELD) ev.dg.wide = t.length <= 2 * DG_HIST_READ_FIELD ? t : `${t.slice(0, DG_HIST_READ_FIELD)} … ${t.slice(-DG_HIST_READ_FIELD)}` }
  if (/(SendUserMessage|SendUserFile)$/.test(tool)) ev.dg.sent = oneLine(short(input, 1500), 1500)
  if (tool === 'Agent' || tool === 'Task') ev.dg.agent = `${oneLine(input.description, 120)} | model: ${oneLine(input.model ?? 'default', 40)} | background: ${input.run_in_background === true ? 'yes' : 'no'}`
  if (!isError || failed) {
    const e = { tool, ...input }
    ev.f = {
      looked: C.looksUp(tool), wrote: C.writes(tool), changed: C.realChange(e), acted: WRITE_ACTED.has(tool),
      landed: WRITE_ACTED.has(tool) || LANDING.test(tool), saved: C.savesClaudeWide(e), askTool: tool === 'AskUserQuestion',
    }
    ev.acts = C.actsOf(e, rtext).slice(0, 3).map(a => ({ ...a, hay: squeeze(a.hay) }))
    if (/^(WebSearch|WebFetch)$|__(get_page_text|read_page)$/.test(tool)) ev.web = rtext.slice(0, 20_000)
    if (DG_LOOKUP.test(tool) && !failed) appendLookup(sid, tool, input, rtext, sub)
    ev.launchId = C.launched(tool, { result: resp, text: rtext, isError })
    ev.corpus = ` ${short(input, 20_000)} ${rtext.slice(0, 40_000)}`
  }
  if (appendEvent(sid, ev)) writeDigest(sid)
  // 0.6.75 (J 3 Dec): text sent mid-turn was written again in the final reply. Say so at the moment it is sent; never blocks.
  if (!failed && !isError && sub === undefined && /(^|__)SendUserMessage$/.test(tool)) out(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: DG_SENT_NOTE } }))
}
// 0.6.75 dark measure: share of the final reply's distinct words (4+ letters) already in this turn's sent messages.
export const repeatShare = (text, sent) => {
  const w = (x) => new Set(String(x).toLowerCase().match(/[a-z0-9][a-z0-9'.-]{3,}/g) ?? [])
  const a = w(text); if (a.size < DG_REPEAT_MIN_WORDS) return 0
  const b = w(sent); let n = 0
  for (const x of a) if (b.has(x)) n += 1
  return n / a.size
}
const WRITE_ACTED = new Set(['Edit', 'Write', 'NotebookEdit', 'Artifact'])
const LANDING = /(^|__)propose_skills$|memory_(write|append|str_replace)$/

// The end of the reply, from a line start where one is in range.
const clip = (text) => {
  if (text.length <= STOP_TEXT_CAP) return text
  const tail = text.slice(-STOP_TEXT_CAP)
  if (text[text.length - STOP_TEXT_CAP - 1] === '\n') return tail
  const nl = tail.indexOf('\n')
  return nl === -1 ? tail : tail.slice(nl + 1)
}

// Runs the checks in a worker; null when they exceed the budget or fail.
const runChecks = (text, ctx) => new Promise((resolveP) => {
  let done = false
  let w
  let timer
  const fin = (v) => { if (done) return; done = true; clearTimeout(timer); try { w?.terminate().catch(() => {}) } catch { /* ignore */ } resolveP(v) }
  try {
    w = new Worker(new URL('./checks-worker.mjs', import.meta.url), { workerData: { text, ctx } })
    timer = setTimeout(() => { logError(new Error(`stop checks over ${CHECK_BUDGET_MS} ms budget: skipped`)); fin(null) }, CHECK_BUDGET_MS)
    w.once('message', fin)
    w.once('error', (e) => { logError(e); fin(null) })
    w.once('exit', () => fin(null))
  } catch (e) { logError(e); fin(null) }
})

// 0.6.81 post-send follow-up (J 30 Nov: "reply goes out without Efficiency/Leap footers; post-send guard asks once for an efficiency/leap follow-up
// (sent only if there is one)"): ported from the mod's postSendAsk (register.ts, medium mode). A substantive reply (deep-leap: >=80 words or >=5 list
// lines, more than one line) gets one ask; 0.6.83: only after a turn with a non-read-only tool call, and it no longer blocks the Stop: it waits in a marker and rides J's next prompt.
const FOLLOW_MIN_WORDS = 80
const FOLLOW_MIN_BULLETS = 5
export const substantive = (text) => {
  let fenced = false
  const lines = String(text ?? '').split('\n').filter(raw => { if (/^\s*(```|~~~)/.test(raw)) { fenced = !fenced; return false } return !fenced }).filter(l => l.trim() !== '')
  if (lines.length < 2) return false
  const bullets = lines.filter(l => /^\s*([-*+\u2022]|\d+[.)])\s+\S/.test(l)).length
  const words = lines.filter(l => !l.trim().startsWith('>')).join(' ').split(/\s+/).filter(Boolean).length
  return bullets >= FOLLOW_MIN_BULLETS || words >= FOLLOW_MIN_WORDS
}
// 0.6.83 (J 3 Dec "Yes"): no post-send ask on a turn with no tool work: at least one recorded call must be other than read-only.
const READ_ONLY_TOOL = /^(Read|Glob|Grep|ToolSearch|TaskGet|TaskList|Skill)$|(memory_read|memory_list)$|(^|__)(conversation_search|recent_chats|read_conversation)$/
export const hadToolWork = (turn) => (Array.isArray(turn?.dg) ? turn.dg : []).some(d => !READ_ONLY_TOOL.test(String(d.tool)))
const EFF_LINE = /^[\s>*_-]*(?:\*\*|__)?Efficiency\b[^:\n]{0,20}:/im
const LEAP_LINE = /^[\s>*_-]*(?:\*\*|__)?Leap\s*:/im
export const FOOTERS_ASK = `Efficiency: one fact about what this reply or its work lacked, incl. whether it could have reached J sooner; cheap and reversible → fix it now, ending "done in <where>". Leap: one non-obvious idea beyond the next step (reframes the problem, links projects or removes a recurring cost), citing the event that shows the need; check /topics/leap-criteria.md first: a reversible leap matching an accepted pattern → do it and report it; else end it "(proposal, needs J)"; log J's accept or reject and reason there. Raise a suggestion even though J has not asked for one: giving a line is the default. Put it as an **Efficiency:** or **Leap:** line at the end of your reply to this message; add nothing, and do not mention it, only when you have looked and there is none.`
// The ask, or undefined when the turn's text is not substantive or already carries both lines.
export const POSTSEND_ASK = `Post-send: J already has your previous reply. Never repeat it. ${FOOTERS_ASK}`
export const followUpAsk = (text) => {
  if (!substantive(text) || (EFF_LINE.test(text) && LEAP_LINE.test(text))) return undefined
  return POSTSEND_ASK
}

async function onStop(inp, sid) {
  if (inp.stop_hook_active === true) return
  const raw = String(inp.last_assistant_message ?? '')
  if (raw.trim() === '') return
  const text = clip(raw)
  const st = loadState(sid)
  const t = st.turn ?? newTurn(String(inp.prompt_id ?? 'unknown'), '')
  const key = turnKey(inp, st)
  if (existsSync(join(STATE_BASE, blkName(sid, key)))) return // at most one interruption per turn
  // Stop's background_tasks lists what is running now; the settings hooks never see the task notifications or subagent ends that close a launch in the mod,
  // so when the field is an array it is the whole truth about open jobs and older launch ids (never reported finished here) are not consulted. Absent field: fall back to the launch ids.
  const hasBg = Array.isArray(inp.background_tasks)
  const bg = hasBg ? inp.background_tasks.length : 0
  const openNow = hasBg ? bg > 0 : st.openLaunches.length > 0
  const facts = {
    asked: t.asked, corpus: `${st.corpusPrev} ${t.corpus}`, looked: t.looked, anyTool: t.anyTool, jTurn: true,
    acted: t.acted || t.landed || t.wrote, landed: t.landed, saved: t.saved, askTool: t.askTool, wrote: t.wrote,
    launch: t.launch, changed: t.changed, acts: t.acts, open: openNow,
  }
  try { // 0.6.75 dark: logged only, never sent back
    const sentTxt = (Array.isArray(t.dg) ? t.dg : []).filter(d => d.sent !== undefined && /SendUserMessage$/.test(d.tool)).map(d => d.sent).join(' ')
    const share = sentTxt === '' ? 0 : repeatShare(text, sentTxt)
    if (share >= DG_REPEAT_SHARE) appendEvent(sid, { k: 'repeat-dark', t: new Date().toISOString(), pid: t.pid, share: Math.round(share * 100) / 100 })
  } catch (e) { logError(e) }
  const r = await runChecks(text, { facts, said: st.said, own: st.own.join('\n'), web: st.web, openLaunch: openNow })
  let follow
  try { // the whole turn's J-facing text: mid-turn sends plus the final reply
    const sentAll = (Array.isArray(t.dg) ? t.dg : []).filter(d => d.sent !== undefined && /SendUserMessage$/.test(d.tool)).map(d => String(d.sent))
    follow = followUpAsk([...sentAll, text].join('\n\n')) // 0.6.85 (J 3 Dec "ok"): no tool-work condition; plain answers get the ask too
  } catch (e) { logError(e) }
  const live = r === null ? [] : r.live
  if (r !== null) appendEvent(sid, { k: 'stop', t: new Date().toISOString(), pid: t.pid, key, dark: r.dark, own: text.slice(0, 20_000), carry: r.carry.map(x => x.line), follow: follow !== undefined })
  // 0.6.83: the post-send ask never blocks. It is saved for the next UserPromptSubmit (once); only rule flags block, and the
  // one-interruption marker (SECTION C) is written only when this hook actually blocks.
  const savePending = () => { try { if (follow !== undefined && ensureDir()) writeFileSync(pendingAskPath(sid), new Date().toISOString()) } catch (e) { logError(e) } }
  if (live.length === 0) { savePending(); return }
  if (!claim(blkName(sid, key))) return // already interrupted this turn (or the marker cannot be written): stay silent
  markStop(sid, key)
  savePending()
  const lines = live.slice(0, 3).map(x => x.line)
  if (live.length > 3) lines.push(`+${live.length - 3} more`)
  out(JSON.stringify({ decision: 'block', reason: `[dispatch-guard] ${lines.join(' | ')} | ${DG_SENDBACK_TAIL}` }))
}

export async function main(event, raw) {
  if (modActive()) return
  let inp
  try { inp = JSON.parse(raw) } catch (e) { logError(e); return }
  if (inp === null || typeof inp !== 'object') return
  if (typeof inp.session_id !== 'string' || inp.session_id.trim() === '') return // no usable session id: silent, writes nothing
  const sid = inp.session_id
  switch (event) {
    case 'UserPromptSubmit': return onPrompt(inp, sid)
    case 'PreToolUse': return onPre(inp, sid)
    case 'PostToolUse': return onPost(inp, sid)
    case 'PostToolUseFailure': return onPost(inp, sid, true)
    case 'Stop': return onStop(inp, sid)
    case 'SessionStart': return onSessionStart(inp, sid)
    case 'PreCompact': return onPreCompact(sid)
    default: return
  }
}

// CLI entry
if (isMain) {
  try {
    let raw = ''
    try { raw = readFileSync(0, 'utf8') } catch { /* no stdin */ }
    await main(process.argv[2] ?? '', raw)
  } catch (e) { logError(e) }
  process.exit(0)
}
