<h1 align="center">github-reviewer</h1>

<p align="center">
  <strong>Reviews your team's pull requests on your behalf, and only speaks up when something is actually broken.</strong>
</p>

<p align="center">
  <a href="#start-reviewing">Get started</a> ·
  <a href="#everyday-commands">Commands</a> ·
  <a href="#how-a-review-runs">How it works</a> ·
  <a href="#change-what-it-reviews">Configuration</a>
</p>

---

## Start reviewing

Clone it into your workspace, the folder that holds the repos you review, then fill in your settings and install the launchd agent:

```sh
cd ~/Code/my-workspace/tools
git clone https://github.com/Stoffberg/github-reviewer.git
cd github-reviewer
mkdir -p ~/.config/github-reviewer
cp reviewer.env.example ~/.config/github-reviewer/reviewer.env    # set your org, repos, login and team
launchd/install.sh
```

That installs dependencies, writes the launchd agent and starts it. From then on, request a review from your login on any PR and watch it get picked up:

```console
$ tail -f .state/logs/github-reviewer.log
2026-11-18T09:12:03.402Z starting review {"repo":"my-org/api","pr":412,"trigger":"review_request"}
```

The PR gets a 👀 while the review runs, then 👍 once it's posted.

**Only verified blockers.** Every finding is reproduced in an isolated checkout before it's posted: tests, a disposable Postgres, and a real browser for UI changes. No style nits, no naming debates. Clean PRs get approved.

<details>
<summary>What you need first</summary>

| Tool | Why |
| --- | --- |
| macOS with Node 24+ on `PATH` | Runs the TypeScript sources directly, no build step |
| `ws` at `~/.local/bin/ws` (or `WS_BIN`), signed in to your workspace's GitHub account | Every GitHub and git call a review makes goes through this workspace-scoped wrapper |
| Codex CLI with access to `gpt-6.2-sol` | Does the actual reviewing |
| Docker | Disposable databases and services per PR |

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
ONCE=1 ./run-github-reviewer.sh                                 # One poll, then exit
ONCE=1 GITHUB_PR=412 GITHUB_REPOS=api ./run-github-reviewer.sh   # Review one PR now
ONCE=1 GITHUB_REVIEW_DRY_RUN=true ./run-github-reviewer.sh      # Do everything except post
```

A dry run still checks out, tests and browses the PR. It returns what it would have posted instead of posting it. Start the agent again when you're done.

## How a review runs

1. **Find work.** Every minute it looks for open PRs in `GITHUB_OWNER` that request `GITHUB_REVIEWER`, blocked PRs that got new commits, and approvals that failed to post. Authors must be on the allowlist; your own PRs are skipped.
2. **Check out the exact head.** Each PR gets a detached worktree under `.worktrees/github-reviewer/` in the workspace, pinned to the commit being reviewed.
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

Settings live in `~/.config/github-reviewer/reviewer.env`, sourced by `run-github-reviewer.sh`. Change it, then restart.

The launchd agent runs a copy of `run-github-reviewer.sh` from `~/.local/bin`, because macOS blocks background shells from reading files under `~/Documents`, `~/Desktop` and `~/Downloads`. Run `launchd/install.sh` again after pulling a change to that script.

| Setting | Default | What it does |
| --- | --- | --- |
| `WORKSPACE_ROOT` | Required | Folder holding the repos; also where worktrees and conventions live |
| `GITHUB_OWNER` | Required | Org or user whose PRs get reviewed |
| `GITHUB_REPOS` | Required | Repos to watch, comma-separated |
| `GITHUB_REVIEWER` | Required | Login the reviews are requested from and posted as |
| `GITHUB_REVIEW_AUTHORS` | Required | Whose PRs get reviewed |
| `REPO_PATH_<REPO>` | `$WORKSPACE_ROOT/<repo>` | Checkout for a repo kept under another folder name, e.g. `REPO_PATH_MY_API` |
| `GITHUB_REVIEW_EXCLUDED_PRS` | None | PRs to leave alone, as `repo#number` |
| `GITHUB_REVIEW_INCLUDE_DRAFTS` | `true` | Review draft PRs too |
| `MAX_CONCURRENT_REVIEWS` | `3` | Parallel reviews, 1 to 3 |
| `CODEX_BIN` | `codex` | Codex CLI to run |
| `CODEX_MODEL` | `gpt-6.2-sol` | Model doing the review |
| `CODEX_REASONING_EFFORT` | `high` | How hard it thinks |
| `GITHUB_REVIEW_NOTIFY` | `true` | macOS notifications |
| `GITHUB_REVIEW_RETENTION_DAYS` | `30` | How long `.state/` keeps artifacts |
| `GITHUB_REVIEW_CONVENTIONS_FILE` | `$WORKSPACE_ROOT/review-conventions.md` | Team conventions added to every review prompt |

`reviewer.env` is a zsh script, so it can source secrets from elsewhere instead of holding them. Everything it exports reaches Codex, which is how a review gets a token for your ticket tracker.

The review prompt itself is in `src/prompt.ts`. Change the tone, threshold or validation rules there. Team conventions are read from the conventions file on every review, so editing it needs no restart.
