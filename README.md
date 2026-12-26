# HandoffProof

**Check the file, not the confidence of the AI that made it.**
先约好怎么验，再收文件；总额对上，也要看看是不是漏了、重了、越界了、行内没平账。

![HandoffProof workflow](docs/workflow.svg)

HandoffProof is organized as **two cleanly decoupled layers** in one repository:

1. **Universal Zero-Dependency Verifier (root — Browser · CLI · MCP)**: A dependency-free JavaScript (`BigInt` fixed-point) verifier for any CSV deliverable against a declarative `handoff.yaml` or JSON contract, emitting v1 JSON receipts, standard `in-toto Statement v1` attestations, and printable offline HTML/PDF reports.
2. **[HandoffProof Desk (`desk/`) · 微信支付交易稽核台](desk/README.md)**: A separate self-hosted Python/Flask/SQLite reconciliation workbench for matching merchant ERP order/refund ledgers against official WeChat Pay ALL transaction bills, with a durable exception queue, exact-cent close policy, revision-bound reviewer approval, and offline verification and source-file replay of sealed receipts.

---

## Layer 1 · Universal Zero-Dependency Verifier (Browser · CLI · MCP)

Designed for operations teams, data handoffs, and agent workflows delivering reconciliation extracts, batch reports, and recurring CSV exports. The recipient runs the exact same deterministic rules on the delivered CSV without the model, spreadsheet add-in, database, or original vendor.

