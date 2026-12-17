"""Bounded, offline XLSX value reader for the two reconciliation schemas."""
from datetime import date, datetime, time
from decimal import Decimal, InvalidOperation
from io import BytesIO
import re
from zipfile import ZipFile, is_zipfile

MAX_MEMBERS = 128
MAX_EXPANDED = 64 * 1024 * 1024
MAX_MEMBER = 32 * 1024 * 1024
ZIP = b"PK"
OLE = b"\xd0\xcf\x11\xe0"
COORDINATE = re.compile(r"([A-Z]{1,4})([1-9][0-9]{0,6})\Z")


class WorkbookInputError(ValueError):
    """An unsupported, ambiguous or unsafe workbook."""


def _tag(name):
    return name.rsplit("}", 1)[-1]


def _column(reference):
    n = 0
    for c in reference:
        n = n * 26 + ord(c) - 64
    return n


def _check_archive(data, *, max_rows, max_cols, safe_xml):
    if not is_zipfile(BytesIO(data)):
        raise WorkbookInputError("expected an unencrypted native XLSX workbook")
    with ZipFile(BytesIO(data)) as archive:
        members = archive.infolist()
        if len(members) > MAX_MEMBERS or sum(m.file_size for m in members) > MAX_EXPANDED:
            raise WorkbookInputError("XLSX expands beyond the upload limits")
        names = set()
        for m in members:
            name = m.filename.casefold()
            if name in names or name.startswith("/") or "\\" in name or any(part == ".." for part in name.split("/")):
                raise WorkbookInputError("invalid XLSX archive member")
            names.add(name)
            if m.file_size > MAX_MEMBER or m.flag_bits & 1:
                raise WorkbookInputError("oversized or encrypted XLSX member")
            if any(s in name for s in ("vba", "externallinks", "activex", "embeddings", "macrosheets")):
                raise WorkbookInputError("macros and external links are not supported")
            if m.is_dir():
                continue
            if not name.endswith((".xml", ".rels")):
                raise WorkbookInputError("unsupported XLSX member type")
            sheet = name.startswith("xl/worksheets/") and name.endswith(".xml")
            with archive.open(m) as contents:
                for _, node in safe_xml.iterparse(contents, events=("end",), forbid_dtd=True, forbid_entities=True, forbid_external=True):
                    tag = _tag(node.tag)
                    if tag == "Relationship" and (node.get("TargetMode", "").lower() == "external" or "://" in node.get("Target", "")):
                        raise WorkbookInputError("external relationships are not supported")
                    if tag in ("Override", "Default") and "macro" in node.get("ContentType", "").lower():
                        raise WorkbookInputError("macro-enabled workbook is not supported")
                    if sheet and tag == "c":
                        ref = COORDINATE.fullmatch(node.get("r", ""))
                        if not ref or int(ref.group(2)) > max_rows or _column(ref.group(1)) > max_cols:
                            raise WorkbookInputError("XLSX sheet exceeds its row or column bounds")
                    if sheet and tag == "row" and (not node.get("r", "").isdigit() or len(node.get("r", "")) > 6 or not 1 <= int(node.get("r", "0")) <= max_rows):
                        raise WorkbookInputError("XLSX row index is outside the supported range")
                    node.clear()
        if "[content_types].xml" not in names or "xl/workbook.xml" not in names:
            raise WorkbookInputError("expected a native XLSX workbook")


