<h1 align="center">github-reviewer</h1>

<p align="center">
  <strong>Reviews team pull requests on your behalf, and only speaks up when something is actually broken.</strong>
</p>

<p align="center">
  <a href="#start-reviewing">Get started</a> ·
  <a href="#everyday-commands">Commands</a> ·
  <a href="#how-a-review-runs">How it works</a> ·
  <a href="#change-what-it-reviews">Configuration</a> ·
  <a href="#recreate-the-whole-setup">Setup sync</a>
</p>

---

## Start reviewing

Clone into the team workspace and install:

```sh
cd ~/Code/workspace/tools
GH_CONFIG_DIR=~/.config/gh-personal gh repo clone Stoffberg/github-reviewer
github-reviewer/setup/sync.sh install
```

That installs dependencies, puts the launchd agent in place and starts it. From then on, request a review from `my-github-login` on any PR and watch it get picked up:

```console
$ tail -f .state/logs/github-reviewer.log
2026-11-18T09:12:03.402Z starting review {"repo":"example-org/web","pr":4469,"trigger":"review_request"}
```

The PR gets a 👀 while the review runs, then 👍 once it's posted.

**Only verified blockers.** Every finding is reproduced in an isolated checkout before it's posted: tests, a disposable Postgres, and a real browser for UI changes. No style nits, no naming debates. Clean PRs get approved.

<details>
<summary>What you need first</summary>

| Tool | Why |
| --- | --- |
| macOS with Node 24+ at `/opt/homebrew/bin/node` | Runs the TypeScript sources directly, no build step |
| `ws` at `~/.local/bin/ws`, signed in as `my-github-login` | Every GitHub and git call a review makes goes through it |
| Codex CLI through mise, with access to `gpt-6.2-sol` | Does the actual reviewing |
| Docker | Disposable databases and services per PR |
| `JIRA_API_TOKEN` in `~/.config/workspace-secrets/ws-remote-secrets.zsh` | Lets reviews read the linked Jira ticket |

The launchd files use absolute paths under `/Users/me`, and the clone must live at `~/Code/workspace/tools/github-reviewer`.

</details>

## Everyday commands

Run these from the repo folder.

| What you want | Command |
| --- | --- |
| Watch it work | `tail -f .state/logs/github-reviewer.log` |
| See the last 30 days | `npm run stats` |
| See the last week | `node src/main.ts --stats 7` |
| Restart after a change | `launchctl kickstart -k gui/$(id -u)/local.github-reviewer` |
| Stop it | `launchctl bootout gui/$(id -u)/local.github-reviewer` |
| Start it again | `launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/local.github-reviewer.plist` |
| Run the tests | `npm test && npm run typecheck` |

```console
$ npm run stats
Reviews: 148 across 82 PRs
Verdicts: {"changes_requested":17,"approved":131}
Duration minutes: median 6.6, p90 10.3, max 20.7
Failures: 0 {}
```

## Poke at it by hand

Only one reviewer runs at a time; it holds a lock in `.state/`. Stop the launchd agent first, then:

```sh
ONCE=1 ./run-github-reviewer.sh                                       # One poll, then exit
ONCE=1 GITHUB_PR=4469 GITHUB_REPOS=web ./run-github-reviewer.sh     # Review one PR now
ONCE=1 GITHUB_REVIEW_DRY_RUN=true ./run-github-reviewer.sh            # Do everything except post
```

A dry run still checks out, tests and browses the PR. It returns what it would have posted instead of posting it. Start the agent again when you're done.

## How a review runs

1. **Find work.** Every minute it looks for open PRs in `example-org` that request `my-github-login`, blocked PRs that got new commits, and approvals that failed to post. Authors must be on the allowlist; your own PRs are skipped.
2. **Check out the exact head.** Each PR gets a detached worktree under `.worktrees/github-reviewer/`, pinned to the commit being reviewed.
3. **Review it for real.** Codex reads the diff, the linked ticket and earlier rounds, then proves each finding: runs tests, spins up Postgres with migrations and seeds, and drives the UI through agent-browser.
4. **Post the verdict.** Approve, or request changes with short inline comments and 2–5 line suggested fixes where one fits. Threads are left open for the author to resolve.
5. **Clean up.** The worktree, processes, containers and temp files named for that PR are removed. The run is recorded for stats and for the next round's context.

