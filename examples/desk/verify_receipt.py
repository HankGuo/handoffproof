"""Verify the consistency of a Desk v3 JSON close receipt without Flask or network access."""
import argparse
import hashlib
import hmac
import json
import re
from pathlib import Path

try:
    from .engine import CLOSE_POLICY, MAX_BYTES, reconcile
except ImportError:
    from engine import CLOSE_POLICY, MAX_BYTES, reconcile


MAX_RECEIPT_BYTES = 32 * 1024 * 1024


def canonical(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False)


def hash_text(value):
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def matches(actual, expected):
    return isinstance(expected, str) and bool(re.fullmatch(r"[0-9a-f]{64}", expected)) and hmac.compare_digest(actual, expected)


def unique_keys(pairs):
    value = {}
    for key, item in pairs:
        if key in value:
            raise ValueError("Duplicate JSON key")
        value[key] = item
    return value


def _verified_run(raw, expected_sha256):
    if len(raw) > MAX_RECEIPT_BYTES:
        raise ValueError("Receipt exceeds the 32 MiB verifier limit")
    obj = json.loads(raw.decode("utf-8"), object_pairs_hook=unique_keys)
    if not isinstance(obj, dict) or obj.get("format") != "handoffproof-desk/v3":
        raise ValueError("Expected a Desk v3 receipt")
    run = obj.get("run")
    if not isinstance(run, dict) or obj.get("review_status") != "approved" or run.get("status") != "approved":
        raise ValueError("Receipt was not approved")
    if not matches(hash_text(canonical(run)), obj.get("integrity_sha256")):
        raise ValueError("Receipt integrity checksum mismatch")
    snapshot = dict(run)
    seal = snapshot.pop("seal", None)
    if not isinstance(seal, dict) or seal.get("status") != "sealed":
        raise ValueError("Receipt has no bound approval")
    checksum = hash_text(canonical(snapshot))
    if not matches(checksum, seal.get("snapshot_sha256")):
        raise ValueError("Snapshot checksum mismatch")
    reviewed = seal.get("reviewed_revision")
    events = run.get("audit")
    if type(reviewed) is not int or not isinstance(events, list) or len(events) < 2:
        raise ValueError("Missing review revision or approval event")
    reviewed_event, latest = events[-2:]
    if (not isinstance(reviewed_event, dict) or not isinstance(latest, dict)
            or reviewed_event.get("id") != reviewed or latest.get("id") != run.get("revision")
            or latest.get("action") != "approved" or latest.get("actor") != "reviewer"
            or not isinstance(latest.get("detail"), dict)
            or latest["detail"].get("reviewed_revision") != reviewed):
        raise ValueError("Approval event does not bind the reviewed revision")
    if expected_sha256 is not None and not matches(checksum, expected_sha256):
        raise ValueError("Snapshot does not match the independently supplied digest")
    return run, checksum


def verify(raw, expected_sha256=None):
    return _verified_run(raw, expected_sha256)[1]


def verify_sources(raw, statement, ledger, expected_sha256=None):
    """Replay the domain engine, not human exception decisions."""
    run, checksum = _verified_run(raw, expected_sha256)
    summary = run.get("summary")
    if not isinstance(summary, dict) or summary.get("close_policy") != CLOSE_POLICY:
        raise ValueError("Receipt does not use the supported exact-cents close policy")
    inputs = run.get("inputs")
    if not isinstance(inputs, dict):
        raise ValueError("Receipt has no source digests")
    for side, data, name in (("left", statement, "WeChat"), ("right", ledger, "ERP")):
        if not isinstance(data, bytes) or not data or len(data) > MAX_BYTES:
            raise ValueError(f"{name} source is empty or exceeds the replay size limit")
        binding = inputs.get(side)
        if not isinstance(binding, dict) or not matches(hashlib.sha256(data).hexdigest(), binding.get("sha256")):
            raise ValueError(f"{name} original bytes do not match the receipt")
    result = reconcile(statement, ledger, period=run.get("period"), tolerance_cents=CLOSE_POLICY["tolerance_cents"])
    expected_summary = {**result["summary"], "close_policy": CLOSE_POLICY}
    if canonical(summary) != canonical(expected_summary) or canonical(inputs) != canonical(result["inputs"]):
        raise ValueError("Replayed totals or source metadata disagree with the sealed run")
    recorded = run.get("issues")
    if not isinstance(recorded, list) or any(not isinstance(issue, dict) for issue in recorded):
        raise ValueError("Receipt exception evidence is malformed")
    findings = [
        {key: value for key, value in issue.items() if key not in {"state", "note", "reason_code"}}
        for issue in recorded
    ]
    if canonical(findings) != canonical(result["issues"]):
        raise ValueError("Replayed findings disagree with the sealed run")
    return checksum


def read_source(path):
    with path.open("rb") as source:
        return source.read(MAX_BYTES + 1)


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("receipt", type=argparse.FileType("rb"))
    cli.add_argument("--expected-sha256", help="Optional snapshot digest obtained separately from a trusted channel")
    cli.add_argument("--statement", type=Path, help="Original WeChat ALL export (required with --ledger)")
    cli.add_argument("--ledger", type=Path, help="Original ERP export (required with --statement)")
    args = cli.parse_args()
    replay = args.statement is not None
    if replay != (args.ledger is not None):
        cli.error("--statement and --ledger must be supplied together")
    try:
        with args.receipt as receipt:
            raw = receipt.read(MAX_RECEIPT_BYTES + 1)
        checksum = (verify_sources(raw, read_source(args.statement), read_source(args.ledger), args.expected_sha256)
                    if replay else verify(raw, args.expected_sha256))
    except (ValueError, OSError, RecursionError) as exc:
        cli.exit(1, f"Cannot verify close receipt: {exc}\n")
    if replay:
        print(f"Replayed Desk close receipt against both original source files: {checksum}")
        print("Replayed computed findings only; not a signature, source authentication, or review of human decisions.")
    else:
        print(f"Consistent Desk close receipt: {checksum} (not a signature or source authentication)")


if __name__ == "__main__":
    main()
