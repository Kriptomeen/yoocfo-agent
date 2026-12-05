"""Phusion Passenger WSGI entrypoint for deploying FastAPI on shared hosting (REG.RU).

Wraps the ASGI FastAPI app with a2wsgi.ASGIMiddleware so Apache mod_passenger
can serve /api/v1/*, /docs, and SPA index.html cleanly while Nginx serves static assets.
"""

from __future__ import annotations

import os
import sys
from pathlib import Path

from a2wsgi import ASGIMiddleware

_THIS_FILE = Path(__file__).resolve()
_BACKEND_DIR = _THIS_FILE.parent
_APP_ROOT = _BACKEND_DIR.parent

if str(_BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(_BACKEND_DIR))

# Ensure relative paths (.env, sqlite:///./data/yoocfo.db) resolve from app root
os.chdir(_APP_ROOT)

from app.main import app as _asgi_app  # noqa: E402

application = ASGIMiddleware(_asgi_app)
