// Settings-hook port of dispatch-guard's deterministic post-send checks (medium mode) as pure functions.
// Source of every function: hooks/register.ts (0.6.65); patterns, numbers and messages: hooks/rulepack.ts BUNDLED, dumped to patterns.json by tools/gen-sh-patterns.mjs.
// No AI-judge call is ported. Zero dependencies.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const HERE = dirname(fileURLToPath(import.meta.url))
const PACK = JSON.parse(readFileSync(join(HERE, 'patterns.json'), 'utf8'))
const PATS = {}
for (const [id, c] of Object.entries(PACK)) {
  PATS[id] = {}
  for (const [k, v] of Object.entries(c.patterns ?? {})) PATS[id][k] = new RegExp(v.source, v.flags)
}
const rx = (id, k) => PATS[id][k]
const rxg = (id, k) => { const r = rx(id, k); return new RegExp(r.source, `${r.flags}g`) }
const num = (id, k) => PACK[id].numbers[k]
const fill = (t, vars = {}) => t.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m))
const msg = (id, k = 'line', vars) => fill(PACK[id].messages[k], vars)

// ---- status of each check, as the mod has it by default (medium mode) -------------------------------------------------
// OFF: switched off in code (the mod's OFF set; also its turn-end-only paths that medium skips).
export const OFF = new Set(['style', 'verify-proof', 'leap-line', 'arith-proof', 'lookup-first', 'board-dispatch', 'done-claim', 'source-addendum'])
// DARK: the mod's DARK set (log-only).
export const DARK = new Set(['stop-figures', 'stop-sources', 'stop-writes', 'promise-proof', 'source-gate'])
// DEEP_DARK: dark in the mod once its AI judge has answered. This port has no judge call, so they are dark here.
export const DEEP_DARK = new Set(['open-question', 'unbacked-absolute', 'stop-dates'])
// Footer ids: the mod leaves these to its footer ask (never a live medium problem, never logged). Logged dark here.
export const RECHECK_FOOTER = new Set(['efficiency-line', 'leap-line', 'efficiency-none', 'efficiency-none-early', 'prevention-line', 'efficiency-fix', 'closure-line'])
// claim-ahead and closure-line: pack enforce (bundled 2 = live).
export const logOnly = (id) => DARK.has(id) || (id === 'claim-ahead' && num('claim-ahead', 'enforce') < 2)
export const classify = (id) => (OFF.has(id) ? 'off' : DARK.has(id) || DEEP_DARK.has(id) || RECHECK_FOOTER.has(id) || logOnly(id) ? 'dark' : 'live')

