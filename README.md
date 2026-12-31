# HandoffProof

**Deterministic acceptance and verifiable in-toto receipts for AI-generated and contractor-delivered CSV files.**

[中文说明](README.zh-CN.md)

AI agents and contractors often deliver a CSV whose grand total looks right. Individual rows can still be missing, duplicated, or silently mis-summed. HandoffProof checks the delivered bytes against a contract you agreed on first, then emits a receipt anyone with the same file can replay.

- **Zero runtime dependencies.** Browser, CLI (`npx`), MCP, and GitHub Action. No upload, account, or model call.
- **Exact money math.** Native `BigInt` fixed-point arithmetic to 4 decimal places. `0.1 + 0.2 == 0.3` holds; IEEE-754 drift does not.
- **Standard evidence.** v1 JSON receipt plus [`in-toto Statement v1`](https://in-toto.io/Statement/v1) (`predicateType: https://handoffproof.dev/attestation/v1`). Raw CSV rows stay out of the receipt.

```sh
npx handoffproof verify deliverable.csv --contract handoff.yaml
```

## Why totals are not enough

A recipient who only checks `SUM(amount)` will accept files that fail a real handoff:

1. A contractor invoice extract totals **450.00**, but `INV-1042` is duplicated and `INV-1043` is missing.
2. A marketplace payout file totals **800.00** after one seller row was dropped and another amount was inflated.
3. A processor settlement totals **300.00**, but one row has `gross - fee != net`.

Runnable copies live in [`examples/`](examples/). Each flawed file exits `2`; each corrected file exits `0`.

```sh
node cli.mjs verify examples/same-total-duplicate-id/deliverable.csv \
  --contract examples/same-total-duplicate-id/handoff.yaml
```

## How HandoffProof differs

| | HandoffProof | Frictionless | Great Expectations |
| --- | --- | --- | --- |
| Job | Accept or reject one CSV deliverable against a pre-agreed contract, then emit a replayable receipt | Describe, extract, validate, and transform tabular data with Frictionless Standards | Define and run Expectations over batches in a Python data-quality workflow |
| Runtime | Node.js 22+ or a browser; **zero runtime npm dependencies** | Python package [`frictionless`](https://framework.frictionlessdata.io/) (`pip install frictionless`) | Python library [GX Core](https://docs.greatexpectations.io/docs/core/introduction/) (`pip install great_expectations`) |
| Money math | Exact `BigInt` fixed-point, 4 decimal places, no currency symbols or thousand separators | Table Schema types and constraints; numeric fields follow the schema type system | Column Expectations such as `ExpectColumnValuesToBeBetween`; typical CSV workflows load through pandas |
| Evidence | v1 JSON receipt and in-toto Statement v1 bound to SHA-256 of the CSV bytes and canonical contract | Validation Report | Validation Result, Checkpoints, Data Docs |
| Agent / CI surfaces | Browser UI, `npx` CLI, native MCP stdio server, composite GitHub Action | CLI and Python API | Python API; production runs usually go through Checkpoints |

Frictionless and Great Expectations are general tabular / pipeline validators. HandoffProof is the narrower handoff tool: same rules, same bytes, same receipt, locally.

## Contract

Write `handoff.yaml` or JSON before the file arrives.

```yaml
version: 1
name: Processor settlement batch
checks:
  - id: Required columns
    type: columns
    columns: [txn_id, gross, fee, net]
  - id: Expected rows
    type: rows
    min: 3
    max: 3
  - id: Unique transaction IDs
    type: unique
    column: txn_id
  - id: Net total
    type: sum
    column: net
    expected: "300.00"
    tolerance: "0.00"
  - id: Gross minus fee equals net
    type: cross_column
    expr: "gross - fee == net"
    tolerance: "0.00"
```

Supported checks: `columns`, `rows`, `unique`, `nonempty`, `sum`, `range`, `cross_column`. Amounts must be plain decimals such as `300.00`. Currency symbols, thousand-separator commas, and scientific notation are rejected.

## Use it

### CLI

```sh
npx handoffproof verify deliverable.csv --contract handoff.yaml
npx handoffproof verify deliverable.csv --contract handoff.yaml --format in-toto --out attestation.json
npx handoffproof validate handoff.yaml
```

From a clone, `node cli.mjs` is equivalent. Exit codes: `0` pass, `2` check failure (receipt still written), `1` usage or parse error.

### Browser

```sh
npm run serve
```

Open the printed local URL. Load a contract and CSV, verify on-device, then export a JSON receipt, in-toto attestation, or printable HTML report. The flawed demo totals $300 and still fails uniqueness and nonempty checks.

### MCP

```json
{
  "mcpServers": {
    "handoffproof": {
      "command": "npx",
      "args": ["-y", "handoffproof-mcp", "--root", "/absolute/path/to/workspace"]
    }
  }
}
```

`verify_csv` and `validate_contract` accept inline text or file paths. File paths may only resolve inside the allowed root after symlink checks. Configure the root with `--root` or `HANDOFFPROOF_ROOT`; the default is the process working directory. `../` traversal, absolute paths outside the root, and symlink escapes return a clear error.

Until the package is published, run `node /path/to/handoffproof/mcp.mjs --root /absolute/path/to/workspace`.

### GitHub Action

```yaml
- uses: HankGuo/handoffproof@v0.3.0
  with:
    csv: deliverable.csv
    contract: handoff.yaml
```

The Action writes `handoffproof-attestation.json` by default and fails the job when any check fails. Optional inputs: `format` (`receipt`, `in-toto`, `html`) and `out`.

## Amount and CSV rules

- UTF-8 CSV, comma-delimited, unique nonempty headers.
- LF or CRLF. A leading BOM is accepted for parsing; the file digest still covers the original bytes.
- Empty rows are rejected with an explicit error.
- Amounts: optional leading minus, up to 16 integer digits and 4 fractional digits. Cells are trimmed. Invalid amounts fail the numeric check; receipts do not echo the raw cell.

## Boundaries

A pass means these rules passed on these exact bytes. It is not a statutory audit, source-of-truth reconciliation, or digital signature. A reviewer label is a local statement. Keep live CSVs and receipts off public issues.

The WeChat Pay reconciliation desk is an optional example under [`examples/desk/`](examples/desk/). It is a separate Python service and is not required for CSV acceptance.

## Development

```sh
npm ci
npm run test:unit
npm run test:security
npm run test:integration
npx playwright install chromium
npm run test:e2e
```

Optional desk tests:

```sh
python3 -m unittest discover -s examples/desk -p 'test_*.py'
```

See [receipt contract](docs/receipt-contract.md), [architecture](docs/architecture.md), [contributing](CONTRIBUTING.md), and [security](SECURITY.md). MIT licensed.

## Interface

[Desktop: equal-total settlement rejected](docs/screenshots/desktop-review.png) ·
[Desktop: corrected delivery](docs/screenshots/desktop-resolved.png) ·
[Mobile: 中文验收单](docs/screenshots/mobile-zh.png)

## Author

- **HANK**（五花肉 / 算力白肉）· [aichi.food](https://aichi.food/)
- **RAYDA-TECH · 睿达技术 · 成都** · [rayda-tech.com](https://rayda-tech.com/)
