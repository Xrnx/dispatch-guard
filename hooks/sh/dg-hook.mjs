#!/usr/bin/env node
// dispatch-guard settings-hook: runs the core checks as plain command hooks in chats where the plugin's hooks module (hooks/register.ts) does not load.
// Usage: node "${CLAUDE_PLUGIN_ROOT}/hooks/sh/dg-hook.mjs" <UserPromptSubmit|PreToolUse|PostToolUse|Stop>   (hook JSON on stdin)
// Never throws to the user: any error -> exit 0, silent, error appended to <state dir>/errors.log.
import { readFileSync, writeFileSync, appendFileSync, mkdirSync, readdirSync, statSync, writeSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as C from './checks.mjs'

const env = process.env
// Overridable for tests.
export const MOD_DIR = env.DG_SH_MOD_DIR ?? '/root/.claude/plugins/store'
export const MOD_RE = /^dispatch-guard.*\.json$/
export const MOD_WINDOW_HOURS = Number(env.DG_SH_MOD_WINDOW_HOURS ?? 12)
export const SKILLS_DIR = env.DG_SH_SKILLS_DIR ?? '/root/.claude/skills/synced'
const STATE_BASE = env.DG_SH_STATE_DIR ?? (env.CLAUDE_PLUGIN_DATA && env.CLAUDE_PLUGIN_DATA !== '' ? env.CLAUDE_PLUGIN_DATA : '/tmp/dispatch-guard-sh')
const MAX_CALLS = 200
const MAX_ACTS = 60
const CORPUS_CAP = 200_000
const HEADER = '[dispatch-guard settings-hook] orchestrator card (live)'

const out = (s) => { try { writeSync(1, s) } catch { /* ignore */ } }
const logError = (e) => {
  try {
    mkdirSync(STATE_BASE, { recursive: true })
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

const safeId = (s) => String(s ?? 'nosession').replace(/[^\w.-]/g, '_').slice(0, 80) || 'nosession'
const statePath = (sid) => join(STATE_BASE, `${safeId(sid)}.json`)
const freshState = () => ({ v: 1, cardSpent: false, prompts: [], calls: [], said: '', own: [], web: '', corpusPrev: '', openLaunches: [], dark: [], turn: null, blockedPid: '' })
const loadState = (sid) => {
  try { return { ...freshState(), ...JSON.parse(readFileSync(statePath(sid), 'utf8')) } } catch { return freshState() }
}
const saveState = (sid, st) => {
  mkdirSync(STATE_BASE, { recursive: true })
  writeFileSync(statePath(sid), JSON.stringify(st))
}
const newTurn = (pid, asked) => ({ pid, asked, corpus: '', anyTool: false, looked: false, wrote: false, acted: false, landed: false, saved: false, askTool: false, changed: false, launch: false, acts: [] })

const short = (v, n = 300) => { let s; try { s = typeof v === 'string' ? v : JSON.stringify(v ?? '') } catch { s = String(v) } return s.length > n ? s.slice(0, n) : s }
const respText = (r) => typeof r === 'string' ? r : short(r, 400_000)

// ---- card ------------------------------------------------------------------------------------------------------------
const stripFrontmatter = (t) => t.replace(/^﻿?---\r?\n[\s\S]*?\r?\n---\r?\n?/, '')
export const cardText = () => {
  let best
  try {
    for (const d of readdirSync(SKILLS_DIR)) {
      const p = join(SKILLS_DIR, d, 'orchestrator', 'SKILL.md')
      try { const m = statSync(p).mtimeMs; if (best === undefined || m > best.m) best = { p, m } } catch { /* absent */ }
    }
  } catch { /* no skills dir */ }
  if (best !== undefined) {
    try { const t = stripFrontmatter(readFileSync(best.p, 'utf8')).trim(); if (t !== '') return `${HEADER}\n${t}\n` } catch { /* fall through */ }
  }
  const fb = stripFrontmatter(readFileSync(C.cardFallbackPath, 'utf8')).trim()
  return `${HEADER}\n${fb}\n`
}

// ---- events ------------------------------------------------------------------------------------------------------------
function onPrompt(inp, st, sid) {
  const prompt = String(inp.prompt ?? '')
  const pid = String(inp.prompt_id ?? `p${Date.now()}`)
  const prev = st.turn
  if (prev) st.corpusPrev = `${st.corpusPrev} ${prev.corpus}`.slice(-100_000)
  const j = C.jText(prompt)
  if (j !== '') st.said = `${st.said}\n${j}`.slice(-50_000)
  st.prompts.push({ id: pid, t: new Date().toISOString(), text: prompt.slice(0, 500) })
  if (st.prompts.length > 50) st.prompts.splice(0, st.prompts.length - 50)
  const fin = C.finished(prompt)
  if (fin.length > 0) st.openLaunches = st.openLaunches.filter(x => !fin.includes(x))
  st.turn = newTurn(pid, j)
  st.turn.corpus = prompt.slice(0, 50_000)
  let printed = false
  if (!st.cardSpent) {
    out(cardText())
    printed = true
  }
  if (printed) st.cardSpent = true // spent only after printing
  saveState(sid, st)
}

function ensureTurn(st, inp) {
  if (!st.turn) st.turn = newTurn(String(inp.prompt_id ?? 'unknown'), '')
  return st.turn
}

function onPost(inp, st, sid) {
  const t = ensureTurn(st, inp)
  const tool = String(inp.tool_name ?? '')
  const input = inp.tool_input && typeof inp.tool_input === 'object' ? inp.tool_input : {}
  const resp = inp.tool_response
  const isError = !!(resp && typeof resp === 'object' && (resp.is_error === true || resp.isError === true || (resp.error !== undefined && resp.error !== null && resp.error !== '')))
  const rtext = respText(resp)
  st.calls.push({ tool, input: short(input, 300), ok: isError ? 'error' : 'ok', t: new Date().toISOString(), pid: t.pid })
  if (st.calls.length > MAX_CALLS) st.calls.splice(0, st.calls.length - MAX_CALLS)
  if (!isError) {
    const e = { tool, ...input }
    t.anyTool = true
    if (C.looksUp(tool)) t.looked = true
    if (C.writes(tool)) t.wrote = true
    if (C.realChange(e)) t.changed = true
    if (WRITE_ACTED.has(tool)) t.acted = true
    if (WRITE_ACTED.has(tool) || LANDING.test(tool)) t.landed = true
    if (C.savesClaudeWide(e)) t.saved = true
    if (tool === 'AskUserQuestion') t.askTool = true
    if (t.acts.length < MAX_ACTS) t.acts.push(...C.actsOf(e, rtext).slice(0, 3).map(a => ({ ...a, hay: a.hay.slice(0, 3000) })))
    if (/^(WebSearch|WebFetch)$|__(get_page_text|read_page)$/.test(tool) && st.web.length < 100_000) st.web += ` ${rtext.slice(0, 20_000)}`
    const id = C.launched(tool, { result: resp, text: rtext, isError })
    if (id !== undefined) { t.launch = true; if (!st.openLaunches.includes(id)) st.openLaunches.push(id); st.openLaunches = st.openLaunches.slice(-50) }
    if (t.corpus.length < CORPUS_CAP) t.corpus += ` ${short(input, 20_000)} ${rtext.slice(0, 40_000)}`
  }
  saveState(sid, st)
}
const WRITE_ACTED = new Set(['Edit', 'Write', 'NotebookEdit', 'Artifact'])
const LANDING = /(^|__)propose_skills$|memory_(write|append|str_replace)$/

function onPre(inp, st, sid) {
  const tool = String(inp.tool_name ?? '')
  const input = inp.tool_input && typeof inp.tool_input === 'object' ? inp.tool_input : {}
  if (!C.saveGateHit(tool, input)) return
  // dark: log only, never deny
  st.dark.push({ t: new Date().toISOString(), pid: st.turn?.pid ?? '', id: 'save-gate', line: `${tool} ${short(input.path ?? '', 120)}`, dark: true })
  if (st.dark.length > 200) st.dark.splice(0, st.dark.length - 200)
  saveState(sid, st)
}

function onStop(inp, st, sid) {
  if (inp.stop_hook_active === true) return
  const text = String(inp.last_assistant_message ?? '')
  if (text.trim() === '') return
  const t = ensureTurn(st, inp)
  if (st.blockedPid === t.pid && t.pid !== 'unknown') return // at most one interruption per turn
  const bg = Array.isArray(inp.background_tasks) ? inp.background_tasks.length : 0
  const facts = {
    asked: t.asked, corpus: `${st.corpusPrev} ${t.corpus}`, looked: t.looked, anyTool: t.anyTool, jTurn: true,
    acted: t.acted || t.landed || t.wrote, landed: t.landed, saved: t.saved, askTool: t.askTool, wrote: t.wrote,
    launch: t.launch, changed: t.changed, acts: t.acts, open: bg > 0 || st.openLaunches.length > 0,
  }
  const r = C.runStopChecks(text, { facts, said: st.said, own: st.own.join('\n'), web: st.web, openLaunch: bg > 0 || st.openLaunches.length > 0 })
  for (const d of r.dark) st.dark.push({ t: new Date().toISOString(), pid: t.pid, id: d.id, line: d.line, dark: true })
  if (st.dark.length > 200) st.dark.splice(0, st.dark.length - 200)
  st.own.push(text.slice(0, 20_000)); if (st.own.length > 10) st.own.shift()
  if (r.live.length > 0) {
    const lines = r.live.slice(0, 3).map(x => x.line)
    if (r.live.length > 3) lines.push(`+${r.live.length - 3} more`)
    st.blockedPid = t.pid
    saveState(sid, st)
    out(JSON.stringify({ decision: 'block', reason: `[dispatch-guard] ${lines.join(' | ')}` }))
    return
  }
  saveState(sid, st)
}

export function main(event, raw) {
  if (modActive()) return
  let inp
  try { inp = JSON.parse(raw) } catch (e) { logError(e); return }
  if (inp === null || typeof inp !== 'object') return
  const sid = String(inp.session_id ?? 'nosession')
  const st = loadState(sid)
  switch (event) {
    case 'UserPromptSubmit': return onPrompt(inp, st, sid)
    case 'PostToolUse': return onPost(inp, st, sid)
    case 'PreToolUse': return onPre(inp, st, sid)
    case 'Stop': return onStop(inp, st, sid)
    default: return
  }
}

// CLI entry
const isMain = !!process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  try {
    let raw = ''
    try { raw = readFileSync(0, 'utf8') } catch { /* no stdin */ }
    main(process.argv[2] ?? '', raw)
  } catch (e) { logError(e) }
  process.exitCode = 0
}
