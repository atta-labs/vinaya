---
"@attalabs/vinaya": minor
"@attalabs/vinaya-log-sdk": minor
---

The Log SDK declares a second public entry, `@attalabs/vinaya-log-sdk/contract`: the stored-event contract alone — what the custom-event, redaction, schema and store contract modules export, the record check on `vinaya.*` names and the run's trace id included. Every name it exports is also exported by the root entry. It loads no Node module a Worker runtime lacks (its one Node module is `node:crypto`, which a Worker has under `nodejs_compat`), and its `workerd` condition names its source, so a Worker's bundler reads it with no build of the package. The Log server's Worker now reads the contract through this entry instead of through a path into the package's source folder.
