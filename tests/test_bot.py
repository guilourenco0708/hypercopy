import pytest

from bot.config import Config
from bot.executor import PaperExecutor
from bot.hl_client import parse_user_state
from bot.leaderboard import score_row, select_leaders
from bot.strategy import compute_targets, plan_orders, round_size


def cfg(**kw):
    c = Config(**kw)
    c.validate()
    return c


def row(addr, av=500_000, week=(5_000, 0.02, 2e6), month=(40_000, 0.15, 8e6), alltime=(200_000, 0.8, 5e7)):
    w = lambda p: {"pnl": str(p[0]), "roi": str(p[1]), "vlm": str(p[2])}
    return {"ethAddress": addr, "accountValue": str(av), "displayName": None,
            "windowPerformances": [["day", w(week)], ["week", w(week)], ["month", w(month)], ["allTime", w(alltime)]]}


# ------------------------------------------------------------- leaderboard
def test_filters_losers_small_and_hft():
    c = cfg()
    assert score_row(row("0xa"), c) is not None
    assert score_row(row("0xb", month=(-1, -0.1, 8e6)), c) is None          # mês negativo
    assert score_row(row("0xc", av=5_000), c) is None                        # conta pequena
    assert score_row(row("0xd", month=(1, 0.1, 500e6)), c) is None           # rotação de HFT


def test_select_top_n_and_weights_sum_to_one():
    rows = [row(f"0x{i}", month=(10_000, 0.05 * (i + 1), 8e6)) for i in range(8)]
    leaders = select_leaders(rows, cfg(top_n=3))
    assert len(leaders) == 3
    assert leaders[0]["address"] == "0x7"
    assert abs(sum(l["weight"] for l in leaders) - 1) < 1e-9


def test_pinned_leader_always_included():
    leaders = select_leaders([row("0xa")], cfg(top_n=1, pinned_leaders=["0xpinned"]))
    assert {l["address"] for l in leaders} == {"0xa", "0xpinned"}


# ---------------------------------------------------------------- strategy
def snap(equity, **pos):
    return {"equity": equity, "positions": {c: {"notional": n} for c, n in pos.items()}}


def test_targets_weighted_average_of_leader_exposure():
    snaps = {"a": snap(100_000, BTC=100_000), "b": snap(50_000, BTC=-25_000)}
    targets, _ = compute_targets(snaps, {"a": 0.5, "b": 0.5}, 10_000, {"BTC": 1}, cfg(max_position_pct=10))
    # (1.0 * 0.5) + (-0.5 * 0.5) = 0.25 → 2 500 USD long
    assert targets["BTC"] == pytest.approx(2_500)


def test_targets_capped_per_coin_and_gross():
    snaps = {"a": snap(10_000, BTC=50_000, ETH=-50_000)}
    targets, _ = compute_targets(snaps, {"a": 1}, 1_000, {"BTC": 1, "ETH": 1}, cfg(max_position_pct=0.5, max_leverage=0.6))
    assert sum(abs(v) for v in targets.values()) == pytest.approx(600)
    assert targets["BTC"] == pytest.approx(300) and targets["ETH"] == pytest.approx(-300)


def test_min_leaders_agree_and_blocklist():
    snaps = {"a": snap(1000, BTC=500, DOGE=500), "b": snap(1000, BTC=500)}
    t, _ = compute_targets(snaps, {"a": 1, "b": 1}, 1000, {"BTC": 1, "DOGE": 1}, cfg(min_leaders_agree=2))
    assert "BTC" in t and "DOGE" not in t
    t, _ = compute_targets(snaps, {"a": 1, "b": 1}, 1000, {"BTC": 1, "DOGE": 1}, cfg(coin_blocklist=["BTC"]))
    assert "BTC" not in t


def test_plan_orders_open_close_and_threshold():
    c = cfg(min_trade_usd=10, rebalance_threshold=0.1)
    mids = {"BTC": 100.0, "ETH": 10.0, "SOL": 5.0}
    orders = plan_orders({"BTC": 1000, "SOL": 104}, {"ETH": 3, "SOL": 20}, mids, {"BTC": 3, "ETH": 2, "SOL": 1}, c)
    by = {o["coin"]: o for o in orders}
    assert by["ETH"]["action"] == "close" and by["ETH"]["is_buy"] is False
    assert by["BTC"]["is_buy"] and by["BTC"]["size"] == pytest.approx(10)
    assert "SOL" not in by  # 100 vs 104 está dentro do limiar
    assert orders[0]["coin"] == "ETH"  # reduções primeiro


def test_round_size_truncates():
    assert round_size(1.23999, 2) == 1.23


# ---------------------------------------------------------------- paper
def test_paper_executor_pnl_roundtrip():
    ex = PaperExecutor(1000, fee=0, slip=0)
    ex.market_order("BTC", True, 1, 100)
    assert ex.equity({"BTC": 110}) == pytest.approx(1010)
    r = ex.market_order("BTC", False, 2, 110)  # fecha e inverte
    assert r["realized"] == pytest.approx(10)
    assert ex.pos["BTC"] == {"size": -1, "entry": 110}
    assert ex.equity({"BTC": 100}) == pytest.approx(1020)
    ex.close("BTC", 100)
    assert "BTC" not in ex.pos and ex.cash == pytest.approx(1020)


def test_parse_user_state():
    st = {"marginSummary": {"accountValue": "1234.5"},
          "assetPositions": [{"position": {"coin": "ETH", "szi": "-2", "entryPx": "3000", "positionValue": "6100",
                                           "unrealizedPnl": "-100", "leverage": {"value": 5}}}]}
    p = parse_user_state(st)
    assert p["equity"] == 1234.5
    assert p["positions"]["ETH"]["notional"] == -6100


def test_live_requires_key():
    with pytest.raises(ValueError):
        cfg(mode="live")
