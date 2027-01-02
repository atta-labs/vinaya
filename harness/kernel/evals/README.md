# harness/kernel/evals

Evaluations of the harness itself: the contracts, trial staging, graders, estimators and module registry, with test cases under `suites/`. Belongs to the "Any Process, One Harness" project.

[The evaluation spec](evals.md) owns the folder. [The evaluation program](dev-review-evaluation-program.md) gives the rules and vocabulary it follows.

| File | What it does |
| --- | --- |
| `contracts.ts` | The Task, Trial, Grader, Report and Suite types and their validators. |
| `staging.ts` | Gives each trial an isolated workspace. |
| `contamination.ts` | Admits a trial workspace, attributes what the trial created and prepares the grading copy. |
| `neutral-case.ts` | A test case stated in words no one process owns. |
| `neutral-outcomes.ts` | The facts a grader reads about a trial of such a case. |
| `generic-graders.ts` | Graders that judge a trial from the neutral case and outcomes alone. |
| `banned-terms.ts` | The process words a neutral task statement must not contain. |
| `estimators.ts` | Success rates, resampling and paired comparisons. |
| `registry.ts` | The module catalog and its component rows. |
| `exit-check.ts` | Checks that the registry leaves no component uncovered. |
