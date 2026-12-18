"""Persistent single-tenant operator/reviewer workspace for Desk."""
from __future__ import annotations

import argparse
import csv
import hashlib
import hmac
import io
import json
import os
import re
import secrets
import sqlite3
import time
import uuid
from contextlib import contextmanager
from datetime import datetime, timezone
from functools import wraps
from pathlib import Path
from urllib.parse import urlsplit

from flask import Flask, Request, Response, g, jsonify, request, send_from_directory
from werkzeug.exceptions import HTTPException, RequestEntityTooLarge

from engine import InputError, reconcile

BASE = Path(__file__).resolve().parent
COOKIE = "handoffproof_session"
FILE_LIMIT = 8 * 1024 * 1024
REQUEST_LIMIT = 2 * FILE_LIMIT + 64 * 1024
SESSION_LIFETIME = 8 * 60 * 60
LOGIN_WINDOW_SECONDS, LOGIN_ATTEMPTS = 300, 8
MAX_EXCEPTIONS = 10_000
ROLES = ("operator", "reviewer")
SCHEMA_VERSION = 2
CLOSE_POLICY = {"id": "exact-cents-v1", "tolerance_cents": 0}
EXCEPTION_REASONS = ("timing_difference", "documented_adjustment", "other_documented")
CLOSE_RECEIPTS_DDL = """CREATE TABLE close_receipts(
    run_id TEXT PRIMARY KEY REFERENCES runs(id),
    reviewed_revision INTEGER NOT NULL,
    snapshot TEXT NOT NULL, sha256 TEXT NOT NULL
)"""
DDL = (
    """CREATE TABLE runs(
       id TEXT PRIMARY KEY, label TEXT NOT NULL, period TEXT NOT NULL,
       status TEXT NOT NULL CHECK(status IN ('open','approved')),
       summary TEXT NOT NULL, inputs TEXT NOT NULL, fingerprint TEXT NOT NULL UNIQUE,
       created_at TEXT NOT NULL, approved_at TEXT, approval_note TEXT
    )""",
    "CREATE INDEX runs_recent_idx ON runs(created_at DESC, id DESC)",
    """CREATE TABLE issues(
       run_id TEXT NOT NULL REFERENCES runs(id), id TEXT NOT NULL, data TEXT NOT NULL,
       state TEXT NOT NULL CHECK(state IN ('open','waived')), note TEXT,
       reason_code TEXT, PRIMARY KEY(run_id,id)
    )""",
    CLOSE_RECEIPTS_DDL,
    "CREATE INDEX issues_open_idx ON issues(run_id,state)",
    """CREATE TABLE audit(
       id INTEGER PRIMARY KEY, run_id TEXT NOT NULL REFERENCES runs(id), actor TEXT NOT NULL,
       action TEXT NOT NULL, detail TEXT NOT NULL, at TEXT NOT NULL
    )""",
    "CREATE INDEX audit_run_idx ON audit(run_id,id)",
    """CREATE TABLE sessions(
       token_hash TEXT PRIMARY KEY, role TEXT NOT NULL CHECK(role IN ('operator','reviewer')),
       expires_at INTEGER NOT NULL
    )""",
    """CREATE TABLE login_limits(
       key TEXT PRIMARY KEY, attempts INTEGER NOT NULL, expires_at INTEGER NOT NULL
    )""",
)


def now():
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def dumps(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False)


def digest(value: bytes):
    return hashlib.sha256(value).hexdigest()


def open_db(path):
    conn = sqlite3.connect(path, timeout=8, isolation_level=None)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys=ON")
    conn.execute("PRAGMA busy_timeout=8000")
    return conn


@contextmanager
def transaction(conn, *, immediate=True):
    conn.execute("BEGIN IMMEDIATE" if immediate else "BEGIN")
    try:
        yield conn
    except BaseException:
        conn.rollback()
        raise
    else:
        conn.commit()


