# Acceptance contract · v1

The rule file is small enough to agree on in writing before receiving a CSV.
Contracts may be written in **YAML (`handoff.yaml`)** or **JSON**. Both parse
into the same canonical v1 representation and produce the exact same `specSha256`.

## YAML example (`handoff.yaml`)

```yaml
version: 1
name: Monthly settlement
checks:
  - id: Schema
    type: columns
    columns: [refund_id, gross, fee, amount, reason]
  - id: Batch size
    type: rows
    min: 10
    max: 60
  - id: Refund IDs
    type: unique
    column: refund_id
  - id: Reason
    type: nonempty
    column: reason
  - id: Net amount
    type: sum
    column: amount
    expected: "300.00"
    tolerance: "0.01"
  - id: Row bounds
    type: range
    column: amount
    min: "0.01"
    max: "500.00"
  - id: Row reconciliation
    type: cross_column
    expr: "gross - fee == amount"
    tolerance: "0.00"
```

## JSON example

```json
{
  "version": 1,
  "name": "Monthly settlement",
  "checks": [
    {"id": "Schema", "type": "columns", "columns": ["refund_id", "gross", "fee", "amount", "reason"]},
    {"id": "Batch size", "type": "rows", "min": 10, "max": 60},
    {"id": "Refund IDs", "type": "unique", "column": "refund_id"},
    {"id": "Reason", "type": "nonempty", "column": "reason"},
    {"id": "Net amount", "type": "sum", "column": "amount", "expected": "300.00", "tolerance": "0.01"},
    {"id": "Row bounds", "type": "range", "column": "amount", "min": "0.01", "max": "500.00"},
    {"id": "Row reconciliation", "type": "cross_column", "left": ["gross", "-fee"], "op": "==", "right": ["amount"], "tolerance": "0.00"}
  ]
}
```

## Supported rule types

| Rule | Pass condition |
| --- | --- |
| `columns` | Every named column exists. Extra columns are allowed. |
| `rows` | Count is between `min` and `max`, inclusive. The header is not a row. |
| `unique` | No blank or repeated value in the named column. Values are trimmed and case-sensitive. |
| `nonempty` | Every value is nonblank after trimming. Combine with a minimum row count if an empty batch is not valid. |
| `sum` | All values parse and the absolute difference from the expected sum is at most the tolerance. |
| `range` | All values parse as fixed-point decimals and fall within `[min, max]` inclusive (`min` and/or `max` may be specified). |
| `cross_column` | For every row, all referenced columns parse and the linear combination satisfies `left == right`, `left <= right`, or `left >= right` within `tolerance` (default `"0.00"`). Accepts either structured `{ left, op, right }` or shorthand `expr` (e.g. `"gross - fee == net"`), parsed deterministically without `eval`. |

Use UTF-8, comma-delimited CSV with a header. LF and CRLF are accepted. A leading
BOM is ignored for parsing; the file digest still covers the original bytes.
Empty rows are rejected. Pass decimal amounts as strings.
Amounts are computed exactly using native `BigInt` to four decimal places (up to 16 integer digits and 4 fractional digits); no thousands separators,
currency symbols, decimal commas, or scientific notation. Contract fields that
use those formats fail with an explicit error. CSV cells that use them count as
invalid amounts. A malformed file is not an acceptance.

## Receipts and `in-toto Statement v1`

- **v1 JSON receipt**: `{ version, fileSha256, specSha256, rows, result, checks, specification?, review? }`.
- **`in-toto Statement v1`**: produced via `toInTotoStatement(receipt)` (Browser UI, CLI `--format in-toto`, or MCP `verify_csv`):
  - `_type`: `"https://in-toto.io/Statement/v1"`
  - `subject`: `[{ name, digest: { sha256 } }]`
  - `predicateType`: `"https://handoffproof.dev/attestation/v1"`
  - `predicate`: `{ version, result, verifiedAt, contract: { sha256, ... }, summary: { rows, totalChecks, passedChecks, failedChecks }, checks, review? }`
- **Printable HTML report**: offline self-contained HTML acceptance sheet produced via `renderPrintableHtml(receipt)` (Browser UI or CLI `--format html`).

The engine digests original CSV bytes and a normalized v1 representation of the
agreed checks. Ordering checks matters for this representation. Treat receipt
review decisions as unverified statements. For replay, compare with the copy
of the agreed contract you retained before receiving the file; importing a
receipt does not prove that its contract was pre-approved. Raw CSV rows are never included in receipts or reports.
