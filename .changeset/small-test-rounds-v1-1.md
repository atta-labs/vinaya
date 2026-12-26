---
'@attalabs/vinaya': minor
---

Adds the `prePush.roundTests` setting. Its one value, `change`, chooses a smaller local test plan for a review round in a self-hosting repository. It is off by default: without it nothing changes. It needs `prePush.readyTests`, and while the base commit of a pull request has it, the required check runs every test.
