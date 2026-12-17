import csv
import io
import json
import sqlite3
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from werkzeug.test import EnvironBuilder

from server import SESSION_LIFETIME, backup, create_app
from test_engine import DAY, bill, ledger, pay


class DeskWorkflow(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.config = dict(
            DB_PATH=str(Path(self.tmp.name) / "workspace.sqlite"),
            ORIGIN="http://localhost",
            OPERATOR_PASSWORD="only-test-operator",
            REVIEWER_PASSWORD="only-test-reviewer",
            SECRET_KEY="UNUSED-test-fixture-secret-only-not-production",
            TESTING=True,
        )
        self.app = create_app(self.config)
        self.operator = self.app.test_client()
        self.reviewer = self.app.test_client()
        self.h = {"Origin": "http://localhost"}
        self.login(self.operator, "operator")
        self.login(self.reviewer, "reviewer")

    def login(self, client, role):
        res = client.post("/api/login", json={"role": role, "password": self.config[role.upper() + "_PASSWORD"]}, headers=self.h)
        self.assertEqual(res.status_code, 200, res.get_json())
        return res

    def upload(self, client=None, *, ledger_bytes=None, bill_bytes=None, label="December audit"):
        client = client or self.operator
        if ledger_bytes is None:
            ledger_bytes = ledger([("payment", "ORD-X", "", "99.99")])
        if bill_bytes is None:
            bill_bytes = bill([pay("ORD-X")])
        builder = EnvironBuilder(path="/api/runs", method="POST", data={
            "label": label, "period": DAY, "tolerance_cents": "0",
            "ledger": (io.BytesIO(ledger_bytes), "ledger.csv"),
            "statement": (io.BytesIO(bill_bytes), "all.csv"),
        }, headers=self.h)
        env = builder.get_environ()
        try:
            return client.open(env)
        finally:
            env["wsgi.input"].close()
            builder.close()

    def test_real_import_approve_export_and_restart(self):
        response = self.upload()
        self.assertEqual(response.status_code, 201, response.get_json())
        result = response.get_json()
        run_id = result["id"]
        run = "/api/runs/" + run_id
        issue_id = result["issues"][0]["id"]
        self.assertEqual(result["issues"][0]["left_cents"], 10_000)
        self.assertEqual(result["issues"][0]["right_cents"], 9_999)
        self.assertEqual(self.upload().get_json()["id"], run_id)
        self.assertEqual(self.reviewer.post(run + "/approve", json={"note": "checked"}, headers=self.h).status_code, 409)
        self.assertEqual(self.operator.post(run + "/approve", json={"note": "checked"}, headers=self.h).status_code, 403)
        self.assertEqual(self.reviewer.post(run + f"/issues/{issue_id}", json={"state": "waived", "note": "not my role"}, headers=self.h).status_code, 403)
        self.assertEqual(self.operator.post(run + f"/issues/{issue_id}", json={"state": "waived", "note": ""}, headers=self.h).status_code, 400)
        waived = self.operator.post(run + f"/issues/{issue_id}", json={"state": "waived", "note": "=SUM(2,3)"}, headers=self.h)
        self.assertEqual(waived.status_code, 200)
        approved = self.reviewer.post(run + "/approve", json={"note": "approved 1 cent exception"}, headers=self.h)
        self.assertEqual(approved.get_json()["status"], "approved")
        self.assertEqual([x["action"] for x in approved.get_json()["audit"]], ["imported", "issue_disposition", "approved"])
        self.assertEqual(self.operator.post(run + f"/issues/{issue_id}", json={"state": "open", "note": "cannot mutate"}, headers=self.h).status_code, 409)
        export = self.operator.get(run + "/export.json")
        self.assertEqual(export.get_json()["review_status"], "approved")
        self.assertIn("attachment", export.headers["Content-Disposition"])
        self.assertNotIn("FAKE-PAYER", export.get_data(as_text=True))
        self.assertNotIn("演示商品", export.get_data(as_text=True))
        csv_rows = list(csv.reader(io.StringIO(self.operator.get(run + "/export.csv").get_data(as_text=True).lstrip("\ufeff"))))
        self.assertEqual(csv_rows[-1][-2], "'=SUM(2,3)")
        self.assertEqual(csv_rows[-1][3], "approved")
        self.assertEqual(csv_rows[-1][-1], "source_ids_match")
        restored = Path(self.tmp.name) / "backup.sqlite"
        backup(self.config["DB_PATH"], restored)
        with sqlite3.connect(restored) as conn:
            self.assertEqual(conn.execute("SELECT status FROM runs WHERE id=?", (run_id,)).fetchone()[0], "approved")
            self.assertNotIn(b"FAKE-PAYER", restored.read_bytes())
        with self.assertRaises(FileExistsError):
            backup(self.config["DB_PATH"], restored)
        restarted = create_app(self.config).test_client()
        response = self.login(restarted, "reviewer")
        self.assertIn("HttpOnly", response.headers["Set-Cookie"])
        self.assertIn("SameSite=Strict", response.headers["Set-Cookie"])
        self.assertIn(f"Max-Age={SESSION_LIFETIME}", response.headers["Set-Cookie"])
        self.assertEqual(restarted.get(run).get_json(), approved.get_json())
        rotated = create_app({**self.config, "REVIEWER_PASSWORD": "distinct-rotated-test-role"}).test_client()
        old = response.headers["Set-Cookie"].split(";", 1)[0].split("=", 1)[1]
        rotated.set_cookie("handoffproof_session", old)
        self.assertEqual(rotated.get("/api/me").status_code, 401)

    def test_mismatch_creates_no_run_and_label_cannot_supply_identity(self):
        rows = [("payment", "ORD-X", "", "100")]
        response = self.upload(ledger_bytes=ledger(rows, merchant="87654321"), label="WeChat merchant 12345678")
        self.assertEqual(response.status_code, 422)
        self.assertIn("does not match", response.get_json()["error"])
        self.assertEqual(self.operator.get("/api/runs").get_json()["total"], 0)

    def test_legacy_runs_remain_readable_but_cannot_be_approved_or_marked_verified(self):
        created = self.upload().get_json()
        run_id, issue_id = created["id"], created["issues"][0]["id"]
        with sqlite3.connect(self.config["DB_PATH"]) as conn:
            old = created["summary"]
            del old["merchant_identity"]
            conn.execute("UPDATE runs SET summary=? WHERE id=?", (json.dumps(old), run_id))
        url = "/api/runs/" + run_id
        self.assertEqual(self.operator.get(url).get_json()["summary"]["merchant_identity"], "not_verified_legacy")
        self.assertEqual(self.reviewer.post(url + "/approve", json={"note":"checked"}, headers=self.h).status_code, 409)
        self.assertEqual(self.operator.post(url + "/issues/" + issue_id, json={"state":"waived","note":"checked"}, headers=self.h).status_code, 409)
        with sqlite3.connect(self.config["DB_PATH"]) as conn:
            conn.execute("UPDATE runs SET status='approved' WHERE id=?", (run_id,))
        self.assertEqual(self.operator.get(url + "/export.json").get_json()["run"]["summary"]["merchant_identity"], "not_verified_legacy")
        self.assertIn(",not_verified_legacy", self.operator.get(url + "/export.csv").get_data(as_text=True))

    def test_auth_csrf_expiration_logout_and_throttling(self):
        outsider = self.app.test_client()
        self.assertEqual(outsider.get("/api/runs").status_code, 401)
        self.assertEqual(self.reviewer.post("/api/logout", headers={"Origin": "https://other.example"}).status_code, 403)
        self.assertEqual(self.reviewer.post("/api/logout").status_code, 403)
        good = self.login(outsider, "operator")
        stolen_cookie = good.headers["Set-Cookie"].split(";", 1)[0].split("=", 1)[1]
        self.assertEqual(outsider.post("/api/logout", headers=self.h).status_code, 200)
        outsider.set_cookie("handoffproof_session", stolen_cookie)
        self.assertEqual(outsider.get("/api/me").status_code, 401)
        with sqlite3.connect(self.config["DB_PATH"]) as conn:
            conn.execute("UPDATE sessions SET expires_at=0")
        self.assertEqual(self.operator.get("/api/me").status_code, 401)
        for _ in range(8):
            self.assertEqual(outsider.post("/api/login", json={"role":"operator","password":"incorrect"}, headers=self.h).status_code, 401)
        limited = outsider.post("/api/login", json={"role":"operator","password":"incorrect"}, headers=self.h)
        self.assertEqual(limited.status_code, 429)
        self.assertGreater(int(limited.headers["Retry-After"]), 0)

    def test_concurrent_idempotency(self):
        def submit(i):
            c = self.app.test_client()
            self.login(c, "operator")
            res = self.upload(c, label=f"Retry {i}")
            return res.status_code, res.get_json()
        with ThreadPoolExecutor(max_workers=5) as pool:
            results = list(pool.map(submit, range(10)))
        self.assertEqual([c for c, _ in results].count(201), 1)
        self.assertEqual(len({b["id"] for _, b in results}), 1)
        self.assertEqual(self.operator.get("/api/runs").get_json()["total"], 1)

    def test_bad_input_closed_and_query_limits(self):
        self.assertEqual(self.upload(bill_bytes=b"invalid").status_code, 422)
        self.assertEqual(self.upload(ledger_bytes=b"x" * (8 * 1024 * 1024 + 1)).status_code, 413)
        self.assertEqual(self.operator.get("/api/runs?limit=201").status_code, 400)
        self.assertEqual(self.operator.get("/api/runs").get_json()["total"], 0)
        self.assertEqual(self.operator.get("/healthz").status_code, 200)
        with self.operator.get("/") as home:
            self.assertEqual(home.headers.get("X-Content-Type-Options"), "nosniff")


if __name__ == "__main__":
    unittest.main()
