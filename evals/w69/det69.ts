const reg = await import(process.env.REG as string)
const inp = JSON.parse(require('fs').readFileSync(0, 'utf8'))
const { draft, c } = inp
const ask = c.ask ?? ''
const anyTool = !!(c.hook_evidence || c.v2_results)
const f: any = { asked: ask, corpus: (c.evidence||'')+'\n'+(c.hook_evidence||c.v2_results||''), looked: anyTool, anyTool, jTurn: true, acted: !!c.acted, landed: false, saved: false, wrote: false, hadLeap: false, hadEff: false, launch: false, changed: false, acts: [] }
let ps: any[] = []
try { ps = reg.deepProblems(draft, f) } catch (e) { ps = [{ id: 'ERR', text: String(e) }] }
// live ruleFirst filter: blocking = not logOnly and not DEEP_DARK
const blocking = ps.filter(p => !reg.logOnly(p.id) && !reg.DEEP_DARK.has(p.id))
console.log(JSON.stringify({ all: ps.map(p => p.id), blocking }))
