# Deploy a vibe issue — guide

Summary: For work you want done now, live, with one agent beside you. You build first. When you are happy, one command turns the finished branch into an Issue, a brief and a reviewed pull request.
Parent: Guides
Badges: Vibe issue · Principal

## Before you start

- You are a named Principal: your GitHub login is in `principals` in `vinaya.config.json` on the default branch.
- You know roughly what you want. You do not need a plan, an Issue or a fixed scope.

A vibe issue fits a hotfix, a screen you test as you go, or a refactor you steer by eye.

## Steps

```steps
### Work with one agent, live
Open a session with Claude Code or Codex on a branch of its own. You drive, the agent edits, you test as you go. Change direction whenever you like.

### Commit and push
Commit and push as usual. Ring 0 runs on your machine, as for any task. To list every fast failure at once, run `vinaya vibe check`.

### Ship it
Run `vinaya vibe ship --agent claude` (or `codex`) from the committed branch. A Planner writes a light Issue from the finished change. The command shows you the Issue and stops.

### Approve it
Run the `vinaya vibe ship --approve <fingerprint>` command it printed. Vinaya publishes the Issue, freezes the brief, opens the pull request and runs both reviewers.

### Fix what the reviewers find
If a reviewer asks for changes, you see the findings and nothing is posted. Fix them with the agent, commit, and run `vinaya vibe ship --agent claude` again. It brings the open pull request up to date and reviews it.

### Merge
Merge when the required checks are green and both verdicts are on the newest commit. If the repository turns `vibeAutoMerge` on, the ship waits for the checks and merges for you.
```

```callout-note
Review is never skipped. A vibe issue can be a hotfix, and a hotfix needs review most.
```

## What you get

- One pull request, merged by you (or by the ship with `vibeAutoMerge` on), through the same gates as everything else.
- The same Log: the session is recorded, linked to its Issue and pull request, and marked as vibe work.

## What's next

```cards
- [Vibe issue](/docs/process/executing/vibe-issue) The full definition
- [Gates](/docs/process/gates) What runs on every commit and pull request
```

## The whole process

Every flow on one diagram, from product work to merge and back.

```whole-diagram
```