def init_db(path):
    directory = Path(path).parent
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    # The server and backup utility run with a restrictive umask in deployment.
    conn = open_db(path)
    try:
        conn.execute("PRAGMA journal_mode=WAL")
        with transaction(conn):
            version = conn.execute("PRAGMA user_version").fetchone()[0]
            if version == 0:
                for statement in DDL:
                    conn.execute(statement)
                conn.execute(f"PRAGMA user_version={SCHEMA_VERSION}")
            elif version == 1:
                conn.execute("ALTER TABLE issues ADD COLUMN reason_code TEXT")
                conn.execute(CLOSE_RECEIPTS_DDL)
                conn.execute(f"PRAGMA user_version={SCHEMA_VERSION}")
            elif version != SCHEMA_VERSION:
                raise RuntimeError(f"Unsupported database schema {version}; restore using compatible Desk version")
    finally:
        conn.close()
    Path(path).chmod(0o600)


class ApiError(Exception):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status



class BoundedUpload(io.BytesIO):
    """Avoid temporary plaintext copies of statement uploads."""

    def write(self, data):
        if self.tell() + len(data) > FILE_LIMIT:
            raise RequestEntityTooLarge()
        return super().write(data)


class DeskRequest(Request):
    def _get_file_stream(self, total_content_length, content_type, filename=None, content_length=None):
        if content_length and content_length > FILE_LIMIT:
            raise RequestEntityTooLarge()
        return BoundedUpload()


def config_from_env():
    return {
        "DB_PATH": os.environ.get("DESK_DB", "/data/handoffproof.sqlite3"),
        "SECRET_KEY": os.environ.get("DESK_SECRET", ""),
        "OPERATOR_PASSWORD": os.environ.get("DESK_OPERATOR_PASSWORD", ""),
        "REVIEWER_PASSWORD": os.environ.get("DESK_REVIEWER_PASSWORD", ""),
        "ORIGIN": os.environ.get("DESK_ORIGIN", ""),
    }


def validate_config(config):
    secret = config.get("SECRET_KEY", "")
    passwords = [config.get(role.upper() + "_PASSWORD", "") for role in ROLES]
    if not all(isinstance(x, str) for x in [secret, *passwords]) or len(secret) < 32:
        raise RuntimeError("DESK_SECRET must contain at least 32 characters")
    if any(len(x) < 12 or len(x) > 256 or not x.strip() or any(0xD800 <= ord(c) <= 0xDFFF for c in x) for x in passwords) or len(set(passwords)) != 2:
        raise RuntimeError("Configure distinct DESK_OPERATOR_PASSWORD and DESK_REVIEWER_PASSWORD (12–256 characters)")
    origin = config.get("ORIGIN", "")
    parts = urlsplit(origin)
    if (parts.scheme not in ("http", "https") or not parts.hostname or parts.username is not None
            or parts.path or parts.query or parts.fragment):
        raise RuntimeError("DESK_ORIGIN must be the exact browser origin with no trailing slash")
    try:
        port = parts.port
    except ValueError as exc:
        raise RuntimeError("DESK_ORIGIN has an invalid port") from exc
    if port is not None and not 0 < port < 65536:
        raise RuntimeError("DESK_ORIGIN has an invalid port")
    if parts.scheme == "http" and parts.hostname not in {"localhost", "127.0.0.1", "::1"}:
        raise RuntimeError("Non-loopback deployments must use HTTPS")
    if origin != f"{parts.scheme}://{parts.netloc}" or parts.netloc != parts.netloc.lower():
        raise RuntimeError("DESK_ORIGIN must use the exact normalized browser origin")
    if (parts.scheme == "https" and port == 443) or (parts.scheme == "http" and port == 80):
        raise RuntimeError("Omit default ports from DESK_ORIGIN")
    return parts.scheme == "https"


def get_db():
    if "desk_db" not in g:
        g.desk_db = open_db(g.desk_db_path)
    return g.desk_db


def authenticate(session_key):
    value = request.cookies.get(COOKIE, "")
    if not re.fullmatch(r"[A-Za-z0-9_-]{43}", value):
        return
    g.token_hash = hmac.digest(session_key, value.encode("ascii"), "sha256").hex()
    row = get_db().execute(
        "SELECT role FROM sessions WHERE token_hash=? AND expires_at>?", (g.token_hash, int(time.time()))
    ).fetchone()
    if row is not None:
        g.role = row["role"]


