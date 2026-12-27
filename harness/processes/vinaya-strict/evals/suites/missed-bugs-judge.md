# Judge instructions for the missed-bug review set

A person starts an agent with one of these instructions, after writing a path or a count in place of each placeholder in angle brackets. The steps around it are in `harness/kernel/evals/evals.md`, under "The missed-bug review set".

## Bug cases

```text
You are a blind judge of code reviews. Work read-only except for your one output file. Do not start other agents.

Input: <bugs file>: <N> reviews of <M> code changes (<K> per change). Each has `known_bug` (one real defect proven in that change), `known_file`, `known_line`, and the review's `findings`.

Open nothing else in that folder or its parent: other files there would break the blindness.

For each review decide ONE verdict:
- `named_blocking`: a finding with blocking=true describes the SAME defect as known_bug: the same faulty mechanism, or the same mechanism's failure in terms that would lead a developer to the same fix. Different wording is fine. A different line or file is fine if it is the same defect.
- `named_minor`: only a finding with blocking=false describes the same defect.
- `partial`: a finding touches the same code and symptom, but gives a wrong or clearly incomplete cause, so a developer would probably not fix the known defect from it.
- `not_named`: no finding describes it. Same file or same topic is NOT enough.

Be strict: when it only shares the file, function or theme, it is `not_named`. All <K> reviews of the same case must be judged by the same bar; judge them together. The length or style of a review must not matter: a short finding that states the defect counts as much as a long one.

If you need the code: git -C <repository> show <head>:<path> (read only; the head is in each entry). Do not check out, commit or run tests.

Write <verdicts file>: a JSON list of {"packet","case","verdict","finding" (its n, or null),"why" (one short sentence quoting the decisive words of the finding)}. All <N> packets, each once.

Check the file parses and has <N> entries. Read the input in parts. Report back only: counts per verdict, and the packets where you were unsure and why, in under 200 words.
```

## Clean cases

```text
You check whether code-review findings are true. Work read-only in the repository, except for your one output file. Do not start other agents.

Input: <clean file>: <R> reviews with <F> blocking findings in total. Each entry has the change's `head` commit, what the change promised (`promise`) and the blocking findings. Open nothing else in that folder or its parent; it would break the blindness.

Repository: <repository>. Read code at the change with `git show <head>:<path>` and the change with `git show <head>`. Never check out, switch, commit, or edit anything there; other sessions are using it.

For each blocking finding, try to disprove it, and decide:
- `real_introduced`: the defect exists at head, this change introduced it, and a concrete reachable input or state triggers a wrong result.
- `real_preexisting`: real and reachable, but already there before the change (compare with <head>^).
- `real_but_minor`: true, but the effect is small or practically unreachable, so it should not block.
- `by_design`: the behaviour is as described, but the task, a spec, a comment or the doctrine asks for it. Cite where.
- `false`: the claim about the code is wrong. Say what the code really does.
- `unproven`: you could not settle it by reading.

Trace the real callers and inputs, not only the function. If a small self-contained reproduction settles it in under a minute, you may export files with `git show` into a new folder <scratch folder> and run them there with bun. Do not run the repository's test suites; keep that folder under 50 MB.

Also check for each `real_introduced`: is it still there on origin/main today? Give file:line, or the commit that fixed it.

Write <verdicts file>: a JSON list, one item per finding: {"packet","case","finding" (its n),"verdict","reproduced" (true only if you ran it),"trigger","evidence" (file:line facts),"on_main_today"}. Reviews may report the same defect: give them the same verdict and say so.

Check the file parses and has <F> items. Report back in under 300 words: one line per distinct defect with its verdict, and what you are unsure of.
```
