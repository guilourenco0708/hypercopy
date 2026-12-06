"""API + dashboard (FastAPI). O motor corre numa thread em background."""
from __future__ import annotations

import hmac
import os
import threading
from contextlib import asynccontextmanager

from fastapi import FastAPI, Header, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from .config import Config
from .engine import Engine

DASHBOARD_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "dashboard")


def create_app(cfg: Config) -> FastAPI:
    engine = Engine(cfg)

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        t = threading.Thread(target=engine.run_forever, name="engine", daemon=True)
        t.start()
        yield
        engine.stop()

    app = FastAPI(title="Hyperliquid Copy Bot", lifespan=lifespan, docs_url=None, redoc_url=None)

    def check(token: str | None) -> None:
        if cfg.dashboard_token and not hmac.compare_digest(token or "", cfg.dashboard_token):
            raise HTTPException(status_code=401, detail="token inválido")

    class Command(BaseModel):
        action: str

    @app.get("/api/state")
    def state(x_token: str | None = Header(default=None)):
        check(x_token)
        return engine.snapshot()

    @app.post("/api/control")
    def control(cmd: Command, x_token: str | None = Header(default=None)):
        check(x_token)
        try:
            return {"result": engine.command(cmd.action)}
        except ValueError as e:
            raise HTTPException(status_code=400, detail=str(e)) from e

    @app.get("/")
    def index():
        return FileResponse(os.path.join(DASHBOARD_DIR, "index.html"))

    app.mount("/", StaticFiles(directory=DASHBOARD_DIR), name="dashboard")
    app.state.engine = engine
    return app
