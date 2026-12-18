"""Exact-charge WeChat Pay ALL vs. explicitly scoped merchant ledger."""
import csv
import hashlib
import io
import json
import re
from collections import defaultdict
from datetime import date, datetime

try:
    from .xlsx_reader import OLE, ZIP, WorkbookInputError, workbook_rows
except ImportError:
    from xlsx_reader import OLE, ZIP, WorkbookInputError, workbook_rows

ALL_HEADER = "交易时间,公众账号ID,商户号,特约商户号,设备号,微信订单号,商户订单号,用户标识,交易类型,交易状态,付款银行,货币种类,应结订单金额,代金券金额,微信退款单号,商户退款单号,退款金额,充值券退款金额,退款类型,退款状态,商品名称,商户数据包,手续费,费率,订单金额,申请退款金额,费率备注".split(",")
FOOTER = "总交易单数,应结订单总金额,退款总金额,充值券退款总金额,手续费总金额,订单总金额,申请退款总金额".split(",")
LEDGER = "event_date,kind,order_id,refund_id,amount,currency,merchant_id".split(",")
TOTAL_FIELDS = (12, 16, 17, 22, 24, 25)
CLOSE_POLICY = {"id": "exact-cents-v1", "tolerance_cents": 0}
MAX_BYTES = 16 * 1024 * 1024
MAX_ROWS = 100_000
MONEY = re.compile(r"-?[0-9]{1,13}(?:\.[0-9]{1,2})?\Z")
IDENTIFIER = re.compile(r"[A-Za-z0-9_][A-Za-z0-9_.|*-]{0,63}\Z")
MERCHANT_ID = re.compile(r"[0-9]{8,10}\Z")
ISO_DAY = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}\Z")
TS = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}:[0-9]{2}\Z")
CODES = ("duplicate_left", "duplicate_right", "missing_left", "missing_right", "amount_mismatch")


class InputError(ValueError):
    """Input is outside the supported reconciliation scope."""


def _error(source, line, detail):
    return InputError(f"{source} line {line}: {detail}")


def _cents(value, source, line, *, signed=False):
    # The official ALL example formats fees at five decimals, with extra zeroes.
    if signed and re.fullmatch(r"-?[0-9]{1,13}\.[0-9]{2}0{1,10}", value):
        value = value[:value.index(".") + 3]
    if not MONEY.fullmatch(value) or (value.startswith("-") and not signed):
        raise _error(source, line, "invalid amount (use yuan, up to 13 integer and two decimal digits)")
    whole, _, fraction = value.lstrip("-").partition(".")
    return (-1 if value.startswith("-") else 1) * (int(whole) * 100 + int(fraction.ljust(2, "0")))


def _rows(data, source):
    if not isinstance(data, bytes) or not data or len(data) > MAX_BYTES:
        raise InputError(f"{source}: expected nonempty bytes, up to {MAX_BYTES} bytes")
    if data.startswith((ZIP, OLE)):
        try:
            yield from workbook_rows(data, source, max_rows=MAX_ROWS + (3 if source == "WeChat" else 1),
                                     max_cols=len(ALL_HEADER if source == "WeChat" else LEDGER), footer=FOOTER)
        except WorkbookInputError as exc:
            raise InputError(f"{source}: {exc}") from exc
        return
    try:
        try:
            content = data.decode("utf-8-sig")
        except UnicodeDecodeError:
            if data.startswith(b"\xef\xbb\xbf"):
                raise
            content = data.decode("gb18030")
    except UnicodeDecodeError as exc:
        raise InputError(f"{source}: expected UTF-8 or GB18030 CSV") from exc
    if "\0" in content:
        raise InputError(f"{source}: NUL byte in CSV")
    reader = csv.reader(io.StringIO(content, newline=""), strict=True)
    try:
        for i, row in enumerate(reader):
            if i > MAX_ROWS + 2:
                raise _error(source, reader.line_num, "row limit exceeded")
            yield reader.line_num, row
    except csv.Error as exc:
        raise _error(source, reader.line_num, "malformed CSV") from exc


def _cells(row):
    return [cell[1:] if cell.startswith("`") else cell for cell in row]


def _ledger(data, period):
    source = "ERP"
    stream = iter(_rows(data, source))
    if next(stream, (0, None))[1] != LEDGER:
        raise _error(source, 1, "expected canonical seven-column ledger header with merchant_id")
    rows = defaultdict(list)
    count = 0
    merchant = None
    for line, cells in stream:
        count += 1
        if count > MAX_ROWS or len(cells) != len(LEDGER):
            raise _error(source, line, "invalid row width or row limit exceeded")
        day, kind, order, refund, amount, currency, row_merchant = cells
        if not MERCHANT_ID.fullmatch(row_merchant):
            raise _error(source, line, "merchant_id must be 8–10 ASCII digits")
        if merchant is not None and row_merchant != merchant:
            raise _error(source, line, "expected only one ERP merchant_id")
        merchant = row_merchant
        if day != period or currency != "CNY":
            raise _error(source, line, "event date or currency outside run scope")
        if not IDENTIFIER.fullmatch(order):
            raise _error(source, line, "invalid merchant order ID")
        if kind not in ("payment", "refund") or (kind == "payment" and refund) or (kind == "refund" and (not IDENTIFIER.fullmatch(refund) or refund == "0")):
            raise _error(source, line, "invalid event kind or refund ID")
        rows[kind, order, refund].append((line, _cents(amount, source, line)))
    if merchant is None:
        raise InputError("ERP: no detail rows; cannot verify merchant_id")
    return rows, count, merchant


