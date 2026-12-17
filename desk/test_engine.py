import csv
import io
import unittest
from decimal import Decimal

try:
    from .engine import ALL_HEADER, FOOTER, LEDGER, TOTAL_FIELDS, InputError, reconcile
except ImportError:
    from engine import ALL_HEADER, FOOTER, LEDGER, TOTAL_FIELDS, InputError, reconcile

DAY = "2026-12-16"


def csv_bytes(rows, encoding="utf-8"):
    out = io.StringIO(newline="")
    csv.writer(out, lineterminator="\r\n").writerows(rows)
    return out.getvalue().encode(encoding)


def pay(order, gross="100.00"):
    result = ["0"] * len(ALL_HEADER)
    vals = {0: f"{DAY} 10:15:00", 1: "DEMO-APP", 2: "12345678", 5: "wx-fake-pay", 6: order, 7: "FAKE-PAYER", 8: "JSAPI",
            9: "SUCCESS", 11: "CNY", 12: "91.00", 13: "9.00", 18: "", 19: "", 20: "演示商品,不要写入结果", 22: "0.32", 24: gross}
    for k, v in vals.items():
        result[k] = v
    return result


def refund(order, number, gross="17.53"):
    result = pay(order, "0.00")
    vals = {9: "REFUND", 12: "0.00", 13:"0.00", 14:"wx-fake-refund", 15:number, 16:"15.20",
            17:"2.07", 18:"ORIGINAL", 19:"SUCCESS", 22:"-0.17", 25:gross}
    for k, v in vals.items():
        result[k] = v
    return result


def bill(rows, encoding="utf-8", footer_override=None):
    totals = [sum(Decimal(row[i]) for row in rows) for i in TOTAL_FIELDS]
    footer = footer_override or [str(len(rows)), *(f"{x:.2f}" for x in totals)]
    quote = lambda cells: ["`" + x for x in cells]
    return csv_bytes([ALL_HEADER, *map(quote, rows), FOOTER, quote(footer)], encoding)


def ledger(rows, encoding="utf-8", *, merchant="12345678"):
    return csv_bytes([LEDGER, *[(DAY, kind, order, refund_id, amount, "CNY", merchant) for kind, order, refund_id, amount in rows]], encoding)


class Reconciler(unittest.TestCase):
    def test_gross_multiple_partial_refunds_no_pii(self):
        lhs = bill([pay("ORD"), refund("ORD","RF-A"), refund("ORD","RF-B","22.04")],"gb18030")
        rhs = ledger([("payment","ORD","","100"),("refund","ORD","RF-A","17.53"),("refund","ORD","RF-B","22.04")],"utf-8-sig")
        out = reconcile(lhs,rhs,period=DAY)
        self.assertTrue(out["summary"]["clean"])
        self.assertEqual(out["summary"]["matched"], 3)
        self.assertNotIn("FAKE-PAYER", str(out))
        self.assertNotIn("12345678", str(out))
        self.assertEqual(out["summary"]["merchant_identity"], "source_ids_match")
        self.assertEqual(out, reconcile(lhs,rhs,period=DAY))

    def test_amount_issue_and_tolerance(self):
        lhs = bill([refund("ORD","RF")])
        rhs = ledger([("refund","ORD","RF","15.20")])
        out = reconcile(lhs,rhs,period=DAY,tolerance_cents=232)
        issue = out["issues"][0]
        self.assertEqual((issue["code"],issue["left_cents"],issue["right_cents"]), ("amount_mismatch",1753,1520))
        self.assertTrue(reconcile(lhs,rhs,period=DAY,tolerance_cents=233)["summary"]["clean"])

    def test_equal_totals_do_not_mask_duplicate_or_missing(self):
        lhs = bill([pay("ORD-A"),pay("ORD-B"),pay("ORD-C")])
        rhs = ledger([("payment","ORD-A","","100"),("payment","ORD-A","","100"),("payment","ORD-D","","100")])
        out = reconcile(lhs,rhs,period=DAY)
        self.assertEqual([i["code"] for i in out["issues"]],["duplicate_right","missing_right","missing_right","missing_left"])
        self.assertEqual(out["issues"][0]["right_lines"], [2,3])
        self.assertIsNone(out["issues"][0]["right_cents"])

    def test_declines_refund_state_and_multiple_merchants(self):
        a = refund("ORD","RF")
        a[19] = "PROCESSING"
        with self.assertRaisesRegex(InputError,"refund not marked"):
            reconcile(bill([a]),ledger([]),period=DAY)
        a = pay("ORD-B")
        a[2] = "12345679"
        with self.assertRaisesRegex(InputError,"one ordinary merchant"):
            reconcile(bill([pay("ORD-A"),a]),ledger([]),period=DAY)

    def test_requires_independent_match_between_nonempty_sources(self):
        rows = [("payment", "ORD", "", "100")]
        lhs, rhs = bill([pay("ORD")]), ledger(rows)
        for malformed, message in [
            (csv_bytes([LEDGER[:-1], [DAY, "payment", "ORD", "", "100", "CNY"]]), "seven-column"),
            (ledger(rows, merchant=""), "merchant_id must be"),
            (ledger(rows, merchant="１２３４５６７８"), "merchant_id must be"),
            (ledger(rows, merchant="12345679"), "does not match"),
            (ledger(rows * 2).replace(b"ORD,,100,CNY,12345678", b"ORD,,100,CNY,12345679", 1), "only one ERP"),
            (ledger([]), "ERP: no detail rows"),
        ]:
            with self.subTest(message=message):
                with self.assertRaisesRegex(InputError, message) as exc:
                    reconcile(lhs, malformed, period=DAY)
                self.assertNotIn("12345678", str(exc.exception))
        with self.assertRaisesRegex(InputError, "WeChat: no detail rows"):
            reconcile(bill([]), rhs, period=DAY)
        self.assertTrue(reconcile(lhs, rhs, period=DAY)["summary"]["clean"])

    def test_dates_and_totals_fail_closed(self):
        with self.assertRaisesRegex(InputError,"footer amount"):
            reconcile(bill([pay("ORD")],footer_override=["1","0","0","0","0","0","0"]),ledger([]),period=DAY)
        with self.assertRaisesRegex(InputError,"footer count"):
            reconcile(bill([pay("ORD")],footer_override=["0","0","0","0","0","0","0"]),ledger([]),period=DAY)
        with self.assertRaisesRegex(InputError,"outside the requested"):
            reconcile(bill([pay("ORD")]),ledger([]),period="2026-12-15")
        with self.assertRaises(InputError):
            reconcile(bill([pay("ORD")]),ledger([]),period="2026-02-30")

    def test_rejects_tainted_or_bad_schema(self):
        # Accepted cent integers must survive exact JSON transfer to JS.
        with self.assertRaisesRegex(InputError,"amount"):
            reconcile(bill([pay("ORD")]), ledger([("payment","ORD","","99999999999999.99")]), period=DAY)
        with self.assertRaisesRegex(InputError,"invalid merchant order"):
            reconcile(bill([pay("ORD")]),ledger([("payment","=evil","","1")]),period=DAY)
        with self.assertRaisesRegex(InputError,"amount"):
            reconcile(bill([pay("ORD")]),ledger([("payment","ABC","","1.001")]),period=DAY)
        with self.assertRaisesRegex(InputError,"footer"):
            reconcile(csv_bytes([ALL_HEADER]),ledger([]),period=DAY)
        with self.assertRaisesRegex(InputError,"malformed CSV"):
            reconcile(bill([pay("ORD")]),csv_bytes([LEDGER])+b'"foo',period=DAY)


