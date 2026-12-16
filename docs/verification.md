# Release verification

Linux, Node v24.24.0, Chromium 158.0.8127.0, Playwright 1.57.0. Browser launched locally; desktop and narrow mobile viewports used.

| Round | Unit | Integration | Browser E2E |
|---|---:|---:|---:|
| 1 | 5 | 5 | 1 |
| 2 | 5 | 5 | 1 |
| 3 | 5 | 5 | 1 |

Browser scenario: reject flawed delivery, compare and resolve two failures, export reviewed receipt, re-import it, reproduce exact results, detect an altered receipt, validate imported rules, reject comparison when rules differ, verify no external network requests, and test the Chinese layout on mobile.
