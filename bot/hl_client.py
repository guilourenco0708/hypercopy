"""Cliente mínimo (só leitura) para a API pública da Hyperliquid."""
from __future__ import annotations

import time

import requests

API_URLS = {
    "mainnet": "https://api.hyperliquid.xyz",
    "testnet": "https://api.hyperliquid-testnet.xyz",
}
LEADERBOARD_URL = "https://stats-data.hyperliquid.xyz/Mainnet/leaderboard"


class HLInfo:
    def __init__(self, network: str = "mainnet", timeout: float = 10):
        self.base = API_URLS[network]
        self.timeout = timeout
        self.session = requests.Session()
        self.session.headers["User-Agent"] = "hl-copy-bot/1.0"
        self._meta_cache: tuple[float, dict] | None = None

    def _post(self, payload: dict):
        for attempt in range(3):
            try:
                r = self.session.post(f"{self.base}/info", json=payload, timeout=self.timeout)
                if r.status_code == 429:
                    time.sleep(1.5 * (attempt + 1))
                    continue
                r.raise_for_status()
                return r.json()
            except requests.RequestException:
                if attempt == 2:
                    raise
                time.sleep(1.0 * (attempt + 1))
        raise RuntimeError("Hyperliquid API: demasiados pedidos (429)")

    def meta(self) -> dict[str, dict]:
        """Universo de perpétuos: {coin: {szDecimals, maxLeverage, ...}} (cache 10 min)."""
        now = time.time()
        if self._meta_cache and now - self._meta_cache[0] < 600:
            return self._meta_cache[1]
        universe = self._post({"type": "meta"})["universe"]
        data = {a["name"]: a for a in universe if not a.get("isDelisted")}
        self._meta_cache = (now, data)
        return data

    def all_mids(self) -> dict[str, float]:
        perps = self.meta()
        mids = self._post({"type": "allMids"})
        return {k: float(v) for k, v in mids.items() if k in perps}

    def user_state(self, address: str) -> dict:
        return self._post({"type": "clearinghouseState", "user": address})

    def leaderboard(self) -> list[dict]:
        r = self.session.get(LEADERBOARD_URL, timeout=30)
        r.raise_for_status()
        return r.json().get("leaderboardRows", [])


def parse_user_state(state: dict) -> dict:
    """Converte clearinghouseState em {equity, positions:{coin: {...}}}."""
    equity = float(state.get("marginSummary", {}).get("accountValue", 0) or 0)
    positions = {}
    for ap in state.get("assetPositions", []):
        p = ap.get("position", {})
        szi = float(p.get("szi", 0) or 0)
        if szi == 0:
            continue
        value = abs(float(p.get("positionValue", 0) or 0))
        positions[p["coin"]] = {
            "size": szi,
            "entry": float(p.get("entryPx") or 0),
            "notional": value if szi > 0 else -value,
            "upnl": float(p.get("unrealizedPnl", 0) or 0),
            "leverage": (p.get("leverage") or {}).get("value"),
        }
    return {"equity": equity, "positions": positions}
