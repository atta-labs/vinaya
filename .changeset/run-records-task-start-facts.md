---
"@attalabs/vinaya-log-sdk": minor
"@attalabs/vinaya": patch
---

The Log SDK's work block carries five more optional fields beside `ref`, `title`, `change` and `commit`: `tracker`, `url`, `group`, `milestone` and `sources`. Each is written on every record of a run once its start names it, as `work.ref` is, and is absent when no start names it; a run carried on in a later process keeps them. The earlier-format `loop_started` event accepts the same five fields, each optional, and a review-loop run fills them from the one Issue read it makes at its fresh start.
