#!/bin/bash
# W82 runner (portable go82.sh): drafter self-check before submit, retry-loop replay. Arms base (done at upload) | sc (--selfcheck)
# x sets A (cases.jsonl, 19 cases) / B (cases-hold12.jsonl, 12), 20 reps, cap 4, opus drafter, C2 judge, rules/w67b.txt,
# instr rules/H-instr.txt, --seed, dispatch-guard 0.6.55 hooks (plugin/hooks-0.6.55/register.ts).
# Resumable: finished jobs are read from results/w82-<arm>-<set>.*.json.gz. sc A and sc B run side by side; slots/ (flock) caps
# concurrent claude -p at 4 across both. Exit 0 = all complete; 75 = usage limit; 3 = deadline (DEADLINE env) or incomplete.
# Logs: results/*.<side>.last.log, results/limit.<side>.log (per side, so the two sides never edit one file).
# Env: PAR (jobs in flight per set, default 2), W82_SIDE (results file suffix, default cloud), W82_REVERSE=1 (back to front).
cd "$(dirname "$0")"; mkdir -p slots results
X="--instr-file ../rules/H-instr.txt --rules ../rules/w67b.txt --judge c2 --seed --reg ../plugin/hooks-0.6.55/register.ts --par ${PAR:-2} --slots 4 --reps 20"
run(){ C=cases.jsonl; [ $2 = B ] && C=cases-hold12.jsonl; S=; [ $1 = sc ] && S=--selfcheck
  python3 -I loop82.py --name w82-$1-$2 $S $X --cases $C > results/w82-$1-$2.${W82_SIDE:-cloud}.last.log 2>&1; rc=$?; tail -1 results/w82-$1-$2.${W82_SIDE:-cloud}.last.log; return $rc; }
run base A; a=$?; run base B; b=$?
[ $a -eq 0 ] && [ $b -eq 0 ] || { echo "base arm incomplete (rc $a/$b)"; [ $a -eq 75 ] || [ $b -eq 75 ] && exit 75; exit 3; }
run sc A & PA=$!; run sc B & PB=$!; wait $PA; a=$?; wait $PB; b=$?
[ $a -eq 0 ] && [ $b -eq 0 ] && exit 0
[ $a -eq 75 ] || [ $b -eq 75 ] && exit 75
exit 3
