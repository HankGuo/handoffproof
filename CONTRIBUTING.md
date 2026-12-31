# Contributing

1. Use synthetic or properly licensed inputs. Keep networking and telemetry out
   of the runtime and keep the UI available in English and Simplified Chinese.
2. Run `npm ci`, `npx playwright install chromium`, and the unit, security,
   integration, and browser layers listed in the README. Add a regression test
   for every change to evaluation.
3. Include a failing example, the intended result, and any receipt-format
   compatibility implications in pull requests. Do not silently change the
   interpretation of checks on an existing receipt version.
4. Do not attach actual business data, private receipts, or account credentials.

A particularly useful contribution is one acceptance rule that catches a real
class of mistake, shown with a tiny synthetic recreation and an expected result.
