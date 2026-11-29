#!/bin/bash
# W84 runner: 9840 judge calls (2 arms x 2 models x (86 settled + 37 J) x 20 reps; base arm read from W77's cache) + grader calls. Exit 0 complete, 75 limit, 3 deadline.
cd "$(dirname "$0")"; PAR=${PAR:-4} python3 -I run84.py > run.last.log 2>&1; rc=$?; tail -2 run.last.log; exit $rc
