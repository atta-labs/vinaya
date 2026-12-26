---
"@attalabs/vinaya": patch
"@attalabs/vinaya-log-sdk": patch
---

A Log writer whose local-copy file has been deleted saves the record in a new file and carries on. A link, a replaced file or a resized file at its path is still refused for that one record, and the next record goes to a new file. A home directory made only of slashes no longer makes redaction shorten paths or change web addresses.
