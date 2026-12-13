---
"@attalabs/vinaya": patch
---

A test now runs the installed Git through the controller's authentication reader and checks it returns every credential, extra-header and SSH-command entry Git itself lists outside the checkout's own scopes, the installation's built-in file included, and none from the checkout. The push-trace proof carries a single doc comment describing its outcomes.
