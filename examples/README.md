# Examples

These fixtures are synthetic. They exist so a reviewer can reproduce the
acceptance checks locally.

## Same grand total, failing rows

Each case below has a CSV whose amount column adds up to the contracted total.
HandoffProof still rejects the file because a row-level rule fails.

| Directory | Grand total | Defect HandoffProof catches |
| --- | --- | --- |
| [`same-total-duplicate-id/`](same-total-duplicate-id/) | `450.00` | Duplicate `invoice_id` |
| [`same-total-missing-row/`](same-total-missing-row/) | `800.00` | Missing payout row; remaining amounts were inflated |
| [`same-total-unbalanced-row/`](same-total-unbalanced-row/) | `300.00` | One row where `gross - fee != net` |

From the repository root:

```sh
node cli.mjs verify examples/same-total-duplicate-id/deliverable.csv --contract examples/same-total-duplicate-id/handoff.yaml
node cli.mjs verify examples/same-total-missing-row/deliverable.csv --contract examples/same-total-missing-row/handoff.yaml
node cli.mjs verify examples/same-total-unbalanced-row/deliverable.csv --contract examples/same-total-unbalanced-row/handoff.yaml
```

Each command exits `2` and prints a receipt whose `sum` check still matches the
expected total.

Corrected files in the same directories exit `0`.

## Optional WeChat Pay desk

[`desk/`](desk/) is a separate self-hosted reconciliation workbench. It is not
required to run the CSV verifier.
