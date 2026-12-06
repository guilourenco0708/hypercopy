"""Converte as posições dos líderes num portefólio-alvo e numa lista de ordens.

Tudo aqui é puro (sem rede) para ser fácil de testar.
"""
from __future__ import annotations

from collections import defaultdict

from .config import Config


def compute_targets(
    snapshots: dict[str, dict],
    weights: dict[str, float],
    my_equity: float,
    mids: dict[str, float],
    cfg: Config,
) -> tuple[dict[str, float], dict[str, dict]]:
    """Calcula a exposição-alvo (USD com sinal) por moeda.

    Para cada líder: exposição_moeda = notional / capital do líder.
    O alvo é a média ponderada dessas exposições × o nosso capital × COPY_SCALE,
    limitada por moeda (MAX_POSITION_PCT) e no total (MAX_LEVERAGE).
    """
    live = {a: s for a, s in snapshots.items() if s and s.get("equity", 0) > 0 and weights.get(a, 0) > 0}
    wsum = sum(weights[a] for a in live)
    exposure: dict[str, float] = defaultdict(float)
    votes: dict[str, dict[str, int]] = defaultdict(lambda: {"long": 0, "short": 0})

    if wsum > 0 and my_equity > 0:
        for addr, snap in live.items():
            w = weights[addr] / wsum
            for coin, pos in snap["positions"].items():
                frac = pos["notional"] / snap["equity"]
                exposure[coin] += w * frac
                votes[coin]["long" if frac > 0 else "short"] += 1

    targets: dict[str, float] = {}
    per_coin_cap = cfg.max_position_pct * my_equity
    for coin, frac in exposure.items():
        if coin.upper() in cfg.coin_blocklist or coin not in mids or abs(frac) < 1e-9:
            continue
        agree = votes[coin]["long" if frac > 0 else "short"]
        if agree < cfg.min_leaders_agree:
            continue
        usd = frac * my_equity * cfg.copy_scale
        usd = max(-per_coin_cap, min(per_coin_cap, usd))
        targets[coin] = usd

    gross = sum(abs(v) for v in targets.values())
    cap = cfg.max_leverage * my_equity
    if gross > cap > 0:
        k = cap / gross
        targets = {c: v * k for c, v in targets.items()}

    info = {
        coin: {"exposure": exposure[coin], "long": votes[coin]["long"], "short": votes[coin]["short"]}
        for coin in exposure
    }
    return targets, info


def round_size(sz: float, decimals: int) -> float:
    q = 10 ** decimals
    return int(sz * q + 1e-9) / q  # trunca (com tolerância a erros de vírgula flutuante)


def plan_orders(
    targets: dict[str, float],
    current_sizes: dict[str, float],
    mids: dict[str, float],
    sz_decimals: dict[str, int],
    cfg: Config,
) -> list[dict]:
    """Diferença entre alvo e posição atual → ordens de mercado.

    Cada ordem: {coin, action: 'close'|'trade', is_buy, size, usd}
    """
    orders = []
    for coin in sorted(set(targets) | set(current_sizes)):
        px = mids.get(coin)
        if not px:
            continue
        cur_sz = current_sizes.get(coin, 0.0)
        tgt_usd = targets.get(coin, 0.0)
        cur_usd = cur_sz * px

        if abs(tgt_usd) < cfg.min_trade_usd and cur_sz != 0:
            # O alvo desapareceu (ou é ínfimo): fecha tudo.
            orders.append({"coin": coin, "action": "close", "is_buy": cur_sz < 0,
                           "size": abs(cur_sz), "usd": abs(cur_usd)})
            continue

        diff = tgt_usd - cur_usd
        threshold = max(cfg.min_trade_usd, cfg.rebalance_threshold * abs(tgt_usd))
        if abs(diff) < threshold:
            continue
        size = round_size(abs(diff) / px, sz_decimals.get(coin, 4))
        if size <= 0 or size * px < cfg.min_trade_usd * 0.66:
            continue
        orders.append({"coin": coin, "action": "trade", "is_buy": diff > 0,
                       "size": size, "usd": size * px})
    # Primeiro reduções (libertam margem), depois aumentos.
    orders.sort(key=lambda o: 0 if o["action"] == "close" or _reduces(o, current_sizes) else 1)
    return orders


def _reduces(order: dict, current_sizes: dict[str, float]) -> bool:
    cur = current_sizes.get(order["coin"], 0.0)
    return (cur > 0 and not order["is_buy"]) or (cur < 0 and order["is_buy"])
