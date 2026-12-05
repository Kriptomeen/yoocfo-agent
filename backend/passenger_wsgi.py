"""Phusion Passenger WSGI entrypoint for deploying FastAPI on shared hosting (REG.RU).

Wraps the ASGI FastAPI app with a2wsgi.ASGIMiddleware and runs idempotent tenant
bootstrap once on startup (since a2wsgi does not invoke ASGI lifespan hooks).
"""

from __future__ import annotations

import asyncio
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
from app.services.demo_bootstrap import bootstrap_default_tenants_if_empty  # noqa: E402

if _asgi_app.state.container.settings.enable_demo_bootstrap:
    asyncio.run(bootstrap_default_tenants_if_empty(_asgi_app.state.container))

application = ASGIMiddleware(_asgi_app)
