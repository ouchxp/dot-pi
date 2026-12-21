---
description: Run the council review chain on a branch, PR, or ticket
argument-hint: "[scope]"
---

Follow the council-review skill and run the council review for: ${@:-ask me which branch, PR, or ticket to review}.

The ledger at `~/Projects/ai-docs/reviews/<repo>/<slug>.jsonl` plus memo `<slug>.md` is mandatory. Read the existing ledger before stage 1, and append every completed stage result and the round before reporting the verdict.