def _as_text(cell, source, line, index, footer_values):
    value = cell.value
    if value is None:
        return ""
    if cell.data_type in ("f", "e", "b") or isinstance(value, bool):
        raise WorkbookInputError(f"line {line}: formula, error or boolean cell is not supported")
    if isinstance(value, str):
        if "\0" in value:
            raise WorkbookInputError(f"line {line}: NUL in workbook cell")
        return value
    if isinstance(value, (date, datetime)):
        if index != 0 or not isinstance(value, datetime) and source != "ERP":
            raise WorkbookInputError(f"line {line}: date in a non-date cell")
        if isinstance(value, datetime) and (value.tzinfo is not None or value.microsecond or (source == "ERP" and value.time() != time.min)):
            raise WorkbookInputError(f"line {line}: unsupported time precision or non-midnight ERP date")
        return value.strftime("%Y-%m-%d %H:%M:%S") if source == "WeChat" else value.strftime("%Y-%m-%d")
    if isinstance(value, (int, float)):
        if source == "ERP" and index == 6:
            raise WorkbookInputError(f"line {line}: merchant_id must be stored as text")
        identifier = source == "ERP" and index in (2, 3) or source == "WeChat" and not footer_values and index in (5, 6, 14, 15)
        if identifier:
            if source == "WeChat" and index in (14,15) and value == 0:
                return "0"
            raise WorkbookInputError(f"line {line}: order and refund IDs must be stored as text; export again without numeric conversion")
        numeric = (source == "ERP" and index == 4) or (source == "WeChat" and (footer_values or index in (2, 3, 12, 13, 16, 17, 22, 24, 25)))
        if not numeric:
            raise WorkbookInputError(f"line {line}: unexpected numeric cell")
        try:
            decimal = Decimal(str(value))
            canon = decimal.quantize(Decimal("0.01"))
            if not decimal.is_finite() or abs(decimal) >= 10**13 or canon != decimal:
                raise InvalidOperation
        except (InvalidOperation, ValueError):
            raise WorkbookInputError(f"line {line}: ambiguous numeric value; supply decimal text with at most two decimal places") from None
        if (source == "WeChat" and ((footer_values and index == 0) or (not footer_values and index in (2, 3)))) and decimal == decimal.to_integral_value():
            return str(int(decimal))
        return format(canon, "f")
    raise WorkbookInputError(f"line {line}: unsupported cell type")


def workbook_rows(data, source, *, max_rows, max_cols, footer):
    if data.startswith(OLE):
        raise WorkbookInputError("legacy Excel and password-protected workbooks are not supported")
    try:
        from defusedxml import ElementTree as safe_xml
        from openpyxl import load_workbook
    except ImportError:
        raise WorkbookInputError("XLSX reader is unavailable; install the desk dependencies or use CSV") from None
    book = None
    try:
        _check_archive(data, max_rows=max_rows, max_cols=max_cols, safe_xml=safe_xml)
        book = load_workbook(BytesIO(data), read_only=True, data_only=False, keep_links=False, keep_vba=False)
        if len(book.sheetnames) != 1 or len(book.worksheets) != 1 or book.worksheets[0].sheet_state != "visible":
            raise WorkbookInputError("expected exactly one visible worksheet")
        sheet = book.worksheets[0]
        sheet.reset_dimensions()
        footer_values = False
        for line, cells in enumerate(sheet.iter_rows(max_col=max_cols), 1):
            if line > max_rows:
                raise WorkbookInputError("XLSX row limit exceeded")
            parsed = [_as_text(c, source, line, i, footer_values) for i, c in enumerate(cells)]
            if source == "WeChat" and parsed[:len(footer)] == footer and not any(parsed[len(footer):]):
                footer_values = True
                yield line, parsed[:len(footer)]
            elif footer_values and not any(parsed[len(footer):]):
                # Official sample serializes total count as backticked text "45.0".
                count = parsed[0].removeprefix("`")
                if re.fullmatch(r"[0-9]{1,6}\.0{1,2}", count):
                    parsed[0] = count.split(".", 1)[0]
                yield line, parsed[:len(footer)]
            else:
                yield line, parsed
    except WorkbookInputError:
        raise
    except (ValueError, OSError, KeyError, TypeError, OverflowError) as exc:
        raise WorkbookInputError("unsupported or malformed XLSX workbook") from exc
    except Exception as exc:
        raise WorkbookInputError("XLSX archive or XML failed safety checks") from exc
    finally:
        if book is not None:
            book.close()
