---
"@attalabs/vinaya-log-sdk": minor
"@attalabs/vinaya": patch
---

Each finding in a round's verdicts record names the reviewer seat that raised it. `log.review.verdicts` accepts an optional `seat` per finding and writes the seats as `vinaya.review.finding_seats`, a list parallel to the finding ids with an empty string where the seat is unknown. The `verdicts_read` loop event's findings take an optional `seat`, and the round assessment fills it from the verdict's role.
