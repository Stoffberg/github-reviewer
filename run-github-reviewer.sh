#!/bin/zsh
set -euo pipefail

reviewer_dir="${GITHUB_REVIEWER_DIR:-${0:A:h}}"
env_file="$HOME/.config/github-reviewer/reviewer.env"
state_dir="$reviewer_dir/.state"
pid_file="$state_dir/github-reviewer.pid"

if [[ ! -f "$env_file" ]]; then
  print -r -- "missing $env_file; copy reviewer.env.example there and fill it in" >&2
  exit 78
fi

export PATH="$HOME/.local/bin:/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
source "$env_file"

mkdir -p "$state_dir/logs"

while ! /usr/bin/dig +short api.github.com >/dev/null 2>&1; do
  echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) waiting for GitHub DNS"
  sleep 30
done

cd "$reviewer_dir"
echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) starting github reviewer"
node "$reviewer_dir/src/main.ts" "$@" &
reviewer_pid=$!
echo "$reviewer_pid" > "$pid_file"

cleanup() {
  rm -f "$pid_file"
}

trap 'kill "$reviewer_pid" 2>/dev/null || true; cleanup; exit 143' INT TERM
trap cleanup EXIT

wait "$reviewer_pid"
