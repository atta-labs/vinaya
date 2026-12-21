---
"@attalabs/vinaya": patch
---

Make `vinaya batch run` on a tranche whose batch is completed and which still has open task Issues set the completed batch's folder aside under the tranche name and the completed batch's ID, record a fresh batch for the open tasks and run it, whatever options the completed batch was started with. The start prints one line naming the completed batch, the folder, the open task count and the new batch. A completed tranche with no open task still ends as completed.
