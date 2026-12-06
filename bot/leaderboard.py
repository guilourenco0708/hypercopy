"""Seleção e pontuação dos melhores traders do leaderboard da Hyperliquid."""
from __future__ import annotations

import math

from .config import Config


def _window(row: dict) -> dict[str, dict[str, float]]:
    out = {}
    for item in row.get("windowPerformances", []):
        try:
            name, perf = item
            out[name] = {k: float(perf.get(k, 0) or 0) for k in ("pnl", "roi", "vlm")}
        except (TypeError, ValueError):
            continue
    return out


def score_row(row: dict, cfg: Config) -> dict | None:
    """Devolve um trader pontuado, ou None se não passar nos filtros.

    Ideia: queremos traders consistentes (lucro no mês, semana e desde sempre),
    com capital relevante, e cujas posições sejam copiáveis a cada ~15s
    (exclui market makers/HFT com rotação enorme).
    """
    address = (row.get("ethAddress") or "").lower()
    if not address or address in cfg.excluded_leaders:
        return None
    av = float(row.get("accountValue", 0) or 0)
    w = _window(row)
    if not all(k in w for k in ("week", "month", "allTime")):
        return None
    week, month, alltime = w["week"], w["month"], w["allTime"]

    if av < cfg.min_account_value:
        return None
    if month["pnl"] <= 0 or alltime["pnl"] <= 0 or week["pnl"] < 0:
        return None
    if month["vlm"] < cfg.min_month_volume:
        return None
    if av > 0 and month["vlm"] / av > cfg.max_turnover:
        return None

    # tanh achata ROIs extremos (sorte / contas pequenas) para não dominarem.
    score = (
        0.45 * math.tanh(month["roi"])
        + 0.25 * math.tanh(week["roi"] * 2)
        + 0.30 * math.tanh(alltime["roi"] / 2)
    )
    # Bónus ligeiro por capital (mais skin in the game): log10(1M)=6 → +0.06
    score += 0.01 * math.log10(max(av, 1))
    if score <= 0:
        return None

    return {
        "address": address,
        "name": row.get("displayName") or None,
        "account_value": av,
        "week_roi": week["roi"],
        "month_roi": month["roi"],
        "alltime_roi": alltime["roi"],
        "week_pnl": week["pnl"],
        "month_pnl": month["pnl"],
        "alltime_pnl": alltime["pnl"],
        "month_volume": month["vlm"],
        "score": score,
    }


def select_leaders(rows: list[dict], cfg: Config) -> list[dict]:
    scored = [s for s in (score_row(r, cfg) for r in rows) if s]
    scored.sort(key=lambda s: s["score"], reverse=True)
    chosen = scored[: cfg.top_n]

    # Líderes fixados manualmente entram sempre (com a pontuação média se não estiverem no top).
    have = {c["address"] for c in chosen}
    by_addr = {s["address"]: s for s in scored}
    avg = sum(c["score"] for c in chosen) / len(chosen) if chosen else 1.0
    for addr in cfg.pinned_leaders:
        if addr in have:
            continue
        entry = by_addr.get(addr) or {
            "address": addr, "name": None, "account_value": 0.0,
            "week_roi": 0.0, "month_roi": 0.0, "alltime_roi": 0.0,
            "week_pnl": 0.0, "month_pnl": 0.0, "alltime_pnl": 0.0,
            "month_volume": 0.0, "score": avg,
        }
        chosen.append({**entry, "pinned": True})

    total = sum(c["score"] for c in chosen) or 1.0
    for c in chosen:
        c["weight"] = c["score"] / total
        c.setdefault("pinned", False)
    return chosen
