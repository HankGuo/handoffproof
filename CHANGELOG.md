# Changelog

## 0.3.0

- Pivot the repository identity to deterministic CSV acceptance and in-toto receipts.
- Sandbox MCP `csvPath` / `contractPath` reads to an allowed root (`--root` / `HANDOFFPROOF_ROOT`).
- Reject empty CSV rows with a clear error; keep BOM, LF, and CRLF parsing.
- Explain rejected currency symbols, thousand separators, and scientific notation in contract amounts.
- Prepare npm metadata, `npx` bins, and a composite GitHub Action.
- Move the WeChat Pay desk to `examples/desk/`.

## 0.2.0 · HandoffProof Desk

- Self-hosted WeChat Pay ALL / merchant ERP ledger reconciliation.
- Durable exception handling, separate operator/reviewer roles and exports.
- Fixed-scope CSV input, integer-cent arithmetic and explicit unsupported cases.

## 0.1.0

- Browser-local CSV acceptance with deterministic results and a synthetic demo.
- Repeatable evidence receipts and a human review record.
- English and Simplified Chinese interface.
