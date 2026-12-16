# Architecture / 架构

HandoffProof is a static, browser-local desk for accepting a CSV deliverable. The person who approves a contract should have their own copy before receiving the candidate. No agent, account, add-in, or hosted analysis service is needed.

```mermaid
flowchart LR
  A[Agreed rules] --> C[Deterministic checks]
  B[Candidate CSV bytes] --> C
  A --> H[Rules identity]
  B --> I[CSV identity]
  C --> E[Check results]
  D[Prior receipt] --> F[Compare checks]
  E --> F
  H --> J[Portable JSON receipt]
  I --> J
  E --> J
  G[Human review annotation] --> J
```

## Verification boundary

- Checks are scoped to the agreed rule set. Passing does not validate untested fields, business assumptions, or the upstream truth of the rows.
- A file digest identifies exact input bytes. Differences in line endings or encoding can change it even when business values agree. A digest is neither encryption nor a signature.
- A review annotation records an operator's stated decision; it does not authenticate authorship. Keep the agreed rules and approved receipt in an existing trusted channel.
- Compare results only when rule versions agree. Where they differ, resolve the scope change before interpreting any difference as a regression.
- The recipient reruns the verification locally with the original CSV and rules and compares the digest and deterministic results. The receipt itself is not evidence until cross-checked.
- Business outputs are not uploaded by the application. Inspect exported receipts for metadata before forwarding them. Do not host real CSVs in the repository.

## Non-goals

XLSX formula evaluation; source-of-truth reconciliation; legal e-signature; model grading; payment or audit certification. An XLSX export to CSV loses formulas and other sheets; use this tool only to validate the defined CSV handoff.

![HandoffProof visual design](design.svg)
