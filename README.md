# HandoffProof

**New: [HandoffProof Desk · 微信支付交易稽核台](desk/README.md).** Self-hosted order-to-statement reconciliation with a durable exception queue and a separate review role. The browser-local single-file checker below remains a separate, dependency-free tool.

**Check the file, not the confidence of the AI that made it.**
一个在浏览器本地运行的 CSV 交付验收单。先约好怎么验，再收文件；总额对上，也要看看是不是漏了、重了。

HandoffProof lets the recipient run the same explicit rules on a delivered CSV
without the model, spreadsheet add-in, database, or original vendor. It is
designed for small agencies and operations teams handing off reconciliation
extracts, batch reports, and recurring exports.

## Try the demo

1. Load the **synthetic reconciliation demo**. The first delivery has the
   expected grand total, but duplicates an identifier and drops another.
2. Run the checks. Inspect the failed rule rather than trusting the green total.
3. Load the corrected delivery and run the same rules again.
4. Export the receipt. The recipient can reproduce the listed checks with the
   **same original CSV bytes** and the same rule set. If using a prior receipt,
   compare the rule results before handing off the new one.

A review annotation records a local decision; it is **not** authenticated
approval. A checksum detects differences in supplied bytes, not false data,
forgery of a new receipt, or authority to sign. A duplicate check cannot prove
completeness without an independent set of expected IDs.

## Run locally

Requires Node.js 22 or later for development tasks and Python 3 for the local server.
The app itself needs a modern browser and no account, API key, or network services.

```sh
npm run serve
```

Use the local URL printed by the server. For static hosting:

```sh
sh scripts/build-static.sh
```

Serve `dist/` via HTTPS (or run the local server on localhost). All production
files are relative; no build-time secrets or cloud storage are required.
For GitHub Pages, set the source to GitHub Actions and run **Publish demo** on
`main`. Hosting serves the application files; never deploy input data or receipts.

## Development and checks

```sh
npm ci
npm run test:unit
npm run test:integration
npx playwright install chromium
npm run test:e2e
```

Unit tests cover the parser, rules, and comparison logic. Integration tests
exercise the receipt lifecycle. Browser tests run the app as a recipient would.
The repository uses only synthetic fixture data.

## Intended boundaries

- A CSV validator, not an XLSX formula engine, accounting system, model
  leaderboard, or general audit.
- Explicit rules are only as good as the acceptance criteria. A pass means
  *these rules passed on this file*, not that an agent made no mistakes.
- Runtime inputs stay in the browser; exporting a receipt is deliberate. A
  receipt can expose metadata, rules, or results. Review before sharing.
- No payment, authentication, digital signature, tracking, or multi-user approval.

See the [rule reference](docs/receipt-contract.md), [handoff runbook](docs/handoff-runbook.md),
[architecture](docs/architecture.md), [market evidence](docs/market-validation.md),
and [launch kit](docs/launch.md).

See [Contributing](CONTRIBUTING.md) and [Security](SECURITY.md).
MIT licensed.

## Interface

[Desktop: why an equal-total settlement was rejected](docs/screenshots/desktop-review.png) ·
[Desktop: corrected delivery and resolved checks](docs/screenshots/desktop-resolved.png) ·
[Mobile: 中文验收单](docs/screenshots/mobile-zh.png)

All screenshots were captured from the running app with its fictional fixture.
