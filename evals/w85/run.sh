#!/bin/bash
# W85 runner: 4920 fresh judge calls (2nd Haiku + 2nd Sonnet x (86 settled + 37 J) x 20 reps; first Haiku/Sonnet read from W77 cache) + grader calls. Exit 0 complete, 75 limit, 3 deadline.
cd "$(dirname "$0")"; PAR=${PAR:-4} python3 -I run85.py > run.last.log 2>&1; rc=$?; tail -2 run.last.log; exit $rc