Up to three PRs are reviewed in parallel. New commits during a review are pulled in rather than restarting it.

<details>
<summary><strong>When something goes wrong</strong></summary>

Usage limits, expired logins and network trouble pause all reviews with a growing backoff, from 5 minutes up to an hour. You get a macOS notification when it pauses and again when it recovers.

A review that fails on its own gets a 😕 on the PR and retries later. Three failures on the same PR send a notification.

Logs, transcripts and review results live in `.state/` and are pruned after 30 days.

</details>

## Change what it reviews

Defaults live in `launchd/github-reviewer-launcher`. Override any of them there, then restart.

| Setting | Default | What it does |
| --- | --- | --- |
| `GITHUB_REVIEW_AUTHORS` | The team allowlist | Whose PRs get reviewed |
| `GITHUB_REVIEW_EXCLUDED_PRS` | `web#3893` | PRs to leave alone, as `repo#number` |
| `GITHUB_REVIEW_INCLUDE_DRAFTS` | `true` | Review draft PRs too |
| `MAX_CONCURRENT_REVIEWS` | `3` | Parallel reviews, 1 to 3 |
| `CODEX_MODEL` | `gpt-6.2-sol` | Model doing the review |
| `CODEX_REASONING_EFFORT` | `high` | How hard it thinks |
| `GITHUB_REVIEW_NOTIFY` | `true` | macOS notifications |
| `GITHUB_REVIEW_RETENTION_DAYS` | `30` | How long `.state/` keeps artifacts |
| `GITHUB_REVIEW_CONVENTIONS_FILE` | `$REPO_ROOT/review-conventions.md` | Team conventions added to every review prompt |

The review prompt itself is in `src/prompt.ts`. Change the tone, threshold or validation rules there. Team conventions live in `~/Code/workspace/review-conventions.md` and are read on every review, so editing that file needs no restart.

## Recreate the whole setup

The repo lives on the personal `Stoffberg` account, outside `ws`'s team scope, so clone and push it with the `gh-personal` config as shown. It also carries the rest of the team Claude setup, so a new machine is one clone away from working the same way.

| In the repo | Goes to |
| --- | --- |
| `setup/claude/CLAUDE.md` | `~/.claude/CLAUDE.md`, the global instructions |
| `setup/claude/settings.json` | `~/.claude/settings.json` |
| `setup/workspace/CLAUDE.md` | `~/Code/workspace/CLAUDE.md`, the team workspace instructions |
| `setup/workspace/review-conventions.md` | `~/Code/workspace/review-conventions.md`, team conventions the reviewer reads on every review |
| `setup/skills/*` | `~/.claude/skills/`: catchup, council, full-send, full-stop, hill-climb, sol-loop, writing and more |
| `launchd/*` | The reviewer's launcher and launchd agent |
| `setup/bin/pr-wait` | `~/.local/bin/pr-wait`, waits on a PR using the workspace's own login |
| `setup/claude/hooks/check-pr-watch.sh` | `~/.claude_personal/hooks/`, blocks a T3 watch on a PR its account cannot read |

**Changed something locally?** Pull it into the repo and commit:

```sh
setup/sync.sh capture
git add -A && git commit -m "chore: sync setup"
GH_CONFIG_DIR=~/.config/gh-personal git push
```

**On a new machine, or after a reset:**

```sh
setup/sync.sh install
```

Install only replaces files that differ, and backs up anything it replaces to `~/.local/state/github-reviewer-setup/backups/`. Running it twice is safe.

<details>
<summary><strong>Using a different Claude config folder</strong></summary>

Both commands default to `~/.claude` and `~/Code/workspace`. Point them elsewhere with `CLAUDE_CONFIG_DIR` and `WORKSPACE_DIR`:

```sh
CLAUDE_CONFIG_DIR=~/.claude setup/sync.sh install
```

Capture skips `skills/synced`, which Claude manages itself.

</details>
