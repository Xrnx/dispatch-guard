#!/bin/bash
# W75 resumable runner: fix arm (specific c/e feedback) on sets A and B + settled catch guard. <=4 claude -p via slots/.
cd ../w75
I=../rules/H-instr.txt
python3 -I loop75.py --name w75-fix-A --instr-file $I --rules rules-w75.txt --judge c2 --par 2 --cases cases.jsonl --reps 20 >> results/w75-fix-A.log 2>&1 &
python3 -I loop75.py --name w75-fix-B --instr-file $I --rules rules-w75.txt --judge c2 --par 2 --cases cases-hold12.jsonl --reps 20 >> results/w75-fix-B.log 2>&1 &
PAR=1 python3 -I settled75.py 20 >> results/settled.log 2>&1 &
wait
