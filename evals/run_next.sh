#!/bin/bash
# Resumable experiment runner for the `evals` branch. One command from the repo root of a fresh clone:
#   git checkout evals && evals/run_next.sh [budget_minutes=50]
# Picks the first "- [ ]" item in evals/queue.md, runs it until it finishes, hits a usage limit, or the budget ends;
# commits results + caches to `evals` and pushes. When an item finishes: runs its analyzer, appends one line to
# evals/progress.md, marks the item "- [x]", commits, pushes, and moves on to the next item while budget remains.
# Last stdout line is always "RESULT: ..." ; it contains "GATE PASS" only when an analyzer printed a gate PASS.
# Limits: <=4 concurrent claude -p (each item's own cap); 0-token / "hit your ... limit" / 429 replies stop the item, never cached.
set -u
EV=$(cd "$(dirname "$0")" && pwd); ROOT=$(dirname "$EV"); cd "$ROOT"
BUDGET=${1:-50}; START=$(date +%s); export DEADLINE=$((START + BUDGET*60))
log(){ echo "[run_next $(date -u +%H:%M:%S)Z] $*"; }
fin(){ echo "RESULT: $*"; exit 0; }
[ "$(git rev-parse --abbrev-ref HEAD)" = evals ] || { git checkout -q evals || fin "error: cannot check out branch evals"; }
git config user.name >/dev/null || git config user.name "evals-runner"
git config user.email >/dev/null || git config user.email "evals-runner@users.noreply.github.com"
command -v claude >/dev/null || fin "error: claude CLI not on PATH"
need_bun(){ command -v bun >/dev/null && return 0
  export PATH="$HOME/.bun/bin:$PATH"; command -v bun >/dev/null && return 0
  log "installing bun"; (curl -fsSL https://bun.sh/install | bash) >/dev/null 2>&1 || npm install -g bun >/dev/null 2>&1
  export PATH="$HOME/.bun/bin:$PATH"; command -v bun >/dev/null; }
push(){ for i in 1 2 3; do git push -q origin HEAD:evals 2>/dev/null && return 0
  git pull -q --rebase origin evals 2>/dev/null || { git rebase --abort 2>/dev/null; log "push: rebase conflict"; return 1; }; done; return 1; }
commit(){ git add -A evals; git diff --cached --quiet && return 0
  git commit -q -m "evals: $1" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" && push || log "push failed (commit kept locally)"; }
git pull -q --rebase origin evals 2>/dev/null || true
SUMMARY=""; PASSES=""
while :; do
  LINE=$(grep -m1 -n '^- \[ \] ' evals/queue.md) || { SUMMARY="${SUMMARY}queue empty; "; break; }
  N=${LINE%%:*}; ITEM=${LINE#*:}
  ID=$(echo "$ITEM" | sed -E 's/^- \[ \] ([^ |]+).*/\1/')
  RUN=$(echo "$ITEM" | sed -nE 's/.*\| run: ([^|]+) \|.*/\1/p' | xargs)
  AN=$(echo "$ITEM" | sed -nE 's/.*\| analyze: ([^|]+) \|.*/\1/p' | xargs)
  NEEDS=$(echo "$ITEM" | sed -nE 's/.*\| needs: ([^|]+) \|.*/\1/p' | xargs)
  [ -n "$RUN" ] || fin "error: queue line $N has no '| run: ... |'"
  LEFT=$(( DEADLINE - $(date +%s) )); [ $LEFT -gt 30 ] || { SUMMARY="${SUMMARY}budget used; "; break; }
  case " $NEEDS " in *" bun "*) need_bun || fin "error: $ID needs bun and it could not be installed";; esac
  log "item $ID: $RUN (budget left ${LEFT}s)"
  timeout -k 30 $((LEFT + 300)) bash -c "cd evals && $RUN"; RC=$?
  case $RC in
    0)  log "$ID complete; analyzing"
        OUT=$(cd evals && timeout 600 bash -c "$AN" 2>&1); echo "$OUT" | tail -30
        R=$(echo "$OUT" | grep -m1 '^RESULT:' | sed 's/^RESULT: //'); [ -n "$R" ] || R="analyzer printed no RESULT line"
        echo "$(TZ=Asia/Singapore date '+%Y-%m-%d %H:%M') SGT $ID (cloud evals runner): $R" >> evals/progress.md
        sed -i "${N}s/^- \[ \] /- [x] /" evals/queue.md
        commit "$ID done: $R"
        case "$R" in *"gate PASS"*) PASSES="${PASSES}$ID: $R; ";; esac
        SUMMARY="${SUMMARY}$ID done ($R); " ;;
    75) commit "$ID partial (usage limit)"; SUMMARY="${SUMMARY}$ID stopped at usage limit, resumes next firing; "; break ;;
    *)  commit "$ID partial (rc=$RC)"; SUMMARY="${SUMMARY}$ID partial rc=$RC (budget/incomplete), resumes next firing; "; break ;;
  esac
done
SZ=$(du -sh --apparent-size evals | cut -f1); [ $(du -sm --apparent-size evals | cut -f1) -gt 45 ] && SUMMARY="${SUMMARY}WARNING evals/ is $SZ (>45 MB); "
HEAD=$(git rev-parse --short HEAD); PUSHED=$(git rev-parse --short origin/evals 2>/dev/null)
[ "$HEAD" = "$PUSHED" ] || SUMMARY="${SUMMARY}WARNING HEAD $HEAD not pushed (origin/evals $PUSHED); "
if [ -n "$PASSES" ]; then fin "GATE PASS — ${PASSES}| ${SUMMARY}commit $HEAD, size $SZ"; fi
fin "${SUMMARY}commit $HEAD, size $SZ"