// ---- text helpers -------------------------------------------------------------------------------------------------------
const NEEDS_J = /\(needs you\)/i
const proseLines = (answer) => {
  let fenced = false
  return answer.split('\n').filter(raw => {
    if (/^\s*(```|~~~)/.test(raw)) { fenced = !fenced; return false }
    return !fenced
  })
}
const DRAFT_REQ = /\b(?:draft\w*|e-?mails?|repl(?:y|ies)|respond\w*|wording)\b/i
const GREET = /^\s*(?:dear|hi|hello)\b/i
const DRAFT_HDR = /^(?:[*_#]+\s*)?(?:draft|subject)\s*[*_]*\s*:/i
const SIGNOFF = /^\s*(?:(?:kind |best |warm )?regards|best|thanks|thank you|many thanks|cheers|yours (?:sincerely|faithfully))\b[^\n]{0,20}$/i
export const stripDrafts = (text, prompt = '') => {
  const lines = text.replace(/```[\s\S]*?```/g, ' ').split('\n')
  const asked = DRAFT_REQ.test(prompt)
  const out = []
  let i = 0
  while (i < lines.length) {
    const ln = lines[i]
    if (ln.trimStart().startsWith('>')) { i++; continue }
    if (DRAFT_HDR.test(ln)) {
      const nxt = lines.slice(i + 1).find(l => l.trim() !== '') ?? ''
      const rest = ln.replace(DRAFT_HDR, '').replace(/^[ *_]+|[ *_]+$/g, '')
      if (asked || GREET.test(nxt) || GREET.test(rest)) {
        let j = i + 1
        let signed = false
        while (j < lines.length) {
          const l = lines[j]
          if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(l)) { j++; break }
          if (SIGNOFF.test(l)) signed = true
          else if (signed && l.trim() === '') break
          j++
        }
        i = j
        continue
      }
    }
    out.push(ln)
    i++
  }
  return out.join('\n')
}
const stripCode = (t) => t.replace(/`[^`\n]*`/g, ' ')
const QUOTE_SPANS = /"[^"\n]*"|“[^”\n]*”|‘[^’\n]*’/g

const NOT_J_BLOCK = /<(agent-message|task-notification|system-reminder|cross-session-message|scheduled-task|trigger-notification|notification)\b[^>]*>[\s\S]*?(<\/\1>|$)/gi
const NOT_J_FRAME = /^[ \t]*(\[Subagent hand-?back\]|\[Scheduled[^\]\n]*\]|\[Trigger[^\]\n]*\]|\[Notification[^\]\n]*\]|Another Claude session sent a message:?|Scheduled (?:task|trigger)[^\n]*(?:fired|notification)[^\n]*:)[\s\S]*$/im
export const jText = (prompt) => prompt.replace(NOT_J_BLOCK, ' ').replace(NOT_J_FRAME, '').trim()

export const yesNoQuestion = (prompt) =>
  prompt.split(/(?<=[.?!])\s+|\n+/).map(x => x.trim()).some(x => rx('answer-first', 'question').test(x) && !rx('answer-first', 'request').test(x))
// A short reply is not checked (the mod's medium path skips its post-send check for it).
export const skipJudge = (text, ask = '') => !yesNoQuestion(jText(ask)) && text.trim().split(/\s+/).length < num('deep-judge', 'minWords') && !rx('deep-judge', 'claim').test(text)

// ---- the checks (register.ts) ------------------------------------------------------------------------------------------
export const absoluteClaims = (answer, prompt = '') => {
  const out = []
  for (const raw of proseLines(stripDrafts(answer, prompt))) {
    if (raw.trim().startsWith('>') || rx('unbacked-absolute', 'link').test(raw)) continue
    const l = raw.replace(/`[^`\n]*`/g, ' ').replace(QUOTE_SPANS, ' ')
    const m = rx('unbacked-absolute', 'claim').exec(l)
    if (m) out.push(m[0].trim())
  }
  return out
}
export const openQuestions = (answer, prompt = '') => {
  const out = []
  for (const raw of proseLines(stripDrafts(answer, prompt))) {
    if (raw.trim().startsWith('>') || rx('unbacked-absolute', 'link').test(raw)) continue
    const l = raw.replace(/`[^`\n]*`/g, ' ').replace(QUOTE_SPANS, ' ')
    const m = rx('open-question', 'claim').exec(l)
    if (m) out.push(m[0].trim())
  }
  return out
}
const WD_RE = String.raw`\b(mon|tues?|wed(?:nes)?|thu(?:rs?)?|fri|sat(?:ur)?|sun)(?:day)?\.?,?\s+(?:the\s+)?`
const DATE_FORMS = [
  { re: new RegExp(`${WD_RE}(\\d{1,2})(?:st|nd|rd|th)?\\s+([a-z]{3,9})\\.?,?\\s+(\\d{4})\\b`, 'gi'), pick: m => [m[4], m[3], m[2]] },
  { re: new RegExp(`${WD_RE}([a-z]{3,9})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})\\b`, 'gi'), pick: m => [m[4], m[2], m[3]] },
  { re: new RegExp(`${WD_RE}(\\d{4})-(\\d{2})-(\\d{2})\\b`, 'gi'), pick: m => [m[2], m[3], m[4]] },
]
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
export const weekdayMismatches = (answer, prompt = '') => {
  const text = stripCode(stripDrafts(answer, prompt)).replace(QUOTE_SPANS, ' ')
  const out = []
  for (const f of DATE_FORMS) {
    for (const m of text.matchAll(f.re)) {
      const [y, mo, d] = f.pick(m)
      const mi = /^\d+$/.test(mo) ? Number(mo) - 1 : MONTHS.indexOf(mo.slice(0, 3).toLowerCase())
      if (mi < 0 || mi > 11) continue
      const dt = new Date(Date.UTC(Number(y), mi, Number(d)))
      if (dt.getUTCMonth() !== mi || dt.getUTCDate() !== Number(d)) continue
      const actual = DAYS[dt.getUTCDay()]
      if (actual.slice(0, 3).toLowerCase() !== m[1].slice(0, 3).toLowerCase()) out.push(`"${m[0].trim()}" is a ${actual}`)
    }
  }
  return out.slice(0, 5)
}
const DOC_NAME = /[\w][\w.()&-]{1,80}?\.(?:pdf|docx?|xlsx?|msg|pptx?)\b/i
const FIG_AMT = /(?:US\$|S\$|HK\$|RMB|USD|SGD|HKD|\$)\s?(\d[\d,]*(?:\.\d+)?)|\b(\d+(?:\.\d+)?)\s?%(?![0-9A-Fa-f]{2})/g
const FIG_YEAR = /\b\d{1,2}(?:st|nd|rd|th)? (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\w* (\d{4})\b/gi
const normFig = (s) => s.replace(/[,\s]/g, '').toLowerCase()
export const unsourcedFigures = (answer, corpus, prompt = '') => {
  const text = stripCode(stripDrafts(answer, prompt))
  if (!DOC_NAME.test(text)) return []
  const hay = normFig(corpus)
  const out = []
  for (const sent of text.split(/(?<=[.!?])\s+|[;|\n]/)) {
    if (/\b(?:unverified|inferred|my arithmetic|my calculation)\b/i.test(sent)) continue
    for (const m of sent.matchAll(FIG_AMT)) {
      const v = normFig(m[1] ?? m[2])
      const trimmed = v.includes('.') ? v.replace(/0+$/, '').replace(/\.$/, '') : v
      if (!hay.includes(v) && !hay.includes(trimmed) && !out.includes(m[0].trim())) out.push(m[0].trim())
    }
    for (const m of sent.matchAll(FIG_YEAR)) if (!hay.includes(m[1]) && !out.includes(m[0])) out.push(m[0])
  }
  return out
}
const SRC_FACT = /\b\d{1,2} [A-Za-z]{3,9} \d{4}\b|\b\d{4}-\d{2}-\d{2}\b|(?:US\$|S\$|HK\$|RMB|USD|SGD|HKD|\$)\s?\d|\b\d+(?:\.\d+)?%|\bdated\b/
const SRC_MARK = /\.(?:pdf|docx?|xlsx?|msg|pptx?|md|py)\b|\bp\. ?\d|\bpage\b|\bcl\.? ?\d|\bsch\.? ?\d|\brow \d|\bemail\b|\bvdr\b|\bintralinks\b|\bregister\b|\bbriefing\b|\bminutes\b|\bdeed\b|\bagreement\b|\bcertificate\b|https?:\/\/|\]\(|\bunverified\b|\binferred\b|\bsuggest|\bestimate|\bproposed\b|\byour figure\b|(?<!['’])\b(?:paras?|paragraphs?|ss?|sections?|art(?:icle)?|slides?)\.?\s?\d|¶\s?\d/i
const BULLET = /^\s*(?:[-*•]\s|\d+\.\s|\|)/
export const unsourcedBullets = (answer, prompt = '') => {
  const text = stripCode(stripDrafts(answer, prompt))
  if (/\b(?:usage|limits?|tokens?)\b/i.test(text) && !DOC_NAME.test(text)) return 0
  const lines = text.split('\n')
  if (lines.some(l => /^\s*\|\s*(?:source|evidence|ref)/i.test(l))) return 0
  let bad = 0
  let header = ''
  for (const l of lines) {
    if (!BULLET.test(l)) { if (l.trim() !== '') header = l; continue }
    if (/^\s*\|[\s:|-]+\|?\s*$/.test(l)) continue
    if (SRC_FACT.test(l) && !SRC_MARK.test(l) && !(header.trimEnd().endsWith(':') && SRC_MARK.test(header))) bad++
  }
  return bad
}
const WRITE_CLAIM = /\bi(?:['’]ve| have)?(?: now)? (?:saved|updated|added|written|wrote|filed|renamed|created|tightened|edited)\b|\b(?:rule|briefing|file|hook|script|settings?|draft|copy) (?:is |was |has been )?(?:saved|updated|added|created)\b/i
export const writeClaims = (answer, prompt = '') => {
  const out = []
  for (const raw of proseLines(stripDrafts(answer, prompt))) {
    const l = raw.replace(/`[^`\n]*`/g, ' ').replace(QUOTE_SPANS, ' ')
    const m = WRITE_CLAIM.exec(l)
    if (m) out.push(m[0].trim())
  }
  return out
}
export const parkedFix = (answer, acted) => !acted && !NEEDS_J.test(answer) && rx('parked-fix', 'fix').test(answer)
const EFF_FIX = /\b(?:I|we)(?:'d| could| would| should| ought)\b|\b(?:could|would|should|ought to)(?: have| be| now)?\b/i
export const efficiencyFix = (answer, acted) => {
  if (acted) return false
  return answer.split('\n').some(l => { const m = /^\W*Efficiency\b\W*:\W*(.*)$/i.exec(l); return m !== null && !/^none\b/i.test(m[1].trim()) && !NEEDS_J.test(m[1]) && EFF_FIX.test(m[1]) })
}
const GAP_LABEL = /^[ \t]*(?:[-*+•][ \t]+)?(?:\*\*|__)?[ \t]*gap[ \t]*(?:\*\*|__)?[ \t]*:/i
const FIRST_PERSON = /(?<!\()\bI\b(?!\))|\b(?:[Mm]e|[Mm]y|[Mm]ine|[Ww]e|[Oo]urs?|[Uu]s)\b/
const DRAFT_PART = /\b(?:paras?|paragraphs?|clauses?|cl|sub-?clauses?|headings?|headers?|title(?: line)?|schedules?|sections?|definitions?|defined|extract|formula|recitals?|limbs?|the (?:draft|agreement|SPA|SSA|contract|memo|document|deed))\b|\b\d+\.\d+\b|\b\d+\([a-z]{1,4}\)/i
export const draftGap = (line) => GAP_LABEL.test(line) && !FIRST_PERSON.test(line.replace(GAP_LABEL, '')) && DRAFT_PART.test(line)
export const missUnlanded = (answer, landed) => {
  if (landed || rx('miss-landing', 'ok').test(answer)) return false
  const miss = rx('miss-landing', 'miss')
  const one = new RegExp(miss.source, miss.flags.replace(/[gm]/g, ''))
  return answer.split('\n').some(l => one.test(l) && !draftGap(l))
}
export const unsavedPromise = (answer, saved, prompt = '') => {
  if (saved || NEEDS_J.test(answer)) return false
  const t = stripCode(stripDrafts(answer, prompt)).replace(QUOTE_SPANS, ' ')
  return proseLines(t).some(l => rx('unsaved-promise', 'promise').test(l))
}
export const promises = (answer) => proseLines(answer).some(l => rx('promise-proof', 'promise').test(l))
const PROMISE_FOOTER = /^[\s>*_-]*(?:\*\*|__)?(?:Efficiency|Prevention)\b[^:\n]{0,30}:/i
export const promisesDeep = (answer) => promises(answer.split('\n').filter(l => !PROMISE_FOOTER.test(l)).join('\n'))
const ownAsk = (l) => /^[^.!?]*\b(you|your)\b[^.!?]*\?[*_ \t]*$/i.test(l.trim())
export const offers = (answer, askTool = false) => {
  const lines = proseLines(answer).filter(l => !l.trim().startsWith('>'))
  if (askTool || rx('offer-guard', 'decision').test(answer)) return false
  if (!lines.some(l => rx('offer-guard', 'offer').test(l))) return false
  return !lines.some(l => ownAsk(l) && !rx('offer-guard', 'offer').test(l))
}
const DEEP_OFFER = /\b(want me to|shall I|if you'?d like|say so|say the word|let me know if|just ping me)\b|\b(I|we) (can|could|will|'ll)\b[^.?\n]*\b(if you|when you|should you)\b|\b(want|like)\b[^.?\n]{0,15}\bme to\b|\b(happy|glad) to\b(?! (report|say|see|hear|confirm))/i

// closure-line
const LIGHT_WORDS = 25
const MISS_WORDS = /\b(?:wrong|incorrect|mistake[n]?|error|misread|mis-?stated|miscounted|false|should have|shouldn'?t have|forgot|missed|failed|overlooked|(?:you|J)\s+(?:caught|spotted|noticed|asked|flagged)|(?:I|we)\s+(?:never|didn'?t|did not|passed on|assumed|guessed)|without\s+(?:\w+ing|a check)|not\s+(?:true|correct|right))\b/i
const SWAP_WORDS = /\b(?:not|instead|rather than|actually|was|were|now)\b/i
const LIGHT_STATUS = /\b(?:not|n'?t|never)\b[^.\n]{0,40}\b(?:yet|built|tested|confirmed|verified|seen|run|ran)\b|\b(?:haven'?t|hasn'?t|isn'?t)\b/i
export const lightCorrection = (line) => {
  const m = /^[ \t>]*(?:[-*+•][ \t]+)?(?:\*\*|__)?[ \t]*(?:Correction|Clarification)\b[^:\n]{0,30}:(?:\*\*|__)?(.*)$/i.exec(line)
  if (m === null) return false
  const body = (m[1] ?? '').trim()
  if (body === '' || body.split(/\s+/).length > LIGHT_WORDS || MISS_WORDS.test(body)) return false
  const figs = body.replace(/\b\d+(?:\.\d+){1,3}\b(?!:)/g, ' ').replace(/\b(?:v|0\.)\d+\b/gi, ' ')
  return !(/\d/.test(figs) && SWAP_WORDS.test(figs))
}
const LIGHT_RESTATE = /\b(?:is|are|was|were)\b[^.\n]{1,60}?,?\s+not\s+(?:a|an|the|my|your|its)?\s*\w/i
const LIGHT_DEFER = /\b(?:parked|proposal|waiting|queued|later|next (?:build|plugin|zip|version|release|session)|handoff|hand-off|backlog|pending|to-?do|tomorrow|follow-?up|will|would|could|should|going to|from now on|next time|once|until)\b|\w['’]ll\b/i
const FILE_TOKEN = /(?:~|\.{1,2})?(?:\/[\w.-]+)+\/?|\b[\w-]+\.(?:md|ts|jsonl?|m?js|py|sh|html|txt)\b/g
const PARK_FILE = /backlog|to-?do|parked|pending|hand-?offs?|follow-?up|later|tomorrow|open-items/i
export const closureMisses = (text, f) => {
  const p = (k) => rx('closure-line', k)
  const out = []
  for (const line of proseLines(text)) {
    const m = p('label').exec(line)
    if (m === null || (lightCorrection(line) && LIGHT_STATUS.test(line) && !/\b(?:parked|proposal|waiting|queued|later|next (?:build|plugin|zip)|handoff|backlog|will|would|could)\b/i.test(line))) continue
    if (lightCorrection(line) && LIGHT_RESTATE.test(line) && !LIGHT_DEFER.test(line)) continue
    const body = String(m[1] ?? '').replace(/^[\s*_:]+/, '').trim()
    if (body === '' || /^none\b(?!\W*yet\b)/i.test(body) || !(p('change').test(body) || p('hindsight').test(body) || p('defer').test(body) || /\b(?:would|could|might)\b/i.test(body) || /^\W*Leap\b/i.test(line))) continue
    const snip = line.trim().slice(0, 80)
    if (p('needsJ').test(body)) continue
    const nd = new RegExp(p('noun').source, 'gi')
    if (p('defer').test(body.replace(nd, '').replace(FILE_TOKEN, t => PARK_FILE.test(t) ? t : ' '))) { if (!(f.launch === true && p('running').test(body))) out.push([snip, 'later/queued/handoff is no closure unless it names a job launched this turn']); continue }
    if (p('hindsight').test(body)) { if (f.changed !== true) out.push([snip, 'hindsight line: make the change now and say where, or "needs J"']); continue }
    if (f.launch === true && p('running').test(body)) continue
    if (/^\W*Correction\b/i.test(line) && p('reply').test(body)) continue
    const done = p('done'); const dm = new RegExp(done.source, done.flags.includes('g') ? done.flags : `${done.flags}g`)
    let closed = false
    for (const d of body.matchAll(dm)) {
      if (p('modal').test(body.slice(0, d.index))) continue
      if (!p('where').test(body.slice(d.index)) && !p('where').test(body.slice(0, d.index))) continue
      closed = f.changed === true || f.launch === true || p('past').test(body)
      if (closed) break
    }
    if (!closed && f.changed === true && p('whereNoun').test(body)) { const n = p('now').exec(body); closed = n !== null && !p('modal').test(body.slice(0, n.index)) }
    if (!closed) out.push([snip, 'no closure: end it "done in <where>" (changed this turn) or "needs J"'])
  }
  return out
}

// ---- tool-call classification (register.ts: realChange, actsOf, launched, looksUp, writes, savesClaudeWide) ----------------
// `e` = { tool, ...tool_input } (the mod's event shape).
const MEMORY_WRITE = /(^|__)memory_(write|str_replace|append)$/
const ARTIFACT_DATA = /(^|__)ArtifactData$/
const AGENT_TOOLS = new Set(['Agent', 'Task'])
const TRIGGER_TOOL = /(^|__)(create_trigger|send_later)$/
const WRITE_TOOLS = new Set(['Edit', 'Write', 'NotebookEdit', 'Artifact'])
const LANDING_TOOL = /(^|__)propose_skills$|memory_(write|append|str_replace)$/
const WRITE_TOOL = /^(Edit|Write|NotebookEdit|Bash|ArtifactData|Artifact|Agent|Task|SendMessage)$|memory_(?!read|list|search)\w+$|__(update|batch|create|create_trigger|send_later)$/
const LOOKUP_TOOL = /^(Read|Grep|Glob|Bash|WebSearch|WebFetch|Skill|Agent|Task|Artifact|ArtifactData)$|memory_(read|list|search)$|(conversation_search|read_conversation|recent_chats)$|__(read|query|search|get_page_text|read_page|find|navigate)$/
const SAVE_FILE = /skill|card|preferences|CLAUDE\.md/i
const LOG_COLLECTION = /^(?:corrections|fixes|context|metrics|status|spend|sleep|config)\b/
const BASH_CHANGE = /\bgit (?:commit|push)\b|\bsed -i\b|\btee\b|\b(?:cp|mv|install)\s|>>?\s*[\w\/.~-]+\.(?:ts|js|mjs|py|md|json|sh|html|txt)\b/
const SCRIPT_RUN = /\b(?:python3?|node)\b/
const SCRIPT_WRITE = /\bopen\((?:[^()\n]|\([^()\n]*\))*?,\s*(?:mode\s*=\s*)?['"](?:[wxa]|r\+)[+bt]*['"]|\.write_(?:text|bytes)\(|\bshutil\.(?:copy2?|copyfile|move)\(|\bos\.(?:replace|rename)\(|\b(?:writeFileSync|writeFile|appendFileSync|appendFile|copyFileSync|renameSync)\(/
const SCRIPT_FILE = /[\w\/.~-]+\.(?:ts|js|mjs|py|md|json|jsonl|sh|html|txt|csv|ya?ml)\b/
const scriptWrite = (cmd) => SCRIPT_RUN.test(cmd) && SCRIPT_WRITE.test(cmd) && SCRIPT_FILE.test(cmd)
const handoffPath = (p) => /^\/?areas\/handoffs\//.test(String(p ?? ''))
export const looksUp = (tool) => LOOKUP_TOOL.test(tool)
export const writes = (tool) => WRITE_TOOL.test(tool)
export const savesClaudeWide = (e) => {
  const tool = String(e.tool)
  if (MEMORY_WRITE.test(tool) || /(^|__)propose_skills$/.test(tool)) return true
  return /^(Edit|Write|NotebookEdit)$/.test(tool) && SAVE_FILE.test(String(e.file_path ?? e.path ?? e.notebook_path ?? ''))
}
export const realChange = (e) => {
  const tool = String(e.tool ?? ''), act = String(e.action ?? '')
  if (/^(Edit|Write|NotebookEdit)$/.test(tool) || /(^|__)propose_skills$/.test(tool)) return true
  if (MEMORY_WRITE.test(tool) || /(^|__)memory_delete$/.test(tool)) { const pth = String(e.path ?? ''); return !handoffPath(pth) && !/open-items/.test(pth) }
  if (/(^|__)Artifact$/.test(tool)) return act === '' || act === 'publish'
  if (ARTIFACT_DATA.test(tool)) {
    if (!['set', 'update', 'str_replace', 'batch', 'delete'].includes(act)) return false // port omits the mod's status-board URL exemption (its board id is not copied here)
    const cols = act === 'batch' ? (Array.isArray(e.writes) ? e.writes.map(w => String(w?.collection ?? '')) : []) : [String(e.collection ?? '')]
    return cols.some(c => !LOG_COLLECTION.test(c))
  }
  return tool === 'Bash' && (BASH_CHANGE.test(String(e.command ?? '')) || scriptWrite(String(e.command ?? '')))
}
const ACT_TAGS = [
  [/^(?:Agent|Task)$/, 'agent background builder brief instructions prompt'],
  [/^SendMessage$/, 'agent builder brief instructions message'],
  [/(?:^|__)(?:create_trigger|send_later|fire_trigger|update_trigger)$/, 'trigger scheduler scheduled task check chain continuation'],
  [/(?:^|__)memory_\w+$/, 'memory'],
  [/(?:^|__)ArtifactData$/, 'artifact database collection'],
  [/(?:^|__)Artifact$/, 'artifact page'],
  [/(?:^|__)set_rules$/, 'dispatch-guard pre-send check reply checker rules'],
  [/(?:^|__)propose_skills$/, 'skill proposal'],
  [/^(?:Edit|Write|NotebookEdit|MultiEdit)$/, 'file'],
]
export const actsOf = (e, result = '') => {
  const full = String(e.tool ?? ''), tool = full.replace(/^mcp__.*__/, ''), act = String(e.action ?? '')
  const cut = (v) => (typeof v === 'string' ? v : v === undefined || v === null ? '' : JSON.stringify(v)).slice(0, 3000)
  const cmd = tool === 'Bash' ? String(e.command ?? '') : ''
  const tgt = (cmd !== '' ? cmd : [e.file_path, e.notebook_path, e.path, e.url, e.collection, e.doc_id, e.trigger_id, e.to, e.name, e.subagent_type].filter(x => typeof x === 'string').join(' ')).toLowerCase()
  const hay = `${tgt} ${[e.new_string, e.content, e.new_str, e.text, e.data, e.writes, e.edits, e.prompt, e.message, e.description, e.payload, e.batch, e.files].map(cut).join(' ')}`.toLowerCase()
  const tag = [...ACT_TAGS.filter(([r]) => r.test(tool)).map(([, t]) => t), typeof e.description === 'string' ? e.description : ''].join(' ').toLowerCase()
  const mk = (kind) => ({ kind, tgt, hay: kind === 'write' && !realChange(e) ? tgt : hay, tag: kind === 'launch' || kind === 'send' ? `${tag} ${result.slice(0, 500).toLowerCase()}` : tag })
  if (AGENT_TOOLS.has(tool)) return [mk('launch'), ...(result.trim() === '' || /\b(?:launched|in the background|async)\b/i.test(result.slice(0, 300)) ? [] : [{ kind: 'report', tgt: '', hay: result.slice(0, 6000).toLowerCase() }])]
  if (tool === 'SendMessage') return [mk('launch'), mk('send')]
  if (tool === 'SendUserMessage') return [mk('send')]
  if (TRIGGER_TOOL.test(tool) || /(^|__)fire_trigger$/.test(tool)) return [mk('launch')]
  if (tool === 'Bash') return [...(e.run_in_background === true ? [mk('launch')] : []), ...(BASH_CHANGE.test(cmd) || scriptWrite(cmd) ? [mk('write')] : [])]
  if (/^(?:Edit|Write|NotebookEdit|MultiEdit)$/.test(tool) || MEMORY_WRITE.test(tool) || /(^|__)(?:memory_delete|propose_skills|update_trigger|set_rules)$/.test(tool)) return [mk('write')]
  if (ARTIFACT_DATA.test(tool)) return ['set', 'update', 'str_replace', 'batch', 'delete'].includes(act) ? [mk('write')] : []
  if (/(^|__)Artifact$/.test(tool)) return act === '' || act === 'publish' ? [mk('write')] : []
  if (/Docs__(?:batch|update)$/.test(full)) return [mk('write')]
  if (/^\w*(?:send|post|reply)\w*$/i.test(tool) && tool !== 'check_reply') return [mk('send')]
  return []
}
const AGENT_ID = /\b(?:agentId|agent_id|agent|id)\b["']?\s*[:=]\s*["']?([\w-]{4,})/
const RESUMED_ID = /\bresumedAgentId\b["']?\s*[:=]\s*["']?([\w-]{4,})/
const BG_ID = /Command running in background with ID:?\s*([\w-]+)/
const TRIGGER_ID = /\btrigger_id\b["']?\s*[:=]\s*["']?([\w-]{4,})/
const field = (r, k) => { if (typeof r !== 'object' || r === null) return undefined; const v = r[k]; return typeof v === 'string' && v.length > 0 ? v : undefined }
// The launch id a tool result proves (agent, background command, scheduled task), else undefined. `ran` = { result, text, isError }.
export const launched = (tool, ran) => {
  if (ran.isError) return undefined
  const text = ran.text ?? (typeof ran.result === 'string' ? ran.result : JSON.stringify(ran.result ?? ''))
  if (AGENT_TOOLS.has(tool)) {
    if (field(ran.result, 'status') === 'completed') return undefined
    return field(ran.result, 'agentId') ?? field(ran.result, 'id') ?? AGENT_ID.exec(text)?.[1]
  }
  if (tool === 'SendMessage') return field(ran.result, 'resumedAgentId') ?? RESUMED_ID.exec(text)?.[1]
  if (tool === 'Bash') return field(ran.result, 'backgroundTaskId') ?? BG_ID.exec(text)?.[1]
  if (TRIGGER_TOOL.test(tool)) return field(ran.result, 'trigger_id') ?? TRIGGER_ID.exec(text)?.[1]
  return undefined
}
const DONE_NOTE = /<task-notification>[\s\S]*?<\/task-notification>/g
const NOTE_ID = /<(?:task-id|task_id|agent-id|agentId)>\s*([\w-]+)\s*</
const NOTE_FINAL = /<status>\s*(completed|failed|killed|stopped|cancelled|error)\s*</i
export const finished = (text) => (text.match(DONE_NOTE) ?? []).filter(n => NOTE_FINAL.test(n)).flatMap(n => NOTE_ID.exec(n)?.[1] ?? [])

// ---- claim-ahead ---------------------------------------------------------------------------------------------------------
const CLAIM_PATH = /`([^`\n]+)`|(https?:\/\/[^\s)]+)|((?:~|\.{1,2})?\/[\w.@-]+(?:\/[\w.@-]+)+)|\b([\w-]+\.(?:md|ts|tsx|js|mjs|json|py|sh|html|txt|csv|patch|zip|docx|xlsx|yaml|yml))\b/
const CLAIM_STOP = /^(?:this|that|these|those|with|from|into|their|there|your|mine|file|files|line|lines|place|here|where|which|turn|reply|message|answer|today|same|every|each)$/
export const placeKeys = (place) => {
  const m = CLAIM_PATH.exec(place)
  if (m !== null) {
    const raw = String(m[1] ?? m[2] ?? m[3] ?? m[4]).replace(/(?::\d+(?:-\d+)?)?[.,;:)\]]*$/, '')
    const seg = raw.split(/[/?#\s]/).filter(Boolean)
    return { path: true, keys: [(seg.length > 0 ? seg[seg.length - 1] : raw).toLowerCase()] }
  }
  const words = (place.toLowerCase().match(/[a-z][a-z0-9-]{3,}/g) ?? []).flatMap(w => w.split('-')).filter(w => w.length >= 4 && !CLAIM_STOP.test(w))
  return { path: false, keys: [...new Set(words.map(w => w.slice(0, 5)))] }
}
export const claimAhead = (text, f) => {
  const p = (k) => rx('claim-ahead', k)
  const g = (k) => { const r = p(k); return new RegExp(r.source, r.flags.includes('g') ? r.flags : `${r.flags}g`) }
  const acts = f.acts ?? []
  const any = (kinds, ok = () => true) => acts.some(a => kinds.includes(a.kind) && ok(a))
  const out = []
  for (const line of proseLines(text)) {
    const m = p('label').exec(line)
    if (m === null) continue
    const body = String(m[1] ?? '').replace(/"[^"\n]*"|“[^”\n]*”|‘[^’\n]*’/g, ' ')
    if (/^[\s*_:]*none\b/i.test(body) || /\(needs you\)/i.test(body.split(':')[0])) continue
    const snip = line.trim().slice(0, 80)
    const corr = /^[\s>*_+•-]*correction\b/i.test(line)
    let miss
    for (const clause of body.split(/;\s+|(?<=[.!?])\s+(?=[A-Z(*_`'])|\s+[—–]\s+|\s+--\s+/)) {
      if (miss !== undefined) break
      if (p('exempt').test(clause)) continue
      const live = (i, len) => !p('before').test(clause.slice(0, i)) && !p('after').test(clause.slice(i + len))
      const placeAt = new Set()
      for (const d of clause.matchAll(g('place'))) {
        const vlen = (/^\w+/.exec(d[0]) ?? [''])[0].length
        placeAt.add(d.index)
        if (!live(d.index, vlen)) continue
        const rest = clause.slice(d.index + d[0].length)
        const place = (/^(?:`[^`\n]*`|[^,;()\n])*?(?=[,;()]|\.(?:\s|$)|\s+(?:and|but|so|with|for|—|-)\s|$)/.exec(rest) ?? [rest])[0].slice(0, 100)
        const { path, keys } = placeKeys(place)
        const where = (a) => path && a.kind === 'write' ? a.tgt : a.kind === 'launch' || a.kind === 'send' ? `${a.tgt} ${a.tag ?? ''}` : `${a.hay} ${a.tag ?? ''}`
        const ok = keys.length === 0 ? any(['write', 'report', 'launch']) : any(['write', 'report', 'launch', 'send'], a => keys.some(k => where(a).includes(k)))
        if (!ok) { miss = `"${d[0].trim()}${place.trim().slice(0, 40)}": no write or agent report this turn names ${keys.length === 0 ? 'any place' : `"${keys.join('/')}"`}`; break }
      }
      if (miss !== undefined) break
      if (corr && !p('fresh').test(clause)) continue
      for (const d of clause.matchAll(g('write'))) {
        if (placeAt.has(d.index) || !live(d.index, d[0].length)) continue
        if (!any(['write', 'report'])) { miss = `"${d[0]}": no write ran this turn`; break }
      }
      if (miss !== undefined) break
      for (const d of clause.matchAll(g('launch'))) {
        if (!live(d.index, d[0].length)) continue
        if (f.launch !== true && !any(['launch']) && !(f.open === true && /^running$/i.test(d[0]))) { miss = `"${d[0]}": no agent, message or job launched this turn${/^running$/i.test(d[0]) ? ' and no live job on record' : ''}`; break }
      }
      if (miss !== undefined) break
      for (const d of clause.matchAll(g('send'))) {
        if (!live(d.index, d[0].length)) continue
        if (f.launch !== true && !any(['launch', 'send'])) { miss = `"${d[0]}": nothing was sent this turn`; break }
      }
    }
    if (miss !== undefined) out.push([snip, miss])
  }
  return out
}

// ---- dangling-ref --------------------------------------------------------------------------------------------------------
const labelKey = (t) => t.toLowerCase().replace(/[\s()]/g, '')
const usedIn = (t, hay) => hay !== '' && new RegExp(`(?<!\\w)${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s?').replace('#', '#?')}(?!\\w)`, 'i').test(hay)
const usedSaid = (t, hay) => {
  if (usedIn(t, hay)) return true
  const n = /(\d{1,2})\s*$/.exec(t)?.[1]
  return n !== undefined && new RegExp(`^\\s*[-*•]?\\s*\\(?#?${n}(?!\\d)(?:\\s|[.):—–-]|$)`, 'm').test(hay)
}
const quoted = (before) => (before.match(/["“”]/g)?.length ?? 0) % 2 === 1 || (before.match(/`/g)?.length ?? 0) % 2 === 1
export const undefinedLabels = (lines, said, web = '') => {
  const out = []
  const seen = new Set()
  for (const l of lines) {
    for (const id of ['code', 'workLabel']) {
      for (const m of l.matchAll(rxg('dangling-ref', id))) {
        const t = m[1]
        const k = t.toLowerCase().replace(/[\s#]/g, '')
        if (seen.has(k)) continue
        seen.add(k)
        const before = l.slice(0, m.index)
        const rest = l.slice((m.index ?? 0) + m[0].length)
        if (usedSaid(t, said) || usedIn(t, web) || quoted(before) || rx('dangling-ref', 'gloss').test(rest)) continue
        if (id === 'code' && ((rx('dangling-ref', 'brand').test(before) && !/^\W*\w+[ -]$/.test(before)) || rx('dangling-ref', 'product').test(rest))) continue
        if (/^[QH][1-4]$/.test(t) && /^\s*(?:19|20)\d\d/.test(rest)) continue
        out.push(t)
      }
    }
  }
  return out
}
export const danglingRefs = (answer, said = '', web = '') => {
  const lines = proseLines(answer).filter(l => !l.trim().startsWith('>'))
  const defined = new Set()
  for (const l of lines) {
    const m = rx('dangling-ref', 'dDef').exec(l)
    if (m) defined.add(labelKey(m[1]))
    const n = rx('dangling-ref', 'listDef').exec(l)
    if (n) defined.add(`#${n[1].toLowerCase()}`)
  }
  const met = (label) => {
    const k = labelKey(label)
    if (defined.has(k)) return true
    const g = /^(?:step|option|item|question)(\w{1,2})$/.exec(k) ?? (/^\(\w{1,2}\)$/.test(label.trim()) ? [k, k] : null)
    return g !== null && defined.has(`#${g[1]}`)
  }
  const refs = []
  const add = (r) => { if (!refs.includes(r)) refs.push(r) }
  const isAsk = (x) => rx('dangling-ref', 'dDef').test(x) || /\?[*_ \t]*$/.test(x) || /^\s*([-*•]|\d+[.)])\s+\S/.test(x)
  lines.forEach((l, i) => {
    for (const m of l.matchAll(rxg('dangling-ref', 'dRef'))) if (!met(m[1]) && !usedSaid(m[1], said)) add(m[1].replace(/\s+/g, ' '))
    const after = () => lines.slice(i + 1).filter(x => x.trim() !== '')
    if (rx('dangling-ref', 'below').test(l)) {
      const a = after()
      if (a.length === 0 || (rx('dangling-ref', 'belowDecision').test(l) && !a.some(isAsk))) add('"below"')
    }
    const d = rx('dangling-ref', 'nextMsg').exec(l)
    if (d !== null && rx('dangling-ref', 'listish').test(l) && !after().some(isAsk)) add(`"${d[0]}"`)
    if (rx('dangling-ref', 'askNoun').test(l) && rx('dangling-ref', 'link').test(l) && !/\?/.test(l) && !rx('verify-proof', 'sourcesLine').test(l)) add('"link"')
  })
  for (const t of undefinedLabels(lines, said, web)) add(t)
  return refs
}
export const danglingMsg = (refs) => msg('dangling-ref', 'line', { refs: refs.join(', ') })

// ---- turn-end checks run on every final reply (running-proof, idle-guard, eta-proof) -----------------------------------
export const rawEta = (answer) => proseLines(answer).some(l => rx('eta-proof', 'eta').test(l) && !rx('eta-proof', 'scaled').test(l) && !rx('running-proof', 'claim').test(l))
export const unproven = (reply, proof) => !proof && rx('running-proof', 'claim').test(reply)
const NEXT_LINE = /^[\s>*_-]*(\*\*)?Next:/i
export const idleClaim = (answer) => !NEEDS_J.test(answer) && answer.split('\n').some(l => !NEXT_LINE.test(l) && rx('idle-guard', 'claim').test(l))

// ---- deepProblems (the medium post-send rule checks) ---------------------------------------------------------------------
// f = { asked, corpus, looked, anyTool, jTurn, acted, landed, saved, askTool, wrote, launch, changed, acts, open }
export const deepProblems = (text, f) => {
  const out = []
  const add = (id, t) => { out.push({ id, text: t }) }
  if (f.anyTool === false) { const q = openQuestions(text, f.asked); if (q.length > 0) add('open-question', `open question the reply could check itself: ${q.slice(0, 3).join('; ')}`) }
  if (!f.looked) { const a = absoluteClaims(text, f.asked); if (a.length > 0) add('unbacked-absolute', `unbacked absolute claim (check it with a tool or soften it): ${a.slice(0, 3).join('; ')}`) }
  const wd = weekdayMismatches(text, f.asked)
  if (wd.length > 0) add('stop-dates', `weekday/date mismatch: ${wd.slice(0, 3).join('; ')}`)
  if (f.anyTool || !f.jTurn) { const u = unsourcedFigures(text, f.corpus, f.asked); if (u.length > 0) add('stop-figures', `figures with no source in this turn: ${u.slice(0, 4).join(', ')}`) }
  const b = unsourcedBullets(text, f.asked)
  if (b >= 3) add('stop-sources', `${b} bullets with no source marker (add the source or tag unverified/inferred)`)
  if (f.jTurn && !f.acted) { const w = writeClaims(text, f.asked); if (w.length > 0) add('stop-writes', `claims a write that did not run this turn: ${w[0]}`) }
  if (offers(text, f.askTool === true) && DEEP_OFFER.test(proseLines(text).join('\n'))) add('offer-guard', msg('offer-guard'))
  const cl = num('closure-line', 'enforce') > 0 ? closureMisses(text, f) : []
  if (cl.length > 0) add('closure-line', `${msg('closure-line')} ${cl.slice(0, 3).map(([l, w]) => `"${l}" (${w})`).join('; ')}`)
  if (parkedFix(text, f.acted)) add('parked-fix', msg('parked-fix'))
  else if (!cl.some(([l]) => /^\W*Efficiency\b/i.test(l)) && efficiencyFix(text, f.acted || f.launch === true)) add('efficiency-fix', msg('parked-fix'))
  const ca = num('claim-ahead', 'enforce') > 0 ? claimAhead(text, f) : []
  if (ca.length > 0) add('claim-ahead', `${msg('claim-ahead')} ${ca.slice(0, 3).map(([l, w]) => `"${l}" (${w})`).join('; ')}`)
  if (missUnlanded(text, f.landed === true || f.acted)) add('miss-landing', msg('miss-landing'))
  if (unsavedPromise(text, f.saved === true, f.asked)) add('unsaved-promise', msg('unsaved-promise'))
  if (f.wrote !== true && promisesDeep(text)) add('promise-proof', msg('promise-proof'))
  return out
}

// Full post-send run on a final reply. ctx = { facts, said (J's words this chat), own (earlier assistant replies), web, openLaunch (a job from an earlier turn is still open) }.
// Returns { live: [{id, line}], dark: [{id, line}] } with one-line texts.
const oneLine = (t, n = 200) => { const s = String(t).replace(/\s+/g, ' ').trim(); return s.length > n ? `${s.slice(0, n - 1)}…` : s }
export const runStopChecks = (text, ctx) => {
  const f = ctx.facts
  const live = []
  const dark = []
  const put = (p) => { (classify(p.id) === 'live' ? live : dark).push({ id: p.id, line: oneLine(p.text) }) }
  if (!skipJudge(text, f.asked)) {
    for (const p of deepProblems(text, f)) put(p)
    const dr = danglingRefs(text, `${ctx.said ?? ''}\n${ctx.own ?? ''}`, ctx.web ?? '')
    if (dr.length > 0) put({ id: 'dangling-ref', text: danglingMsg(dr) })
  }
  // turn-end checks (the mod runs these on every final reply, with or without the post-send check)
  if (rx('running-proof', 'claim').test(text) && unproven(text, f.launch === true || ctx.openLaunch === true)) put({ id: 'running-proof', text: msg('running-proof') })
  else if (idleClaim(text)) put({ id: 'idle-guard', text: msg('idle-guard') })
  if (rawEta(text)) put({ id: 'eta-proof', text: msg('eta-proof') })
  return { live, dark }
}

// ---- save gate (register.ts PreToolUse; the mod runs it only in deep mode, dark unless save-gate.enforce is 2) --------------
const SAVE_TOOL = /(^|__)memory_(write|str_replace|append)$|(^|__)propose_skills$/
const ruleHome = (tool, p) => /(?:^|__)propose_skills$/.test(tool) || /(?:^|\/)preferences\.md$|\/skills?\/|\bcards?\b|rules?\b[^/]*$/i.test(String(p ?? ''))
export const saveGateHit = (tool, input) => SAVE_TOOL.test(tool) && !handoffPath(input?.path) && ruleHome(tool, input?.path)
export const SAVE_GATE_MATCHER = 'memory_write|memory_str_replace|memory_append|propose_skills'

// ---- the orchestrator-card fallback text (copied from hooks/orchestrator-card.ts CARD at build time) ---------------------------
export const cardFallbackPath = join(HERE, 'card-fallback.txt')
