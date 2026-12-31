"""Gunicorn entry point; initialization fails closed on missing configuration."""
import os

from server import create_app

os.umask(0o077)
app = create_app()
