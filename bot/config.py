"""Configuração lida de variáveis de ambiente (ficheiro .env)."""
from __future__ import annotations

import os
from dataclasses import dataclass, field

try:
    from dotenv import load_dotenv

    load_dotenv()
except ImportError:  # python-dotenv é opcional nos testes
    pass


def _env(name: str, default: str) -> str:
    return os.getenv(name, default).strip()


def _float(name: str, default: float) -> float:
    return float(_env(name, str(default)))


def _int(name: str, default: int) -> int:
    return int(_env(name, str(default)))


def _list(name: str) -> list[str]:
    raw = _env(name, "")
    return [x.strip() for x in raw.split(",") if x.strip()]


@dataclass
class Config:
    # --- Modo de execução ---
    mode: str = "paper"              # paper = simulação | live = ordens reais
    network: str = "mainnet"         # mainnet | testnet (onde o TEU bot executa)
    private_key: str = ""            # chave da API wallet (nunca a chave da carteira principal!)
    account_address: str = ""        # endereço da conta principal (se usares API wallet)

    # --- Seleção de traders ---
    top_n: int = 5
    min_account_value: float = 100_000
    min_month_volume: float = 1_000_000
    max_turnover: float = 200        # volume mensal / capital: exclui market makers/HFT
    leader_refresh_minutes: int = 60
    pinned_leaders: list[str] = field(default_factory=list)
    excluded_leaders: list[str] = field(default_factory=list)

    # --- Estratégia / risco ---
    poll_seconds: int = 15
    copy_scale: float = 1.0          # 1.0 = mesma alavancagem média dos líderes
    max_leverage: float = 3.0        # exposição bruta máxima / capital
    max_position_pct: float = 0.35   # exposição máxima por moeda / capital
    min_leaders_agree: int = 1       # nº mínimo de líderes no mesmo sentido
    min_trade_usd: float = 15
    rebalance_threshold: float = 0.15
    max_daily_loss_pct: float = 0.05
    slippage: float = 0.01
    coin_blocklist: list[str] = field(default_factory=list)

    # --- Paper trading ---
    paper_start_equity: float = 10_000

    # --- Dashboard ---
    host: str = "127.0.0.1"
    port: int = 8000
    dashboard_token: str = ""
    data_dir: str = "data"

    @classmethod
    def from_env(cls) -> "Config":
        c = cls(
            mode=_env("MODE", "paper").lower(),
            network=_env("NETWORK", "mainnet").lower(),
            private_key=_env("HL_PRIVATE_KEY", ""),
            account_address=_env("HL_ACCOUNT_ADDRESS", ""),
            top_n=_int("TOP_N", 5),
            min_account_value=_float("MIN_ACCOUNT_VALUE", 100_000),
            min_month_volume=_float("MIN_MONTH_VOLUME", 1_000_000),
            max_turnover=_float("MAX_TURNOVER", 200),
            leader_refresh_minutes=_int("LEADER_REFRESH_MINUTES", 60),
            pinned_leaders=[a.lower() for a in _list("PINNED_LEADERS")],
            excluded_leaders=[a.lower() for a in _list("EXCLUDED_LEADERS")],
            poll_seconds=_int("POLL_SECONDS", 15),
            copy_scale=_float("COPY_SCALE", 1.0),
            max_leverage=_float("MAX_LEVERAGE", 3.0),
            max_position_pct=_float("MAX_POSITION_PCT", 0.35),
            min_leaders_agree=_int("MIN_LEADERS_AGREE", 1),
            min_trade_usd=_float("MIN_TRADE_USD", 15),
            rebalance_threshold=_float("REBALANCE_THRESHOLD", 0.15),
            max_daily_loss_pct=_float("MAX_DAILY_LOSS_PCT", 0.05),
            slippage=_float("SLIPPAGE", 0.01),
            coin_blocklist=[c.upper() for c in _list("COIN_BLOCKLIST")],
            paper_start_equity=_float("PAPER_START_EQUITY", 10_000),
            host=_env("DASHBOARD_HOST", "127.0.0.1"),
            port=_int("DASHBOARD_PORT", 8000),
            dashboard_token=_env("DASHBOARD_TOKEN", ""),
            data_dir=_env("DATA_DIR", "data"),
        )
        c.validate()
        return c

    def validate(self) -> None:
        if self.mode not in ("paper", "live"):
            raise ValueError("MODE tem de ser 'paper' ou 'live'")
        if self.network not in ("mainnet", "testnet"):
            raise ValueError("NETWORK tem de ser 'mainnet' ou 'testnet'")
        if self.mode == "live" and not self.private_key:
            raise ValueError("MODE=live exige HL_PRIVATE_KEY no .env")
        if self.max_leverage <= 0 or self.copy_scale < 0:
            raise ValueError("MAX_LEVERAGE e COPY_SCALE têm de ser positivos")
