---
"@attalabs/vinaya": patch
---

Read tranche facts and open Issues through the repository tracker. No command answers differently for existing tranches. Tracker pagination reads past the former 200-Issue cutoff, which existing tranches have never reached. A readiness check that cannot read a tranche's open Issues now also warns with the reason; its verdict is unchanged.
