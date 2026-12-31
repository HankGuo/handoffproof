# Security

HandoffProof is a local checker, not a financial audit, signature service,
identity proof, or custody system. A SHA-256 match means bytes match an expected
digest; it does not establish origin, authority, or truth. Treat receipts and
source files as confidential by default, and distribute them over trusted
channels. Never post live datasets or real receipts in a GitHub issue.

The MCP server reads `csvPath` and `contractPath` only after resolving the path
inside an allowed root directory. The root defaults to the process working
directory and can be set with `--root` or `HANDOFFPROOF_ROOT`. Paths that escape
that root through `../`, an absolute location, or a symlink are rejected.

To report an issue, use the repository's Security tab if private reporting is
enabled. Otherwise raise a non-sensitive coordination request without your
dataset, receipt, keys, a reproducible exploit, or private details.
