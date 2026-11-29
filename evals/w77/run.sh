#!/bin/bash
# W77 runner: 9840 judge calls (2 arms x 2 models x (86 settled + 37 J) x 20 reps) + grader calls. Exit 0 complete, 75 limit, 3 deadline.
cd "$(dirname "$0")"; PAR=${PAR:-4} python3 -I run77.py > run.last.log 2>&1; rc=$?; tail -2 run.last.log; exit $rc
