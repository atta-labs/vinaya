# 0010. The portal lives in this repository

**Status:** Accepted

**Date:** 2026-10-20

## Context

The Vinaya portal is the public site that presents the harness: its documentation, its roadmap and its release figures. It was built in a separate checkout and reads the harness's own packages for the command and configuration references it renders. Those packages were consumed from the npm registry, so the site showed the last published version of the harness, never the one under review.

The portal is deployed by Vercel, which builds from a repository and a root directory and can skip a build when the push changed nothing the site depends on.

## Decision

We will keep the portal in this repository as the workspace `@vinaya/portal` under `apps/vinaya-portal`, on the root lockfile, taking the harness's packages from the workspace. Changesets ignores it, so it is never versioned or released with the CLI. Turbo caches its production build output.

Vercel builds the branch `site` as the public site and branches under `preview/` as previews, and starts nothing for a push to any other branch, `main` included (`apps/vinaya-portal/vercel.json`). This rests on one setting kept in the Vercel project, not in the repository: its production branch is `site`. That only the publication job writes `site` is not enforced by anything in the repository. Whoever may push a branch can publish what has not been reviewed, until a GitHub ruleset on `site` limits who may write it; such a rule must leave the job able to push.

A job on GitHub alone writes `site`, and only when the site has something new to show. It runs on a push to `main`, once an hour and by hand, one run at a time. It compares the newest commit of `main` with the commit the public site shows, which is Vercel's finished deployment in GitHub's environment `Production`. It publishes when a file the site is built from differs: a visible file (below), a file the site's code imports directly or through others (followed at both commits, as the build resolves them), or the lockfile and build configuration at the root. A merge that changes none of these pushes nothing, so Vercel is asked for nothing. An ignored build does not help here: Vercel's free plan allows 100 deployments a day, and a build the ignored-build script cancels counts as one. When a merge arrives and the job cannot tell what is shown or what the site is built from, it publishes; the hourly run does not for that reason alone.

A publication is a commit of the job's own with the content of `main`'s newest commit and one more file, `apps/vinaya-portal/src/published-commit.txt`, that commit as its parent, and a message that names it. A publication that Vercel refuses, cancels, fails or leaves without an end is tried again by the next merge and by the hourly run until the site shows it. The first failure opens one Issue labelled `site-publish-failed` with the commit, the time and Vercel's or GitHub's words, and the publication that succeeds is noted there. A preview made in place of the public site means the production branch is not `site`, and the Issue says so. No Vercel key exists anywhere: the job holds GitHub's own token only.

A pull request gets a preview from a job on GitHub, only when a file the site visibly draws changes. The job pushes a commit of its own to `preview/<number>`, which is removed once the pull request is closed. That commit has the content of the pull request's newest commit and one more file, `apps/vinaya-portal/src/preview-of-this-commit.txt`, whose text differs for every preview; that commit is its parent and gives it its author. The file exists on the `preview/` branch only and counts as no visible change. The commit is fresh because Vercel ignores, on a `preview/` branch, a commit it already saw on a branch it may not build. It changes a file of the site because Vercel skips a commit which changes nothing of the site, before it asks the ignored-build script. It needs a branch of its own because the branch name is the only thing that tells Vercel to build it. This job too holds GitHub's own token only, runs the default branch's workflow file and code, and gives a pull request from a fork nothing.

A visible file is one below `apps/vinaya-portal/src`, `apps/vinaya-portal/public` or the `src` folder of a package whose screens or texts the site draws, the site's build configuration, or one of the two lists the documentation pages print: the commands (`harness/processes/vinaya-strict/integration/commands.ts`) and the configuration keys (`harness/processes/vinaya-strict/integration/config-reference.ts`). Tests, fixtures (also the sample data under `src/process/fixtures`), scripts and notes for agents are not visible.

Every other harness file is left out by choice, also where a live page shows a sentence or a figure made by it, such as those of Statistics, Findings and Mission Control: these files change with most work on the harness. A person who wants to see such a change starts a preview by hand: `gh workflow run site-preview.yml -f pull_request=<number>`.

## Considered options

- Keep the portal in its own repository, consuming the published packages. This keeps the repositories small and independent, but the site lags the harness by a release, and a change to a reference the site renders needs two pull requests in two repositories.
- Keep the portal in its own repository, consuming the harness through a git dependency or a linked checkout. This removes the lag but ties the site's build to a second repository's state and to a machine-specific link.
- Move the portal into this repository as a workspace. This is the chosen option. One pull request changes a reference and the page that renders it, and the root checks cover both.
- For previews, let Vercel evaluate every push and let the ignored-build script decide. The site depends on the harness's own packages, so most harness changes count as changes of the site, and a build the script cancels still counts as a deployment.
- For previews, call Vercel from a job. That needs a Vercel key in the repository.

## Consequences

The site always renders the harness at the commit it is built from, and one change can move both. The repository now holds a Next.js application, so root linting and typechecking cover it, installs are larger, and its dependencies share the root lockfile. A merge reaches the site after the publication job has run, and merges close together share one publication. For `site` and for a branch under `preview/` the ignored-build script always builds, and for a push to any other branch Vercel does nothing. A preview is no required check, and a failure of its job turns no pull request red. For any other branch the script still asks `turbo-ignore`, which Turborepo has deprecated in favour of `turbo query affected`; replacing it later changes only that script.

## Where it is applied

The portal is `apps/vinaya-portal`. `scripts/vercel-ignore-build.sh` is the Vercel ignored-build command, run as `bash scripts/vercel-ignore-build.sh @vinaya/portal`. `apps/vinaya-portal/vercel.json` names the branches Vercel builds; `.github/workflows/site-publish.yml` runs `scripts/ci/site-publish.ts`, which publishes the public site; `.github/workflows/site-preview.yml` runs `scripts/ci/site-preview.ts`, which starts the previews. `.changeset/config.json` ignores the package and `turbo.json` declares its build output and environment variables. The portal's tracked pictures and clips are binary assets, so the `atta-labs/no-binary-sources` check allows them through folder patterns, each with its reason, in `scripts/vinaya-checks/no-binary-sources.allowlist.json`.
