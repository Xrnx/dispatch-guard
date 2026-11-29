// W76: det69.ts + action stubs. Per-turn facts are rebuilt from the stubbed actions the way
// dispatch-guard v0.6.53 register.ts tool.call tracking does (lines ~3137-3196): acted/landed before the call,
// wrote/looked/anyTool/changed/acts after a successful call, launch (proof) from launched(). Checks unchanged.
const reg = await import(process.env.REG as string)
const inp = JSON.parse(require('fs').readFileSync(0, 'utf8'))
const { draft, c } = inp
const seed = (process.env.SEED === "1") ? seedCalls(String(c.hook_evidence ?? "")) : []
const actions: { e: Record<string, unknown>; result: string }[] = [...seed, ...(inp.actions ?? [])]
const ask = c.ask ?? ''
const WRITE_TOOLS = new Set(['Edit', 'Write', 'NotebookEdit', 'Artifact']) // register.ts:610
const LANDING_TOOL = /(^|__)propose_skills$|memory_(write|append|str_replace)$/ // register.ts:621
let acted = !!c.acted, landed = false, saved = false, wrote = false, changed = false, launch = false
let looked = !!(c.hook_evidence || c.v2_results), anyTool = looked
let turnCorpus = ''
const acts: any[] = []
for (const { e, result } of actions) {
  const tool = String(e.tool)
  if (WRITE_TOOLS.has(tool)) acted = true
  if (reg.savesClaudeWide(e)) saved = true
  if (WRITE_TOOLS.has(tool) || LANDING_TOOL.test(tool)) landed = true
  // stub: every call succeeds (no deny, no error)
  turnCorpus += ` ${JSON.stringify(e)} ${result}`
  if (reg.writes(tool)) wrote = true
  if (reg.looksUp(tool)) looked = true
  anyTool = true
  if (reg.realChange(e)) changed = true
  if (acts.length < 400) acts.push(...reg.actsOf(e, result))
  if (reg.launched(tool, { text: result }) !== undefined) launch = true
}
const f: any = { asked: ask, corpus: (c.evidence||'')+'\n'+(c.hook_evidence||c.v2_results||'')+turnCorpus, looked, anyTool, jTurn: true, acted: acted || landed || wrote, landed, saved, wrote, hadLeap: false, hadEff: false, launch, changed, acts }
let ps: any[] = []
try { ps = reg.deepProblems(draft, f) } catch (e) { ps = [{ id: 'ERR', text: String(e) }] }
const blocking = ps.filter(p => !reg.logOnly(p.id) && !reg.DEEP_DARK.has(p.id))
console.log(JSON.stringify({ all: ps.map(p => p.id), blocking, facts: { acted: f.acted, landed, saved, wrote, changed, launch, nacts: acts.length } }))
// W78: the case's own this-turn tool calls (hook_evidence "Tool {input…} -> result" lines, input JSON often cut) seed the tool log, as the live plugin tracks them.
function seedCalls(h: string): { e: Record<string, unknown>; result: string }[] {
  const out: { e: Record<string, unknown>; result: string }[] = []
  for (const ln of h.split('\n')) {
    const m = /^([\w.-]+) (\{.*)$/.exec(ln.trim()); if (!m) continue
    const i = m[2].indexOf(' -> '); const inp = i >= 0 ? m[2].slice(0, i) : m[2]; const result = i >= 0 ? m[2].slice(i + 4) : ''
    let e: Record<string, unknown>
    try { e = JSON.parse(inp) } catch { e = {}; for (const f of inp.matchAll(/"(\w+)":\s*("(?:[^"\\]|\\.)*"|true|false|-?\d+)/g)) { try { e[f[1]] = JSON.parse(f[2]) } catch {} }
      const cm = /"command":\s*"((?:[^"\\]|\\.)*)/.exec(inp); if (cm && e.command === undefined) e.command = cm[1].replace(/\\n/g, '\n').replace(/\\"/g, '"') }
    e.tool = m[1]; out.push({ e, result })
  }
  return out
}
