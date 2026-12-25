"""Vercel entrypoint for the IAF Group Y homework app (Flask).

The app lives in iaf_app/server.py and is served under the /iaf sub-path
(student URL: /iaf/, teacher URL: /iaf/teacher). vercel.json rewrites
/iaf/* to this function. Student data is stored in Supabase (DATABASE_URL).
"""
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "iaf_app"))

os.environ.setdefault("APP_BASE", "/iaf")

from server import app  # noqa: E402,F401  (Flask WSGI application)
