# Use Vinaya in a project you already have

Summary: Add Vinaya to a project with its own code, hooks and CI, then build a first change from a document. A person or a coding agent can follow this page from top to bottom.
Parent: Start
Badges: Needs · Install · Branch rule · First build · Remove

## Before you start

You need all of these. Run each command and check that it answers.

| Need | Check |
| --- | --- |
| Node 22.13 or later | `node --version` |
| Bun 1.4.0 or later | `bun --version` |
| Git | `git --version` |
| GitHub CLI, signed in | `gh auth status` |
| Claude Code or Codex, signed in | `claude auth status` or `codex login status` |

You can install Vinaya in a project in any language. A `package.json` is not needed. An npm lockfile is fine, and TypeScript is not needed.

The coding agent can download packages from the npm registry. It cannot reach a package server for another language, such as Rust, Python, Go or Java, until you add it: see "If your project uses another package server" below. Without that, the task uses the tools and packages already on your computer.

Installation and making a commit were tried in a Python project without a `package.json`. The commit ran the installed hooks with a stand-in for the Vinaya command. A whole task in a project without a `package.json` has not yet been tried.

The project needs a repository on GitHub, and you need to be able to change its settings.

```callout-note
If you are a coding agent: stop and ask the person before you change repository settings, approve a plan or merge. Never sign in for them.
```

## What install adds and what it leaves alone

| In your project | What happens |
| --- | --- |
| Your git hooks, husky included | Kept. Vinaya adds its own marked block to them |
| Your `AGENTS.md` and `CLAUDE.md` | Not changed. `init` prints `REFUSE` for each, and you add one line yourself |
| Your CI workflows | Not changed. Vinaya adds its own `vinaya-*.yml` files beside them |
| Agent settings and hooks | Kept. Vinaya merges its entries in |
| Your code | Not touched |

It also adds `vinaya.config.json`, a `.vinaya/` folder and the instructions your agents read.

## Install

Work on a branch, from an up to date default branch with no uncommitted changes.

````steps
### Install the command
```bash
npm install -g @attalabs/vinaya
```

### See what would change
```bash
vinaya init --dry-run
```

Nothing is written.

### Make a branch and install
```bash
git switch -c chore/install-vinaya
vinaya init
```

`init` shows the changes and asks before it writes.

### Point your agents at Vinaya
If the project already had an `AGENTS.md`, add these lines to it:

```text
This repository is governed by Vinaya.
Run `vinaya doctrine` and read the file it prints first.
```

If it already had a `CLAUDE.md`, add this line to that file:

```text
@AGENTS.md
```

Then keep the folder the agents work in out of git:

```bash
echo '.worktrees/' >> .gitignore
```

### Name who may approve
In `vinaya.config.json`, set `principals` to the GitHub logins of the people who approve plans and make rulings:

```json
"principals": ["your-github-login"]
```

It is read from the default branch, so it has to be in the pull request that installs Vinaya.

### Commit, open the pull request, merge
`vinaya init` ends by printing a `git add` line that names each file it wrote. Run that line, and `git add .gitignore`. Then:

```bash
git commit -m "Chore: Install vinaya"
git push -u origin HEAD
gh pr create --title "Chore: Install vinaya" --body "Installs Vinaya."
gh pr merge --squash
```

Every commit message is `Type: Description`, such as `Fix: Keep the total`, unless you declare your own format (below). Merge this pull request before you add the branch rule.
````

## If your project has its own commit format

A project whose own hook accepts only another format, such as `chore: update the lockfile`, declares it in `vinaya.config.json` under `commits`, before the first commit:

```json
"commits": {
  "pattern": "^(feat|fix|chore|docs)(\\([a-z0-9-]+\\))?: .+",
  "template": "chore: {summary}"
}
```

`pattern` is a regular expression for the first line of a commit message. `template` is a line holding `{summary}` once, which Vinaya uses to write its own commits, so what it makes has to match the pattern and stay within 72 characters. Vinaya's hook and the coding agent then follow your format instead of `Type: Description`, and the commit that installs Vinaya is yours to write in it. Titles of Issues and pull requests keep Vinaya's format.