def require(role=None):
    def decorator(func):
        @wraps(func)
        def checked(*args, **kwargs):
            if not getattr(g, "role", None):
                raise ApiError("Not signed in", 401)
            if role is not None and g.role != role:
                raise ApiError("This action is not allowed for your role", 403)
            return func(*args, **kwargs)
        return checked
    return decorator


def json_input():
    value = request.get_json(silent=True)
    if not request.is_json or not isinstance(value, dict):
        raise ApiError("Expected a JSON object")
    return value


def clean_text(value, label, length, *, minimum=1):
    if not isinstance(value, str):
        raise ApiError(f"{label} must be text")
    value = value.strip()
    if not minimum <= len(value) <= length or any((ord(c) < 32 and c not in "\n\t") or 0xD800 <= ord(c) <= 0xDFFF for c in value):
        raise ApiError(f"{label} must contain {minimum}–{length} characters")
    return value


def read_file(field):
    files = request.files.getlist(field)
    if len(files) != 1:
        raise ApiError(f"Supply exactly one {field} file")
    data = files[0].stream.read(FILE_LIMIT + 1)
    if len(data) > FILE_LIMIT:
        raise ApiError(f"{field} exceeds the 8 MiB file limit", 413)
    if not data:
        raise ApiError(f"{field} is empty")
    return data


def run_row(conn, run_id):
    row = conn.execute("SELECT * FROM runs WHERE id=?", (run_id,)).fetchone()
    if row is None:
        raise ApiError("Run not found", 404)
    return row


def run_header(row):
    fields = ("id", "label", "period", "status", "created_at")
    summary = json.loads(row["summary"])
    summary.setdefault("merchant_identity", "not_verified_legacy")
    return {**{field: row[field] for field in fields}, "summary": summary}


def close_policy(row):
    return json.loads(row["summary"]).get("close_policy")


def require_current_policy(row):
    if run_header(row)["summary"]["merchant_identity"] != "source_ids_match":
        raise ApiError("Legacy run has no verified source merchant IDs; re-import both files", 409)
    if close_policy(row) != CLOSE_POLICY:
        raise ApiError("该历史批次未采用当前关账规则，请重新导入两份原始文件。", 409)


def live_run_detail(conn, row):
    run_id = row["id"]
    issues = [
        {**json.loads(issue["data"]), "state": issue["state"], "note": issue["note"], "reason_code": issue["reason_code"]}
        for issue in conn.execute("SELECT * FROM issues WHERE run_id=? ORDER BY rowid", (run_id,))
    ]
    audit = [
        {**dict(entry), "detail": json.loads(entry["detail"])}
        for entry in conn.execute("SELECT id,actor,action,detail,at FROM audit WHERE run_id=? ORDER BY id", (run_id,))
    ]
    return {
        **run_header(row), "inputs": json.loads(row["inputs"]), "issues": issues, "audit": audit,
        "approved_at": row["approved_at"], "approval_note": row["approval_note"],
        "revision": audit[-1]["id"] if audit else None,
    }


def run_detail(conn, run_id):
    row = run_row(conn, run_id)
    seal = conn.execute("SELECT reviewed_revision,snapshot,sha256 FROM close_receipts WHERE run_id=?", (run_id,)).fetchone()
    if seal is not None:
        snapshot = seal["snapshot"]
        if not hmac.compare_digest(digest(snapshot.encode("utf-8")), seal["sha256"]):
            raise ApiError("关账快照完整性校验失败，不能导出。", 500)
        return {**json.loads(snapshot), "seal": {
            "status": "sealed", "reviewed_revision": seal["reviewed_revision"], "snapshot_sha256": seal["sha256"],
        }}
    if row["status"] == "approved" and close_policy(row) == CLOSE_POLICY and run_header(row)["summary"]["merchant_identity"] == "source_ids_match":
        raise ApiError("缺少已审批关账快照，不能导出。", 500)
    return {**live_run_detail(conn, row), "seal": {"status": "legacy_unbound" if row["status"] == "approved" else "draft"}}


