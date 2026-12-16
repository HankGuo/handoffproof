# Acceptance contract · v1

The rule file is small enough to agree on in writing before receiving a CSV.
This example receives a monthly settlement export:

```json
{
  "version": 1,
  "name": "Monthly settlement",
  "checks": [
    {"id": "Schema", "type": "columns", "columns": ["refund_id", "amount", "reason"]},
    {"id": "Batch size", "type": "rows", "min": 10, "max": 60},
    {"id": "Refund IDs", "type": "unique", "column": "refund_id"},
    {"id": "Reason", "type": "nonempty", "column": "reason"},
    {"id": "Net amount", "type": "sum", "column": "amount", "expected": "300.00", "tolerance": "0.01"}
  ]
}
```

| Rule | Pass condition |
| --- | --- |
| `columns` | Every named column exists. Extra columns are allowed. |
| `rows` | Count is between `min` and `max`, inclusive. The header is not a row. |
| `unique` | No blank or repeated value in the named column. Values are trimmed and case-sensitive. |
| `nonempty` | Every value is nonblank after trimming. Combine with a minimum row count if an empty batch is not valid. |
| `sum` | All values parse and the absolute difference from the expected sum is at most the tolerance. |

Use UTF-8, comma-delimited CSV with a header. Pass decimal amounts as strings.
Amounts are computed exactly to four decimal places; no thousands separators,
currency symbols, decimal commas, or scientific notation. A malformed file
is not an acceptance. A sum check covers only the named column and target
amount. Where you know the complete set of expected distinct IDs, check that
against your source of truth separately.

The engine digests original CSV bytes and a normalized v1 representation of the
agreed checks. Ordering checks matters for this representation. Treat receipt
review decisions as unverified statements. For replay, compare with the copy
of the agreed contract you retained before receiving the file; importing a
receipt does not prove that its contract was pre-approved.