def _wechat(data, period):
    source = "WeChat"
    stream = iter(_rows(data, source))
    if next(stream, (0, None))[1] != ALL_HEADER:
        raise _error(source, 1, "expected official merchant ALL transaction bill header")
    rows = defaultdict(list)
    totals = [0] * len(TOTAL_FIELDS)
    merchant = None
    count = 0
    footer = False
    for line, raw in stream:
        if raw == FOOTER:
            footer = True
            break
        count += 1
        if count > MAX_ROWS or len(raw) != len(ALL_HEADER):
            raise _error(source, line, "invalid detail width or row limit exceeded")
        a = _cells(raw)
        day, current_merchant, submerchant = a[0], a[2], a[3]
        try:
            if not TS.fullmatch(day) or datetime.strptime(day, "%Y-%m-%d %H:%M:%S").date().isoformat() != period:
                raise ValueError
        except ValueError as exc:
            raise _error(source, line, "bill time outside the requested UTC+8 day") from exc
        if not MERCHANT_ID.fullmatch(current_merchant) or submerchant != "0" or (merchant is not None and current_merchant != merchant):
            raise _error(source, line, "expected one ordinary merchant, no submerchant")
        merchant = current_merchant
        if a[11] != "CNY":
            raise _error(source, line, "expected CNY")
        if not IDENTIFIER.fullmatch(a[6]):
            raise _error(source, line, "invalid merchant order ID")
        amounts = [_cents(a[i], source, line, signed=i == 22) for i in TOTAL_FIELDS]
        for index, amount in enumerate(amounts):
            totals[index] += amount
        if a[9] == "SUCCESS":
            if a[14:16] != ["0","0"] or a[19] or any(amounts[i] for i in (1,2,5)):
                raise _error(source, line, "success row contains refund fields")
            kind, refund, cents = "payment", "", amounts[4]
        elif a[9] == "REFUND" and a[19] == "SUCCESS":
            if not IDENTIFIER.fullmatch(a[15]) or a[15] == "0" or not a[14] or a[14] == "0" or amounts[0] or amounts[4]:
                raise _error(source, line, "invalid successful refund row")
            kind, refund, cents = "refund", a[15], amounts[5]
        else:
            raise _error(source, line, "unsupported trade status or refund not marked SUCCESS on bill")
        rows[kind, a[6], refund].append((line, cents))
    if not footer:
        raise InputError(f"{source}: missing official ALL totals footer")
    line, values = next(stream, (line + 1, []))
    values = _cells(values)
    if len(values) != len(FOOTER) or not re.fullmatch(r"[0-9]{1,6}", values[0]) or int(values[0]) != count:
        raise _error(source, line, "footer count does not match detail rows")
    if [_cents(v, source, line, signed=i == 3) for i, v in enumerate(values[1:])] != totals:
        raise _error(source, line, "footer amount totals do not match detail rows")
    if next(stream, None) is not None:
        raise _error(source, line + 1, "unexpected data after footer")
    if merchant is None:
        raise InputError("WeChat: no detail rows; cannot verify merchant ID")
    return rows, count, merchant


def _sha(data):
    return hashlib.sha256(data).hexdigest()


def reconcile(left: bytes, right: bytes, *, period: str, tolerance_cents: int = 0) -> dict:
    """Left: official ALL bill. Right: matching seven-column ERP ledger.

    Matching keys use event kind, merchant order and merchant refund number.
    A duplicate side takes precedence; it is never resolved by picking a row.
    Result metadata has hashes, not filenames, merchant numbers or payer fields.
    """
    try:
        if not isinstance(period, str) or not ISO_DAY.fullmatch(period):
            raise ValueError
        date.fromisoformat(period)
    except ValueError as exc:
        raise InputError("period must be a valid ISO YYYY-MM-DD date (UTC+8)") from exc
    if type(tolerance_cents) is not int or not 0 <= tolerance_cents <= 100_000_000:
        raise InputError("tolerance_cents must be an integer from 0 to 100000000")
    a, count_a, merchant_a = _wechat(left, period)
    b, count_b, merchant_b = _ledger(right, period)
    if merchant_a != merchant_b:
        raise InputError("ERP merchant_id does not match the WeChat bill merchant ID")
    issue_counts = dict.fromkeys(CODES, 0)
    issues = []
    matched = 0
    for key in sorted(a.keys() | b.keys()):
        x, y = a.get(key, []), b.get(key, [])
        v = x[0][1] if len(x) == 1 else None
        w = y[0][1] if len(y) == 1 else None
        codes = [code for code, side in zip(CODES[:2], (x,y)) if len(side) > 1]
        if not x:
            codes.append("missing_left")
        if not y:
            codes.append("missing_right")
        if not codes:
            if abs(v - w) <= tolerance_cents:
                matched += 1
                continue
            codes.append("amount_mismatch")
        kind, order_id, refund_id = key
        for code in codes:
            issue_counts[code] += 1
            token = json.dumps([period, code, *key], ensure_ascii=True, separators=(",",":")).encode()
            issues.append({"id": _sha(token), "code": code, "kind": kind, "order_id": order_id,
                           "refund_id": refund_id, "left_cents": v, "right_cents": w,
                           "left_lines": [line for line, _ in x], "right_lines": [line for line, _ in y]})
    return {"summary": {"period": period, "tolerance_cents": tolerance_cents,
                        "merchant_identity": "source_ids_match",
                        "left_rows": count_a, "right_rows": count_b, "matched": matched,
                        "issue_count": len(issues), "clean": not issues, "counts": issue_counts},
            "issues": issues, "inputs": {"left": {"sha256": _sha(left), "rows": count_a},
                                        "right": {"sha256": _sha(right), "rows": count_b}}}
