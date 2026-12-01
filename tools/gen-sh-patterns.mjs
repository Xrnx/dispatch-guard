// Build-time helper: dumps the bundled rule-pack patterns/numbers/messages that the settings-hook port uses into hooks/sh/patterns.json.
// Run: node --experimental-strip-types tools/gen-sh-patterns.mjs   (reads hooks/rulepack.ts, writes hooks/sh/patterns.json)
import { writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const { BUNDLED } = await import(join(root, 'hooks/rulepack.ts'))
const IDS = ['running-proof', 'idle-guard', 'miss-landing', 'parked-fix', 'offer-guard', 'verify-proof', 'promise-proof', 'unsaved-promise', 'answer-first', 'eta-proof', 'unbacked-absolute', 'open-question', 'dangling-ref', 'closure-line', 'claim-ahead', 'deep-judge', 'stop-figures', 'stop-dates', 'stop-sources', 'stop-writes']
const out = {}
for (const id of IDS) {
  const d = BUNDLED[id]
  const c = {}
  if (d.patterns) c.patterns = Object.fromEntries(Object.entries(d.patterns).map(([k, v]) => [k, { source: v.source, flags: v.flags.replace(/[gy]/g, '') }]))
  if (d.numbers) c.numbers = { ...d.numbers }
  if (d.messages) c.messages = id === 'deep-judge' ? {} : { ...d.messages }
  out[id] = c
}
writeFileSync(join(root, 'hooks/sh/patterns.json'), JSON.stringify(out, null, 1) + '\n')
console.log('wrote', Object.keys(out).length, 'checks')
