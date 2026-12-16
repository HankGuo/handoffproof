"""Generate an explicit, private env file; never replace existing credentials."""
import argparse
import os
import secrets
from urllib.parse import urlsplit

parser = argparse.ArgumentParser()
parser.add_argument("--origin", default="http://localhost:8080")
args = parser.parse_args()
u = urlsplit(args.origin)
if (
    u.scheme not in ("http", "https")
    or not u.hostname
    or u.username is not None
    or u.password is not None
    or u.path
    or u.query
    or u.fragment
    or any(c.isspace() for c in args.origin)
    or (u.scheme == "http" and u.hostname not in ("localhost", "127.0.0.1", "::1"))
):
    parser.error("Use an exact HTTPS origin or a local HTTP origin, without a trailing slash.")
with os.fdopen(os.open(".env", os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w") as f:
    f.write(f"DESK_ORIGIN={args.origin}\n")
    for k in ("DESK_SECRET", "DESK_OPERATOR_PASSWORD", "DESK_REVIEWER_PASSWORD"):
        f.write(f"{k}={secrets.token_urlsafe(36)}\n")
print("Created private .env (0600). Retrieve role credentials securely from it; do not commit it.")
