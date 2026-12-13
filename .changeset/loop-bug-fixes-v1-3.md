---
"@attalabs/vinaya": patch
---

A security summary that claims none found is read by one clean-claim rule whether or not it opens with a `SECRETS:` label, in the Engine verdict, `vinaya vibe review` and `vinaya review post`, and the rendered comment carries one `SECRETS:` label. A clean claim that cites no passing `atta-labs/secret-scan` result is decided from that check's result on the judged head: a pass accepts it and the comment states the result read, a pending scan is waited for within a bound, and a failed or absent scan refuses it. On Engine flow v2 before a pull request exists the claim is accepted and the comment says the scan has not run yet. `vinaya vibe review` waits for a pending scan to settle before it starts any reviewer, and refuses before any reviewer starts when the scan failed or is absent.
