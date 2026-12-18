import json
import unittest

from engine import CLOSE_POLICY, reconcile
from test_engine import DAY, bill, ledger, pay
from verify_receipt import canonical, hash_text, verify, verify_sources


class ReceiptReplay(unittest.TestCase):
    def setUp(self):
        self.statement = bill([pay("ORD-X")])
        self.ledger = ledger([("payment", "ORD-X", "", "99.99")])
        result = reconcile(self.statement, self.ledger, period=DAY)
        self.run = {
            "status": "approved", "period": DAY, "revision": 3,
            "summary": {**result["summary"], "close_policy": dict(CLOSE_POLICY)},
            "inputs": result["inputs"],
            "issues": [
                {**issue, "state": "waived", "note": "Synthetic review", "reason_code": "timing_difference"}
                for issue in result["issues"]
            ],
            "audit": [{"id": 2, "action": "issue_disposition", "actor": "operator"},
                      {"id": 3, "action": "approved", "actor": "reviewer", "detail": {"reviewed_revision": 2}}],
        }

    def export(self):
        digest = hash_text(canonical(self.run))
        run = {**self.run, "seal": {"status": "sealed", "reviewed_revision": 2, "snapshot_sha256": digest}}
        return json.dumps({"format": "handoffproof-desk/v3", "review_status": "approved",
                           "run": run, "integrity_sha256": hash_text(canonical(run))}).encode(), digest

    def test_same_inputs_replay_with_independent_digest(self):
        receipt, digest = self.export()
        self.assertEqual(verify_sources(receipt, self.statement, self.ledger, digest), digest)

    def test_swapped_or_modified_sources_are_distinct_failures(self):
        receipt, _ = self.export()
        with self.assertRaisesRegex(ValueError, "WeChat original bytes"):
            verify_sources(receipt, self.ledger, self.statement)
        with self.assertRaisesRegex(ValueError, "ERP original bytes"):
            verify_sources(receipt, self.statement, self.ledger + b"\n")

    def test_self_consistent_but_incorrect_receipt_fails_replay(self):
        self.run["issues"][0]["right_cents"] = 10_000
        receipt, digest = self.export()
        self.assertEqual(verify(receipt), digest)
        with self.assertRaisesRegex(ValueError, "Replayed findings"):
            verify_sources(receipt, self.statement, self.ledger)

    def test_replay_differs_from_approval_and_rejects_summary_or_policy_drift(self):
        self.run["summary"]["matched"] = 1
        with self.assertRaisesRegex(ValueError, "Replayed totals"):
            verify_sources(self.export()[0], self.statement, self.ledger)
        self.run["summary"]["close_policy"]["tolerance_cents"] = 1
        with self.assertRaisesRegex(ValueError, "supported exact-cents close policy"):
            verify_sources(self.export()[0], self.statement, self.ledger)
