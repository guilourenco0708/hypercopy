"""Executores: PaperExecutor (simulação) e LiveExecutor (ordens reais via SDK oficial)."""
from __future__ import annotations

import json
import math
import os

from .config import Config
from .hl_client import HLInfo, parse_user_state

TAKER_FEE = 0.00045


class PaperExecutor:
    """Simula uma conta perp em cross margin com preços médios reais."""

    is_live = False

    def __init__(self, start_equity: float, state_path: str | None = None, fee: float = TAKER_FEE,
                 slip: float = 0.0005):
        self.start_equity = start_equity
        self.cash = start_equity          # capital depositado + PnL realizado - fees
        self.pos: dict[str, dict] = {}    # coin -> {size, entry}
        self.fee = fee
        self.slip = slip
        self.fees_paid = 0.0
        self.realized = 0.0
        self.state_path = state_path
        self._load()

    # ---------- persistência ----------
    def _load(self) -> None:
        if not self.state_path or not os.path.exists(self.state_path):
            return
        try:
            with open(self.state_path, encoding="utf-8") as f:
                s = json.load(f)
            self.cash = s["cash"]
            self.pos = s["pos"]
            self.fees_paid = s.get("fees_paid", 0.0)
            self.realized = s.get("realized", 0.0)
            self.start_equity = s.get("start_equity", self.start_equity)
        except (OSError, ValueError, KeyError):
            pass

    def save(self) -> None:
        if not self.state_path:
            return
        tmp = self.state_path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump({"cash": self.cash, "pos": self.pos, "fees_paid": self.fees_paid,
                       "realized": self.realized, "start_equity": self.start_equity}, f)
        os.replace(tmp, self.state_path)

    # ---------- leitura ----------
    def equity(self, mids: dict[str, float]) -> float:
        return self.cash + sum(p["size"] * (mids.get(c, p["entry"]) - p["entry"]) for c, p in self.pos.items())

    def sizes(self, mids: dict[str, float] | None = None) -> dict[str, float]:
        return {c: p["size"] for c, p in self.pos.items()}

    def positions(self, mids: dict[str, float]) -> list[dict]:
        out = []
        for c, p in self.pos.items():
            px = mids.get(c, p["entry"])
            out.append({"coin": c, "size": p["size"], "entry": p["entry"], "mark": px,
                        "notional": p["size"] * px, "upnl": p["size"] * (px - p["entry"])})
        return out

    # ---------- escrita ----------
    def set_leverage(self, coin: str, leverage: int) -> None:
        pass

    def market_order(self, coin: str, is_buy: bool, size: float, px: float) -> dict:
        fill = px * (1 + self.slip if is_buy else 1 - self.slip)
        fee = size * fill * self.fee
        self.cash -= fee
        self.fees_paid += fee
        signed = size if is_buy else -size
        p = self.pos.get(coin, {"size": 0.0, "entry": 0.0})
        old, entry = p["size"], p["entry"]
        new = old + signed
        realized = 0.0
        if old == 0 or (old > 0) == (signed > 0):
            entry = (old * entry + signed * fill) / new
        else:
            closing = min(abs(signed), abs(old))
            realized = closing * (fill - entry) * (1 if old > 0 else -1)
            if abs(signed) > abs(old):
                entry = fill  # inverteu o lado
        self.cash += realized
        self.realized += realized
        if abs(new) < 1e-12:
            self.pos.pop(coin, None)
        else:
            self.pos[coin] = {"size": new, "entry": entry}
        return {"ok": True, "avg_px": fill, "filled": size, "fee": fee, "realized": realized}

    def close(self, coin: str, px: float) -> dict:
        p = self.pos.get(coin)
        if not p:
            return {"ok": True, "filled": 0}
        return self.market_order(coin, p["size"] < 0, abs(p["size"]), px)


class LiveExecutor:
    """Ordens reais via hyperliquid-python-sdk (assinatura EIP-712 oficial)."""

    is_live = True

    def __init__(self, cfg: Config, info: HLInfo):
        from eth_account import Account
        from hyperliquid.exchange import Exchange
        from hyperliquid.utils import constants

        base = constants.MAINNET_API_URL if cfg.network == "mainnet" else constants.TESTNET_API_URL
        wallet = Account.from_key(cfg.private_key)
        self.address = (cfg.account_address or wallet.address).lower()
        self.exchange = Exchange(wallet, base, account_address=self.address)
        self.info = info
        self.slippage = cfg.slippage
        self._leverage_set: set[str] = set()
        self._cache: dict | None = None
        self.start_equity = None
        self.fees_paid = 0.0
        self.realized = 0.0

    def refresh(self) -> dict:
        self._cache = parse_user_state(self.info.user_state(self.address))
        if self.start_equity is None:
            self.start_equity = self._cache["equity"]
        return self._cache

    def equity(self, mids: dict[str, float]) -> float:
        return self.refresh()["equity"]

    def sizes(self, mids: dict[str, float] | None = None) -> dict[str, float]:
        st = self._cache or self.refresh()
        return {c: p["size"] for c, p in st["positions"].items()}

    def positions(self, mids: dict[str, float]) -> list[dict]:
        st = self._cache or self.refresh()
        return [{"coin": c, "size": p["size"], "entry": p["entry"], "mark": mids.get(c, p["entry"]),
                 "notional": p["notional"], "upnl": p["upnl"]} for c, p in st["positions"].items()]

    def save(self) -> None:
        pass

    def set_leverage(self, coin: str, leverage: int) -> None:
        if coin in self._leverage_set:
            return
        self.exchange.update_leverage(leverage, coin, is_cross=True)
        self._leverage_set.add(coin)

    @staticmethod
    def _parse(res: dict) -> dict:
        if not isinstance(res, dict) or res.get("status") != "ok":
            return {"ok": False, "error": str(res)}
        statuses = res.get("response", {}).get("data", {}).get("statuses", [])
        for st in statuses:
            if "error" in st:
                return {"ok": False, "error": st["error"]}
            filled = st.get("filled")
            if filled:
                return {"ok": True, "avg_px": float(filled["avgPx"]), "filled": float(filled["totalSz"]),
                        "fee": None, "realized": None}
        return {"ok": False, "error": "ordem não executada (IOC sem liquidez?)"}

    def market_order(self, coin: str, is_buy: bool, size: float, px: float) -> dict:
        res = self.exchange.market_open(coin, is_buy, size, None, self.slippage)
        self._cache = None
        return self._parse(res)

    def close(self, coin: str, px: float) -> dict:
        res = self.exchange.market_close(coin, slippage=self.slippage)
        self._cache = None
        return self._parse(res) if res else {"ok": True, "filled": 0}


def leverage_for(coin_meta: dict, cfg: Config) -> int:
    return max(1, min(int(math.ceil(cfg.max_leverage)), int(coin_meta.get("maxLeverage", 3))))