## If your project uses another package server

List each server's exact host name in `vinaya.config.json` under `agentPackageServers`. Write only the name: no wildcard, scheme, port, path or user name, no IP address and no local name. Each of those is refused.

```json
"agentPackageServers": ["pypi.org", "files.pythonhosted.org"]
```

Vinaya reads the list from your default branch, so merge it there before you start a task. The agent that writes code can then download from these servers, with Claude Code or Codex. The reviewers cannot.

```callout-note
A listed server can also receive what an agent can read, including your code and any password a package tool saved in your home folder, such as in `~/.m2/settings.xml`, `~/.gradle/gradle.properties`, `~/.pypirc` or `pip.conf`. List only servers you trust with that.
```

| For | Add these hosts |
| --- | --- |
| Python, from PyPI (both) | `pypi.org`, `files.pythonhosted.org` |
| Java dependencies, from Maven Central | `repo.maven.apache.org` |
| The Gradle wrapper | `services.gradle.org`, `github.com`, `release-assets.githubusercontent.com` |
| A plugin from the Gradle plugin server | `plugins.gradle.org`, `plugins-artifacts.gradle.org` |

On macOS with Claude Code, a new `pip` cannot check certificates the way it normally does. When `pypi.org` is listed, Vinaya sets `PIP_USE_DEPRECATED=legacy-certs` for the agent, and `pip` checks them against its own list. It does so only if both the `pip` of `python3` and the `pip` of a new virtual environment know the setting. Two cases need a change to the command:

- An older `pip`, such as one in a virtual environment you made earlier, stops with `invalid choice: 'legacy-certs'`. Put `unset PIP_USE_DEPRECATED` in the same command: `unset PIP_USE_DEPRECATED; .venv/bin/pip install six`.
- If the setting was not added because your Python makes virtual environments with an older `pip`, a newer `pip` fails with `OSStatus -26276`. Put `PIP_USE_DEPRECATED=legacy-certs` in front of the same command.

For Java, three limits apply:

- Maven works with Claude Code from version 3.9 on. Neither Maven nor Gradle works on Codex yet.
- On macOS, Gradle also needs `"agentLocalPorts": true`, because it opens a port of its own on your computer before it does anything. That key opens every local port of your computer to the agent, not only Gradle's: through a proxy, a database or a development server running there, the agent may reach what its list refuses. Turn it on only if you accept that.
- A package server that asks for a password is not supported.
- Maven does not work when the folder Vinaya runs a task in has a space in its path, such as a `runtimeDir` with one.

What `pip`, Maven and Gradle download during a task stays in a folder of that task.

## Choose the Java of a task run

A task run uses the Java that `JAVA_HOME` names. Set it in the terminal that starts the task or the batch, before you start it:

```bash
export JAVA_HOME=/path/to/your/jdk
```

A run that is already going keeps the value it started with. After you change it, start the task or the batch again from that terminal.

The agents, the commit with your commit hooks, the push with its pre-push hook, the tests and the Test plan commands receive that value. When `JAVA_HOME` is not set, they receive none, and each tool picks a Java its own way. Putting a version first on `PATH` may not be enough: the `mvn` that Homebrew installs takes its own newest Java when `JAVA_HOME` is missing.

A check you added in `vinaya.config.json` receives only what it declares, also when a commit hook runs it. For a check that runs Java, add `JAVA_HOME` to its `env` entry:

```json
"checks": {
  "team/java-format": { "run": "./scripts/check-format.sh", "scope": "diff", "env": { "JAVA_HOME": true } }
}
```

## The branch rule depends on your repository

A branch rule makes GitHub refuse a merge until the checks and the review have passed. Which case is yours?

| Your repository | Branch rule |
| --- | --- |
| Private, GitHub Free | Not available. Skip the next command and read what changes below |
| Private, a paid plan | Available. Run the command below |
| Public | Available. Allow the review check first, as below |

