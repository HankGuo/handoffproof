# One-page handoff checklist / 一页交接单

Project: ____________________  Delivery date: ____________________

## Before the handoff / 交付前

- [ ] Sender and recipient agree on filename, encoding/export format, expected columns, unique row identifier, row-count bounds and numeric units.
- [ ] Write down the tolerance and whether blank values fail. Supply examples for exceptions that really are allowed.
- [ ] Share and retain the same agreed rule set in the team’s existing trusted channel. Agree whose review is authoritative.

## Sender / 交付方

- [ ] Export the exact candidate CSV. Run agreed checks and fix failed items. Do not silently relax acceptance rules to pass.
- [ ] Run the revised file again. Compare with the prior receipt only when comparing the same rules.
- [ ] Inspect the receipt for sensitive metadata. Deliver the CSV, agreed rules and verification receipt together through the authorized channel.

## Recipient / 接收方

- [ ] Read the acceptance scope and rerun the supplied CSV against your trusted copy of the rules.
- [ ] Confirm the input digests and deterministic check results agree. If not, request the exact files or a new receipt.
- [ ] Decide separately about exceptions or problems outside the rule scope. Record the decision in your existing approved workflow.

Outcome: ☐ Accepted  ☐ Needs changes  ☐ Escalated

Owner: ____________________  Exceptions: ____________________

A recorded name is not a signature. A green receipt does not establish external correctness, total completeness, or payment approval.
