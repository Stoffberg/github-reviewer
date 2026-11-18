#!/bin/zsh
set -euo pipefail

cd /Users/me/Code/workspace/tools/github-reviewer || exit 78
export HOME="/Users/me"
export PATH="/Users/me/.local/bin:/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
export WORKSPACE_DIR="${WORKSPACE_DIR:-/Users/me/Code/workspace}"
export GITHUB_OWNER="${GITHUB_OWNER:-example-org}"
export GITHUB_REPOS="${GITHUB_REPOS:-web,infra,tools}"
export GITHUB_REVIEWER="${GITHUB_REVIEWER:-my-github-login}"
export GITHUB_REVIEW_AUTHORS="${GITHUB_REVIEW_AUTHORS:-my-github-login,teammate-one,teammate-two,teammate-three,teammate-four,teammate-five,teammate-six,teammate-seven,teammate-eight,teammate-eleven}"
export GITHUB_REVIEW_INCLUDE_DRAFTS="${GITHUB_REVIEW_INCLUDE_DRAFTS:-true}"
export GITHUB_REVIEW_EXCLUDED_PRS="${GITHUB_REVIEW_EXCLUDED_PRS:-web#3893}"
export REPO_ROOT="${REPO_ROOT:-/Users/me/Code/workspace}"
export CODEX_WORKTREE_ROOT="${CODEX_WORKTREE_ROOT:-/Users/me/Code/workspace/.worktrees/github-reviewer}"
export REPO_PATH_WEB="${REPO_PATH_WEB:-/Users/me/Code/workspace/web}"
export REPO_PATH_TOOLS="${REPO_PATH_TOOLS:-/Users/me/Code/workspace/.worktrees/github-reviewer/tools}"
export GITHUB_REVIEW_PROFILE="${GITHUB_REVIEW_PROFILE:-blockers}"
export MAX_CONCURRENT_REVIEWS="${MAX_CONCURRENT_REVIEWS:-3}"
export CODEX_MODEL="${CODEX_MODEL:-gpt-6.2-sol}"
export CODEX_REASONING_EFFORT="${CODEX_REASONING_EFFORT:-high}"
export CODEX_SERVICE_TIER="${CODEX_SERVICE_TIER:-default}"
STATE_DIR="$WORKSPACE_DIR/tools/github-reviewer/.state"
PID_FILE="$STATE_DIR/github-reviewer.pid"

mkdir -p "$CODEX_WORKTREE_ROOT" "$STATE_DIR/logs"

echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) preparing github reviewer"

echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) starting github reviewer"
/opt/homebrew/bin/node /Users/me/Code/workspace/tools/github-reviewer/src/main.ts &
reviewer_pid=$!
echo "$reviewer_pid" > "$PID_FILE"

cleanup() {
  rm -f "$PID_FILE"
}

trap 'kill "$reviewer_pid" 2>/dev/null || true; cleanup' INT TERM
trap cleanup EXIT

wait "$reviewer_pid"