GitHub offers protected branches for private repositories on its [paid plans](https://docs.github.com/en/get-started/learning-about-github/githubs-plans).

### Private on GitHub Free: what changes

- The hooks still check each commit and push, and the checks and both reviews still run on each pull request.
- While a task is built, Vinaya's loop waits for every check to finish.
- Nothing stops a person: GitHub lets anyone with write access merge a red pull request or push to the default branch. Look at the pull request's checks before you merge.
- Without a rule GitHub marks no check as required, so Vinaya's merge step waits until everything reported on the pull request has finished and passed. It does not wait for an unfinished run of a workflow you list as advisory in `prePush.advisoryWorkflows`.
- Automatic merging, the `factoryMode` key, is off by default: Vinaya then says a task is ready to merge and you merge it yourself.
- At its end, `vinaya vibe ship` reports every check on the pushed commit when none is required.
- `vinaya doctor` says that branch protection could not be checked on your plan.

### Set the rule

This command is for a repository where one account opens and merges the pull requests:

```bash
gh api -X PUT repos/{owner}/{repo}/branches/main/protection --input - <<'JSON'
{
  "required_status_checks": { "strict": false, "contexts": ["vinaya check --all --diff-only", "vinaya review gate"] },
  "required_pull_request_reviews": { "required_approving_review_count": 0 },
  "enforce_admins": true,
  "restrictions": null
}
JSON
```

It replaces any protection your default branch already has, so add your own required checks to `contexts` first. If your default branch is not `main`, change the name in the address.

### Public repositories: allow the review check

```callout-note
GitHub restricts the `pull_request_target` event on public repositories by default. Vinaya's `vinaya review gate` and body checks run on that event. Where it is blocked, their runs end with `Startup failure`, the review gate never reports and, with the branch rule on, nothing can merge.
```

[GitHub's guidance on this event](https://docs.github.com/en/actions/reference/security/securely-using-pull_request_target) says that the owner can allow it with a rule under the repository's **Settings**, **Actions**, **Policies**, and that private and internal repositories are not affected. It is a security setting, so a person decides it.

## Bring in your own changes

With the branch rule on, a pull request that Vinaya did not review cannot pass `vinaya review gate`. So do not open one by hand for your own change. Commit it on a branch, then run:

```bash
vinaya vibe ship --agent claude
```

It drafts a short Issue for your change, prints a fingerprint and waits for your approval. Run the approve command it printed: it opens the pull request and runs both reviewers. See [Vibe issue](/docs/process/guides/vibe-issue). The other way is for a person to add the `vinaya/waiver:review` label, which merges without a review.

## Check the install

```bash
vinaya doctor
```

It reports what is missing and changes nothing.

## Build your first change

Write the change down in a short text file: the problem, what should happen and how you will know it works. Start small.

````steps
### Plan it
From an up to date default branch:

```bash
vinaya build docs/my-change.md --agent claude
```

Use `--agent codex` for Codex. The command plans the tasks, has the plan reviewed, prints the plan with its fingerprint and stops. It takes several minutes.

### Read the plan and approve it
A person reads the tasks and what was left out, then runs the command it printed:

```bash
vinaya build --approve <fingerprint>
```

This publishes each task as a GitHub Issue and builds them one at a time in the background.

### Follow it
```bash
vinaya batch status <tranche>
```

The tranche is named after your file: `my-change.md` becomes `my-change-v1`.
````

See [From a document](/docs/process/guides/from-a-document) for every case where the command refuses.

## When it stops

A task stops when it needs a person. `vinaya batch status` says which task, who has to act and why. The message on the pull request, or in the terminal when there is no pull request yet, names the command that answers it. See [Pauses and rulings](/docs/process/executing/pauses-and-rulings).

## Remove it

```bash
vinaya eject --dry-run
vinaya eject
```

`eject` removes what `init` installed and keeps your own files and blocks. It lists the labels for you to delete by hand. Commit the result through a pull request, and remove the branch rule if you set one, or its two checks will never report.

## What's next

```cards
- [Harness setup](/docs/start/get-started) Install, upgrade, check and remove
- [From a document](/docs/process/guides/from-a-document) The whole path from a document to a batch
- [Configuration](/docs/features/configuration) The one file that sets what runs
- [Gates](/docs/process/gates) The checks every commit, push and pull request runs
```
