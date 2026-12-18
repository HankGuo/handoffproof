"""Verify the consistency of a Desk v3 JSON close receipt without Flask or network access."""
import argparse
import hashlib
import hmac
import json
import re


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


def verify(raw, expected_sha256=None):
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
    return checksum


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("receipt", type=argparse.FileType("rb"))
    cli.add_argument("--expected-sha256", help="Optional snapshot digest obtained separately from a trusted channel")
    args = cli.parse_args()
    try:
        with args.receipt as receipt:
            checksum = verify(receipt.read(MAX_RECEIPT_BYTES + 1), args.expected_sha256)
    except (ValueError, OSError, RecursionError) as exc:
        cli.exit(1, f"Cannot verify close receipt: {exc}\n")
    print(f"Consistent Desk close receipt: {checksum} (not a signature or source authentication)")


if __name__ == "__main__":
    main()
