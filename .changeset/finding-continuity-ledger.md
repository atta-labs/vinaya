---
"@attalabs/vinaya": patch
---

An Engine review-loop run now gives each blocking finding one durable identity and spends its review budgets on that identity. A reworded finding, or one the other reviewer seat raised, that continues an open identity spends the same fix budget, so a finding the Developer keeps failing to close stops the run after the fix budget instead of restarting its count each round. One identity that stays blocking for the fix budget plus one consecutive reviewed rounds on moving heads pauses the run for no progress even while the total falls, and the pause names the identity and its streak. Contests, upheld contests, regressions and the round reports use the identity; both reviewer seats read the open identities with their file, line and description; and a restarted run, or a checkpoint recorded before identities existed, keeps them without spending an attempt twice.
