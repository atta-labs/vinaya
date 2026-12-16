---
"@attalabs/vinaya": patch
---

Reviewers now read the loop's round test evidence, and a test failure the change did not cause no longer pauses the run. The round test step writes its recorded result to the round's run folder, and from round 2 on the prior findings both reviewers are given end with a round tests section for the previous round: the outcome, the base commit, and for each failing file the loop ran again its class (blocking, flaky or pre-existing), the classifier's reason, each isolated head attempt's outcome and the base run's outcome. A reviewer or security finding that continues the identity issued to a test finding, or sits in a failing file the round's own result classifies flaky or pre-existing, is no longer counted by the repeat-finding stop, the fix-attempt budget or the no-progress stop unless that result names a blocking failing file; with a blocking failing file the same failing test in two consecutive rounds still pauses the run.
