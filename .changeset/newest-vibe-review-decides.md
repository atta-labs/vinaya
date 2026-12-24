---
"@attalabs/vinaya": patch
---

Mission Control now reads the newest review of a vibe task. A review that ends ready after a stopped one shows the task as ready to merge, and a review that ends stopped after a ready one shows it as stopped itself; a review end delivered behind a newer one changes nothing. A merged or closed record for a task the board has not seen adds no row, since such a row would have no title, no rounds and no pull request.