- **Zero runtime npm dependencies** — native ES modules using exact `BigInt` 4-decimal fixed-point arithmetic (no IEEE-754 float drift on `0.1 + 0.2 == 0.3` or 16-digit totals).
- **Declarative `handoff.yaml` & JSON contracts** — supports `columns`, `rows`, `unique`, `nonempty`, `sum`, `range`, and row-level `cross_column` reconciliation (`gross - fee == net`).
- **Portable evidence** — backward-compatible v1 JSON receipts, standard [`in-toto Statement v1`](https://in-toto.io/Statement/v1) JSON (`predicateType: "https://handoffproof.dev/attestation/v1"`), and offline printable HTML acceptance sheets. Raw CSV rows are never embedded in receipts.

### Example `handoff.yaml` contract

```yaml
version: 1
name: "Settlement batch / 结算批次"
checks:
  - id: Required columns
    type: columns
    columns: [order_id, gross, fee, net, reason]
  - id: Expected batch size
    type: rows
    min: 1
    max: 5000
  - id: Unique order IDs
    type: unique
    column: order_id
  - id: Documented reason
    type: nonempty
    column: reason
  - id: Net total
    type: sum
    column: net
    expected: "300.00"
    tolerance: "0.00"
  - id: Net within bounds
    type: range
    column: net
    min: "0.01"
    max: "10000.00"
  - id: Gross minus fee equals net
    type: cross_column
    expr: "gross - fee == net"
    tolerance: "0.00"
```

`cross_column` also accepts explicit structured terms (`left: [gross, "-fee"]`, `right: [net]`, `op: "==" | "<=" | ">="`, `tolerance: "0.00"`). Both forms normalize to the exact same canonical representation and `specSha256`.

### 1. Browser UI (on-device, no upload)

```sh
npm run serve
```

Open the local URL printed by the server:
1. Load the **synthetic reconciliation demo** (`Load flawed demo` — matches the $300 total while duplicating an ID and leaving a reason blank), or load your own `handoff.yaml` / `.json` contract and toggle between JSON and YAML.
2. Run **Verify delivery**, inspect failing rules, then load the corrected CSV and compare against the prior baseline.
3. Export a **v1 JSON receipt**, a standard **`in-toto v1` attestation**, or a **printable HTML report** (or print directly with browser Print).

For static hosting (`dist/`):

```sh
sh scripts/build-static.sh
```

Serve `dist/` via HTTPS or localhost. No build-time secrets, accounts, or cloud storage are required. For GitHub Pages, set the source to GitHub Actions and run **Publish demo** on `main`. Never deploy input data or receipts.

### 2. Node CLI (`cli.mjs`)

Requires Node.js 22+ with zero runtime installation:

```sh
# Verify CSV against handoff.yaml and print v1 JSON receipt
node cli.mjs verify settlement.csv --contract handoff.yaml

# Emit a standard in-toto Statement v1 JSON file
node cli.mjs verify settlement.csv --contract handoff.yaml --format in-toto --out attestation.json

# Emit an offline printable HTML acceptance report (EN or ZH)
node cli.mjs verify settlement.csv --contract handoff.yaml --format html --lang zh --out report.html

# Validate a YAML or JSON contract and print its canonical specSha256
node cli.mjs validate handoff.yaml
```

CLI exit codes:
- `0` — all checks passed (or `validate` succeeded)
- `2` — one or more contract checks failed (receipt/attestation is still emitted)
- `1` — usage, I/O, CSV parse, or contract validation error

When installed or linked as a package bin, `handoffproof` invokes `./cli.mjs`.

### 3. MCP Stdio Server (`mcp.mjs`)

Zero-dependency JSON-RPC 2.0 MCP server over stdio (`initialize`, `notifications/initialized`, `ping`, `tools/list`, `tools/call`):

- **`verify_csv`**: accepts inline `csv` text or `csvPath`, plus inline YAML/JSON `contract` or `contractPath`; returns pass/fail summary, v1 receipt, and `in-toto Statement v1` JSON.
- **`validate_contract`**: parses and normalizes a YAML/JSON contract and returns its canonical `specSha256` and YAML serialization.

Example MCP client configuration:

```json
{
  "mcpServers": {
    "handoffproof": {
      "command": "node",
      "args": ["/path/to/handoffproof/mcp.mjs"]
    }
  }
}
```

---

## Layer 2 · HandoffProof Desk (`desk/`) — Self-Hosted WeChat Pay Reconciliation Desk

**[`desk/`](desk/README.md) is an independent self-hosted server product** (Python / Flask / SQLite / Docker Compose) designed for finance teams reconciling merchant ERP order/refund exports against official WeChat Pay ALL transaction bills (CSV or single-sheet XLSX).

- Verifies source `merchant_id` consistency before creating a batch.
- Tracks single-sided missing records, duplicate keys, and exact nominal amount differences per row.
- Separates **operator** triage (annotated exceptions) from **reviewer** sign-off, with immutable approved audit history and JSON/CSV evidence exports.
- Zero external models, zero WeChat Pay API secrets, raw bills are never persisted in SQLite.

See [`desk/README.md`](desk/README.md) for Docker Compose setup, [`desk/ARCHITECTURE.md`](desk/ARCHITECTURE.md), [`desk/OPERATIONS.md`](desk/OPERATIONS.md), and [`desk/VERIFICATION.md`](desk/VERIFICATION.md).

---

## Development and checks

```sh
# Layer 1 — zero runtime dependencies (Node >= 22)
npm run test:unit
npm run test:integration

# Layer 1 — browser E2E (devDependency: playwright)
npm ci
npx playwright install chromium
npm run test:e2e

# Layer 2 — Desk Python engine & backend tests
python3 -m unittest discover -s desk -p 'test_*.py'
```

The repository uses only synthetic fixture data.

## Intended boundaries

- Layer 1 is a deterministic CSV contract verifier, not an XLSX formula engine, accounting ledger, model leaderboard, or statutory audit.
- Explicit rules are only as good as the acceptance criteria. A pass means *these rules passed on these exact bytes*, not that upstream business truth was independently audited.
- A review annotation records a local statement; it is **not** a cryptographic digital signature or authenticated approval. A SHA-256 digest verifies byte identity and replay reproducibility, not data origin or signer authority.
- Runtime inputs stay local (browser, local CLI, or local MCP process). Inspect exported receipts before sharing.

See the [rule & receipt reference](docs/receipt-contract.md), [handoff runbook](docs/handoff-runbook.md), [architecture](docs/architecture.md), [market evidence](docs/market-validation.md), and [launch kit](docs/launch.md).

See [Contributing](CONTRIBUTING.md) and [Security](SECURITY.md). MIT licensed.

## Interface

[Desktop: why an equal-total settlement was rejected](docs/screenshots/desktop-review.png) ·
[Desktop: corrected delivery and resolved checks](docs/screenshots/desktop-resolved.png) ·
[Mobile: 中文验收单](docs/screenshots/mobile-zh.png)

All screenshots were captured from the running app with its fictional fixture.


---

## Author & Links

- **HANK**（五花肉 / 算力白肉）· Chengdu AI & FDE practitioner · [aichi.food](https://aichi.food/)
- **RAYDA-TECH · 睿达技术 · 成都** · [rayda-tech.com](https://rayda-tech.com/)
