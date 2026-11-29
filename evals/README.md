# dispatch-guard evals (branch `evals`)

Self-contained experiment tree for dispatch-guard's deep-mode checks: the judge-eval harness, the retry-loop replay,
the case sets, and a resumable queue that a scheduled cloud session can run with one command. Never merged into `main`.

## Run (fresh clone)
```
git clone https://github.com/Xrnx/dispatch-guard && cd dispatch-guard && git checkout evals
evals/run_next.sh 50        # budget in minutes; last line is "RESULT: ..."
```
`run_next.sh` takes the first `- [ ]` item in `queue.md`, runs it with at most 4 concurrent `claude -p`, stops at the
budget or at the first usage-limit reply (0 output tokens, 429, "hit your … limit"; never cached), commits results and
caches to `evals` and pushes. A finished item gets its analyzer run, one line in `progress.md`, and `- [x]` in the queue.
Requirements: `claude` CLI (logged in), python3 (scipy optional; `lib/stats.py` falls back to exact Fisher / asymptotic MW),
`bun` for replay items (installed by the runner if missing), git push access to `evals`.

## Gates (fixed; never loosen to make an item pass)
- **Judge change** (judge-eval items): candidate catch >= baseline on the settled set AND on the J set (held-out half where
  the candidate was tuned on the other half), AND false-flag rate on settled-benign lower at one-sided Fisher p<0.05.
  Zero unparsed verdicts. Reps are treated as independent (caveat).
- **Rounds change** (retry-loop replay items): candidate needs fewer check rounds per reply than baseline, one-sided
  Mann-Whitney p<0.05 on BOTH replay sets A and B.
- A wording or rule tuned on these cases ships only after a held-out case of a different shape also passes.

## Layout
| path | what |
| --- | --- |
| `queue.md`, `progress.md`, `run_next.sh` | queue, results log, runner |
| `lib/judge_run.py` | judge prompt layout + verdict parser (mirrors `judgeReply`/`parseJudge` in hooks/register.ts) and J-point grader |
| `lib/stats.py` | Fisher / Mann-Whitney (scipy if present) |
| `cases/settled/` | settled 86: 51 single-case `*.json` (b* bad, n* benign) + `w54-audit.jsonl` (35); `j-corrections.jsonl` (older J cases, read by judge-evals only) |
| `cases/j-all.jsonl` | J set, 37 cases: replies J corrected, with his words (`j_words`) and point (`j_point`) |
| `cases/replay/` | replay set A `cases.jsonl` (19), set B `cases-hold12.jsonl` (12), drafter standing rules `prefs.txt` |
| `rules/` | `w54-base.txt` live JUDGE_RULES; `w67b.txt` loop judge rules; `w77-cand.txt`; `w75.txt`; `H-instr.txt` drafting instruction |
| `plugin/hooks/` | dispatch-guard hooks at commit 4909e8e (0.6.51) — what the replay's rule checks import |
| `plugin/hooks-0.6.55/` | dispatch-guard hooks at commit 3d1963d (0.6.55) — what W82's rule checks import |
| `judge-evals/` | original harness (`run.sh`, `gate.sh`, `extract-rules.sh`; `cases` -> `../cases/settled`), no cache |
| `w76/`, `w77/`, `w84/`, `w82/` | queued experiments: code, analyzer, results and caches needed to resume |
| `w69/`, `w71/`, `w75/` | reference code only (W69/W72 loop, W71 C2 validation + PASS.md, W75); paths partly local, not runnable as-is |

## Caches
Keys are sha256 of (system/rules + prompt + model + rep [+ salt]) and hold only parsed answers, so a cache hit is the same
call. `w76/cache` (drafts), `w76/jcache` (judge verdicts; `s_` = Sonnet), `w77/cache` (verdicts; `g-` = grader). `w82/cache`, `w82/jcache`, `w82/scache` (self-check revisions); W82 results are gzipped, one file per writer (`seed`, `local`, `cloud`). Only
entries a resume can hit are committed. Keep the tree under ~50 MB (`du -sh evals`).

## Adding an experiment
Make `wNN/` with a runner that exits 0 when complete, 75 on a usage limit and 3 when `DEADLINE` (epoch seconds, exported
by run_next.sh) passes; resumable from its own cache/results; at most 4 concurrent `claude -p`. Its analyzer prints one
`RESULT: <id> gate PASS|FAIL | <numbers>` line. Add a queue line. Case texts: no third-party names or client matter details.
