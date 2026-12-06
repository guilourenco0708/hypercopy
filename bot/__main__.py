"""Arranque: python -m bot"""
import logging

import uvicorn

from .config import Config
from .server import create_app


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    cfg = Config.from_env()
    if cfg.mode == "live":
        logging.warning("MODO LIVE (%s): o bot vai enviar ordens reais.", cfg.network)
    if cfg.host not in ("127.0.0.1", "localhost") and not cfg.dashboard_token:
        raise SystemExit("Dashboard exposto fora de localhost sem DASHBOARD_TOKEN. Define um token no .env.")
    app = create_app(cfg)
    print(f"\n  Dashboard: http://{cfg.host}:{cfg.port}\n")
    uvicorn.run(app, host=cfg.host, port=cfg.port, log_level="warning")


if __name__ == "__main__":
    main()
