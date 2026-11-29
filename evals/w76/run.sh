#!/bin/bash
# W76 runner (portable run76.sh): arms base|c2 x sets A (cases.jsonl, 19) / B (cases-hold12.jsonl, 12), 20 reps, cap 4, opus drafter.
# Resumable: results/w76-<arm>-<set>.json (finished jobs skipped). Exit 0 = all four complete; 75 = limit; 3 = deadline/incomplete.
# PAR: loop --par (jobs in flight, default 2); --slots 4 caps concurrent claude -p across processes (c2 judges run 2 per job).
cd "$(dirname "$0")"; mkdir -p slots results
I=../rules/H-instr.txt; X="--rules ../rules/w67b.txt --par ${PAR:-2} --slots ${SLOTS:-4}"
for arm in base c2; do for s in A B; do
  C=cases.jsonl; [ $s = B ] && C=cases-hold12.jsonl; J=""; [ $arm = c2 ] && J="--judge c2"
  python3 -I loop76.py --name w76-$arm-$s --instr-file $I $X $J --cases $C --reps 20 > results/w76-$arm-$s.last.log 2>&1; rc=$?
  tail -1 results/w76-$arm-$s.last.log
  [ $rc -ne 0 ] && exit $rc
done; done
exit 0
