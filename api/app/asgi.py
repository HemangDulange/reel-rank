"""ASGI entry point: `uvicorn api.app.asgi:app`."""

from .main import create_app

app = create_app()