def xlsx_bytes(rows, *, sheet_count=1, mutate=None):
    from openpyxl import Workbook
    book = Workbook()
    sheet = book.active
    for row in rows:
        sheet.append(row)
    if sheet_count > 1:
        book.create_sheet("Other")
    if mutate:
        mutate(sheet)
    out = io.BytesIO()
    book.save(out)
    book.close()
    return out.getvalue()


class WorkbookReconciler(unittest.TestCase):
    def test_native_excel_mixed_inputs_preserve_hash_and_location(self):
        import hashlib
        from datetime import date, datetime
        payment = pay("ORD-001")
        payment[0] = datetime(2026,12,16,10,15,0)
        payment[24] = 100.00
        payment[22] = "`0.32000"
        payment[26] = None
        lhs = xlsx_bytes([ALL_HEADER, payment, FOOTER, ["`1.0",91,0,0,0.32,100,0]])
        rhs = xlsx_bytes([LEDGER,[date(2026,12,16),"payment","ORD-001",None,99.99,"CNY","12345678"]])
        out = reconcile(lhs,rhs,period=DAY)
        self.assertEqual(out["inputs"]["left"]["sha256"],hashlib.sha256(lhs).hexdigest())
        issue = out["issues"][0]
        self.assertEqual((issue["left_lines"],issue["right_lines"],issue["left_cents"],issue["right_cents"]),([2],[2],10000,9999))
        self.assertTrue(reconcile(lhs,ledger([("payment","ORD-001","","100")]),period=DAY)["summary"]["clean"])

    def test_rejects_formula_boolean_error_numeric_ids_and_ambiguous_cents(self):
        for k, value, error in [(4, "=1+1","formula"), (4, True,"boolean"),(4,"#DIV/0!","error"),(2,12345678901234567,"stored as text"),(4,0.123,"ambiguous"),(6,12345678,"merchant_id must be stored as text")]:
            with self.subTest(value=value):
                cells = [DAY,"payment","ORDER",None,100,"CNY","12345678"]
                cells[k] = value
                with self.assertRaisesRegex(InputError,error):
                    reconcile(bill([pay("ORDER")]),xlsx_bytes([LEDGER,cells]),period=DAY)

    def test_rejects_non_workbooks_hidden_sheets_links_and_bounds(self):
        from zipfile import ZipFile
        def check(data, msg):
            with self.assertRaisesRegex(InputError,msg):
                reconcile(bill([pay("ORDER")]),data,period=DAY)
        check(b"PKTHIS IS NOT A ZIP","native XLSX")
        check(b"\xd0\xcf\x11\xe0","password-protected")
        check(xlsx_bytes([LEDGER],sheet_count=2),"one visible worksheet")
        check(xlsx_bytes([LEDGER],mutate=lambda s:setattr(s["A1"],"hyperlink","https://example.invalid/")),"external relationships")
        check(xlsx_bytes([LEDGER],mutate=lambda s:setattr(s["A100002"],"value","extra")),"row or column bounds")
        out = io.BytesIO()
        with ZipFile(out,"w") as archive:
            for i in range(129):
                archive.writestr(f"{i}.xml","<ignore/>")
        check(out.getvalue(),"expands beyond")


if __name__ == "__main__":
    unittest.main()