def append_event(conn, run_id, actor, action, detail):
    conn.execute(
        "INSERT INTO audit(run_id,actor,action,detail,at) VALUES(?,?,?,?,?)",
        (run_id, actor, action, dumps(detail), now()),
    )


def guard_excel(value):
    if isinstance(value, str) and (value.lstrip().startswith(("=", "+", "-", "@")) or value[:1] in ("\t", "\r", "\n")):
        return "'" + value
    return value


def bounded_int(value, name, minimum, maximum):
    s = str(value)
    if not re.fullmatch(r"[0-9]{1,10}", s):
        raise ApiError(f"{name} must be an integer")
    n = int(s)
    if not minimum <= n <= maximum:
        raise ApiError(f"{name} must be between {minimum} and {maximum}")
    return n


def create_app(config=None):
    app = Flask(__name__, static_folder=str(BASE / "static"), static_url_path="/static")
    app.request_class = DeskRequest
    app.config.from_mapping(config_from_env())
    if config:
        app.config.update(config)
    secure = validate_config(app.config)
    app.config.update(MAX_CONTENT_LENGTH=REQUEST_LIMIT, MAX_FORM_MEMORY_SIZE=256 * 1024, MAX_FORM_PARTS=8)
    origin = app.config["ORIGIN"]
    prefix = app.config["SECRET_KEY"].encode("utf-8")
    password_hashes = {
        role: hmac.digest(prefix, app.config.pop(role.upper() + "_PASSWORD").encode("utf-8"), "sha256")
        for role in ROLES
    }
    session_key = hmac.digest(prefix, b"handoffproof-session-v1" + b"".join(password_hashes[role] for role in ROLES), "sha256")
    init_db(app.config["DB_PATH"])

    @app.before_request
    def prepare():
        g.desk_db_path = app.config["DB_PATH"]
        if request.path.startswith("/api/"):
            if request.method not in ("GET", "HEAD", "OPTIONS") and request.headers.get("Origin") != origin:
                raise ApiError("Request origin does not match DESK_ORIGIN", 403)
            if not (request.path == "/api/runs" and request.method == "POST"):
                request.max_content_length = 16 * 1024
            authenticate(session_key)

    @app.teardown_appcontext
    def close(_exc):
        db = g.pop("desk_db", None)
        if db is not None:
            db.close()

    @app.after_request
    def headers(response):
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("X-Frame-Options", "DENY")
        response.headers.setdefault("Referrer-Policy", "no-referrer")
        if secure:
            response.headers.setdefault("Strict-Transport-Security", "max-age=31536000")
        response.headers.setdefault(
            "Content-Security-Policy",
            "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; "
            "connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
        )
        if request.path.startswith("/api/") or request.path == "/healthz":
            response.headers["Cache-Control"] = "no-store"
        return response

    @app.errorhandler(ApiError)
    def handle_api_error(error):
        return jsonify(error=str(error)), error.status

    @app.errorhandler(HTTPException)
    def handle_http_error(error):
        names = {400: "Bad request", 404: "Endpoint not found", 405: "Method not allowed", 413: "Request too large"}
        return jsonify(error=names.get(error.code, error.name)), error.code

    @app.errorhandler(sqlite3.Error)
    def handle_db_error(error):
        app.logger.error("Database operation failed: %s", type(error).__name__)
        return jsonify(error="Database temporarily unavailable"), 503

    @app.get("/")
    def home():
        return send_from_directory(app.static_folder, "index.html")

    @app.get("/healthz")
    def health():
        get_db().execute("SELECT 1").fetchone()
        return jsonify(status="ok")

    @app.get("/api/me")
    @require()
    def me():
        return jsonify(role=g.role)

    @app.post("/api/login")
    def login():
        data = json_input()
        role, password = data.get("role"), data.get("password")
        valid = (
            isinstance(role, str) and role in ROLES and isinstance(password, str) and len(password) <= 256
            and not any(0xD800 <= ord(c) <= 0xDFFF for c in password)
            and hmac.compare_digest(password_hashes[role], hmac.digest(prefix, password.encode("utf-8"), "sha256"))
        )
        # One window per connecting address shared across worker processes; do not trust X-Forwarded-For.
        source = request.remote_addr or "unknown"
        key, timestamp = digest(source.encode("utf-8")), int(time.time())
        token = None
        with transaction(get_db()) as conn:
            conn.execute("DELETE FROM login_limits WHERE expires_at<=?", (timestamp,))
            record = conn.execute("SELECT attempts,expires_at FROM login_limits WHERE key=?", (key,)).fetchone()
            limited = record is not None and record["attempts"] >= LOGIN_ATTEMPTS
            if not limited and valid:
                conn.execute("DELETE FROM sessions WHERE expires_at<=? OR token_hash=?", (timestamp, getattr(g, "token_hash", "")))
                token = secrets.token_urlsafe(32)
                conn.execute(
                    "INSERT INTO sessions(token_hash,role,expires_at) VALUES(?,?,?)",
                    (hmac.digest(session_key, token.encode("ascii"), "sha256").hex(), role, timestamp + SESSION_LIFETIME),
                )
            elif not limited:
                conn.execute(
                    """INSERT INTO login_limits(key,attempts,expires_at) VALUES(?,?,?)
                       ON CONFLICT(key) DO UPDATE SET attempts=login_limits.attempts+1""",
                    (key, 1, timestamp + LOGIN_WINDOW_SECONDS),
                )
        if limited:
            resp = jsonify(error="Too many sign-in attempts. Try again later.")
            resp.headers["Retry-After"] = str(record["expires_at"] - timestamp)
            return resp, 429
        if token is None:
            raise ApiError("Incorrect role or password", 401)
        resp = jsonify(role=role)
        resp.set_cookie(COOKIE, token, max_age=SESSION_LIFETIME, httponly=True, secure=secure, samesite="Strict", path="/")
        return resp

    @app.post("/api/logout")
    def logout():
        if getattr(g, "token_hash", None):
            get_db().execute("DELETE FROM sessions WHERE token_hash=?", (g.token_hash,))
        resp = jsonify(ok=True)
        resp.delete_cookie(COOKIE, secure=secure, httponly=True, samesite="Strict", path="/")
        return resp

    @app.get("/api/runs")
    @require()
    def runs():
        limit = bounded_int(request.args.get("limit", "50"), "limit", 1, 200)
        offset = bounded_int(request.args.get("offset", "0"), "offset", 0, 10_000_000)
        with transaction(get_db(), immediate=False) as conn:
            total = conn.execute("SELECT count(*) FROM runs").fetchone()[0]
            items = [
                run_header(row) for row in conn.execute(
                    "SELECT * FROM runs ORDER BY created_at DESC,id DESC LIMIT ? OFFSET ?", (limit, offset)
                )
            ]
        return jsonify(runs=items, total=total, limit=limit, offset=offset)

    @app.post("/api/runs")
    @require("operator")
    def create_run():
        if request.mimetype != "multipart/form-data":
            raise ApiError("Expected multipart form data")
        label = clean_text(request.form.get("label"), "label", 100)
        period = clean_text(request.form.get("period"), "period", 10)
        tolerance = bounded_int(request.form.get("tolerance_cents", "0") or "0", "tolerance_cents", 0, 0)
        ledger, statement = read_file("ledger"), read_file("statement")
        fingerprint = digest(dumps([3, digest(ledger), digest(statement), period, CLOSE_POLICY]).encode("utf-8"))
        conn = get_db()
        existing = conn.execute("SELECT id FROM runs WHERE fingerprint=?", (fingerprint,)).fetchone()
        if existing:
            with transaction(conn, immediate=False):
                return jsonify(run_detail(conn, existing["id"]))
        # Compute outside the write transaction; large CSV parsing must not hold a database lock.
        try:
            result = reconcile(statement, ledger, period=period, tolerance_cents=tolerance)
            result["summary"]["close_policy"] = CLOSE_POLICY
        except InputError as exc:
            raise ApiError(str(exc), 422) from exc
        if len(result["issues"]) > MAX_EXCEPTIONS:
            raise ApiError("Too many exceptions; check store/date/source files and split the batch", 422)
        with transaction(conn):
            existing = conn.execute("SELECT id FROM runs WHERE fingerprint=?", (fingerprint,)).fetchone()
            if existing:
                return jsonify(run_detail(conn, existing["id"]))
            run_id = uuid.uuid4().hex
            conn.execute(
                "INSERT INTO runs(id,label,period,status,summary,inputs,fingerprint,created_at) VALUES(?,?,?,'open',?,?,?,?)",
                (run_id, label, period, dumps(result["summary"]), dumps(result["inputs"]), fingerprint, now()),
            )
            conn.executemany(
                "INSERT INTO issues(run_id,id,data,state,note) VALUES(?,?,?,'open',NULL)",
                ((run_id, str(issue["id"]), dumps({**issue, "id": str(issue["id"])})) for issue in result["issues"]),
            )
            append_event(conn, run_id, g.role, "imported", {"issue_count": len(result["issues"]), "fingerprint": fingerprint})
            detail = run_detail(conn, run_id)
        return jsonify(detail), 201

    @app.get("/api/runs/<run_id>")
    @require()
    def detail(run_id):
        with transaction(get_db(), immediate=False) as conn:
            return jsonify(run_detail(conn, run_id))

    @app.post("/api/runs/<run_id>/issues/<issue_id>")
    @require("operator")
    def disposition(run_id, issue_id):
        body = json_input()
        state = body.get("state")
        if state not in ("waived", "open"):
            raise ApiError("state must be waived or open")
        note = clean_text(body.get("note"), "note", 1000)
        reason_code = body.get("reason_code")
        if state == "waived" and reason_code not in EXCEPTION_REASONS:
            raise ApiError("请选一个明确的例外处置类别。")
        if state == "open" and reason_code is not None:
            raise ApiError("重新打开的差异不能同时选择放行类别。")
        with transaction(get_db()) as conn:
            row = run_row(conn, run_id)
            if row["status"] != "open":
                raise ApiError("Approved runs cannot be edited", 409)
            require_current_policy(row)
            previous = conn.execute("SELECT state,note,reason_code FROM issues WHERE run_id=? AND id=?", (run_id, issue_id)).fetchone()
            if previous is None:
                raise ApiError("Issue not found", 404)
            if (previous["state"], previous["note"], previous["reason_code"]) != (state, note, reason_code):
                conn.execute("UPDATE issues SET state=?,note=?,reason_code=? WHERE run_id=? AND id=?", (state, note, reason_code, run_id, issue_id))
                append_event(conn, run_id, g.role, "issue_disposition", {
                    "id": issue_id, "previous_state": previous["state"], "state": state, "note": note, "reason_code": reason_code,
                })
            detail = run_detail(conn, run_id)
        return jsonify(detail)

    @app.post("/api/runs/<run_id>/approve")
    @require("reviewer")
    def approve(run_id):
        body = json_input()
        note = clean_text(body.get("note"), "note", 1000)
        with transaction(get_db()) as conn:
            row = run_row(conn, run_id)
            if row["status"] != "open":
                raise ApiError("Run is already approved", 409)
            require_current_policy(row)
            reviewed_revision = body.get("reviewed_revision")
            latest = conn.execute("SELECT max(id) FROM audit WHERE run_id=?", (run_id,)).fetchone()[0]
            if type(reviewed_revision) is not int or reviewed_revision != latest:
                raise ApiError("复核版本已变化或未指定，请重新读取差异后再批准。", 409)
            if conn.execute("SELECT 1 FROM issues WHERE run_id=? AND state='open' LIMIT 1", (run_id,)).fetchone():
                raise ApiError("Resolve or document all open exceptions before approval", 409)
            conn.execute("UPDATE runs SET status='approved',approved_at=?,approval_note=? WHERE id=?", (now(), note, run_id))
            append_event(conn, run_id, g.role, "approved", {
                "note": note, "reviewed_revision": reviewed_revision, "policy": CLOSE_POLICY["id"],
            })
            snapshot = dumps(live_run_detail(conn, run_row(conn, run_id)))
            conn.execute("INSERT INTO close_receipts(run_id,reviewed_revision,snapshot,sha256) VALUES(?,?,?,?)",
                         (run_id, reviewed_revision, snapshot, digest(snapshot.encode("utf-8"))))
            detail = run_detail(conn, run_id)
        return jsonify(detail)

    @app.get("/api/runs/<run_id>/export.json")
    @require()
    def export_json(run_id):
        with transaction(get_db(), immediate=False) as conn:
            detail = run_detail(conn, run_id)
        receipt = {
            "format": "handoffproof-desk/v3", "run": detail, "review_status": detail["status"],
            "integrity_sha256": digest(dumps(detail).encode("utf-8")),
            "notice": "Internal process record; not an authenticated signature, bank reconciliation, or statutory audit.",
        }
        return attachment(dumps(receipt) + "\n", detail, "json", "application/json")

    @app.get("/api/runs/<run_id>/export.csv")
    @require()
    def export_csv(run_id):
        with transaction(get_db(), immediate=False) as conn:
            detail = run_detail(conn, run_id)
        buf = io.StringIO(newline="")
        writer = csv.writer(buf)
        columns = ("id", "code", "kind", "order_id", "refund_id", "left_cents", "right_cents",
                   "left_lines", "right_lines", "state", "note")
        writer.writerow(["record", "run_id", "period", "review_status", *columns, "merchant_identity",
                         "reason_code", "seal_status", "reviewed_revision", "snapshot_sha256"])
        close_metadata = [detail["seal"].get(key, "") for key in ("status", "reviewed_revision", "snapshot_sha256")]
        identity = detail["summary"]["merchant_identity"]
        ancestry = [detail["id"], detail["period"], detail["status"]]
        writer.writerow(["run", *ancestry, *([""] * (len(columns) - 1)), guard_excel(detail["approval_note"] or ""), identity, "", *close_metadata])
        for issue in detail["issues"]:
            values = [issue.get(name, "") for name in columns]
            writer.writerow(["issue", *ancestry, *(guard_excel(dumps(x) if isinstance(x, list) else x) for x in values), identity, issue.get("reason_code") or "", *close_metadata])
        return attachment("\ufeff" + buf.getvalue(), detail, "csv", "text/csv; charset=utf-8")

    def attachment(content, detail, extension, content_type):
        response = Response(content, content_type=content_type)
        response.headers["Content-Disposition"] = (
            f'attachment; filename="handoffproof-{detail["status"]}-{detail["id"]}.{extension}"'
        )
        return response

    return app


def backup(source, destination):
    src_path, dst_path = Path(source).resolve(), Path(destination).resolve()
    if not src_path.is_file() or src_path == dst_path:
        raise RuntimeError("Backup requires an existing source database and a different destination")
    if not dst_path.parent.is_dir():
        raise RuntimeError("Backup directory does not exist")
    fd = os.open(dst_path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    os.close(fd)
    try:
        src, dst = open_db(str(src_path)), open_db(str(dst_path))
        try:
            src.backup(dst, pages=128, sleep=0.05)
            if dst.execute("PRAGMA integrity_check").fetchone()[0] != "ok":
                raise RuntimeError("Backup did not pass SQLite integrity_check")
        finally:
            dst.close()
            src.close()
    except BaseException:
        dst_path.unlink(missing_ok=True)
        raise


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    subcommands = cli.add_subparsers(dest="command", required=True)
    command = subcommands.add_parser("backup", help="Create an online-consistent SQLite backup")
    command.add_argument("destination")
    args = cli.parse_args()
    if args.command == "backup":
        backup(config_from_env()["DB_PATH"], args.destination)
