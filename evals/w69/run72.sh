#!/bin/bash
# usage: run72.sh base|c2 ; resumable
cd ../w69
I=../rules/H-instr.txt; X="--rules ../rules/w67b.txt --par 3"
[ "$1" = c2 ] && X="$X --judge c2"
for s in A B; do C=cases.jsonl; [ $s = B ] && C=cases-hold12.jsonl
python3 -I loop.py --name w72-$1-$s --instr-file $I $X --cases $C --reps 20 >> results/w72-$1-$s.log 2>&1; done
