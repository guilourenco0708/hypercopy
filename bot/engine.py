"""Ciclo principal do bot: atualiza líderes, calcula alvo, executa, regista."""
from __future__ import annotations

import json
import logging
import os
import threading
import time
from collections import deque
from datetime import datetime, timezone

from .config import Config
from .executor import LiveExecutor, PaperExecutor, leverage_for
from .hl_client import HLInfo, parse_user_state
from .leaderboard import select_leaders
from .strategy import compute_targets, plan_orders

log = logging.getLogger("engine")


def _now() -> float:
    return time.time()


def _today() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%d")


class Engine:
    def __init__(self, cfg: Config):
        self.cfg = cfg
        os.makedirs(cfg.data_dir, exist_ok=True)
        self.info = HLInfo(cfg.network)
        # Os líderes são sempre traders da mainnet, mesmo que tu executes em testnet.
        self.leader_info = self.info if cfg.network == "mainnet" else HLInfo("mainnet")

        if cfg.mode == "live":
            self.executor = LiveExecutor(cfg, self.info)
        else:
            self.executor = PaperExecutor(cfg.paper_start_equity,
                                          os.path.join(cfg.data_dir, "paper_state.json"))

        self.lock = threading.RLock()
        self.paused = False
        self.halted = False
        self.halt_reason = ""
        self.leaders: list[dict] = []
        self.leaders_updated = 0.0
        self.snapshots: dict[str, dict] = {}
        self.targets: dict[str, float] = {}
        self.target_info: dict[str, dict] = {}
        self.mids: dict[str, float] = {}
        self.equity = 0.0
        self.last_tick = 0.0
        self.last_error = ""
        self.trades: deque = deque(maxlen=300)
        self.events: deque = deque(maxlen=150)
        self.equity_history: deque = deque(maxlen=5000)
        self.day = _today()
        self.day_start_equity: float | None = None
        self._force_refresh = True
        self._close_all = False
        self._stop = threading.Event()
        self._history_path = os.path.join(cfg.data_dir, "history.json")
        self._load_history()

    # ------------------------------------------------------------------ util
    def event(self, level: str, msg: str) -> None:
        getattr(log, "warning" if level == "warn" else level, log.info)(msg)
        with self.lock:
            self.events.appendleft({"t": _now(), "level": level, "msg": msg})

    def _load_history(self) -> None:
        try:
            with open(self._history_path, encoding="utf-8") as f:
                h = json.load(f)
            if h.get("mode") == self.cfg.mode and h.get("network") == self.cfg.network:
                self.equity_history.extend(h.get("equity", []))
                self.trades.extend(h.get("trades", []))
        except (OSError, ValueError):
            pass

    def _save_history(self) -> None:
        tmp = self._history_path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump({"mode": self.cfg.mode, "network": self.cfg.network,
                       "equity": list(self.equity_history), "trades": list(self.trades)}, f)
        os.replace(tmp, self._history_path)

    # --------------------------------------------------------------- líderes
    def refresh_leaders(self) -> None:
        rows = self.leader_info.leaderboard()
        leaders = select_leaders(rows, self.cfg)
        if not leaders:
            self.event("warn", "Nenhum trader passou nos filtros — mantenho a lista anterior.")
            return
        with self.lock:
            old = {l["address"] for l in self.leaders}
            self.leaders = leaders
            self.leaders_updated = _now()
        new = {l["address"] for l in leaders}
        added = len(new - old)
        self.event("info", f"Líderes atualizados: {len(leaders)} seguidos ({added} novos) de {len(rows)} no leaderboard.")

    # ------------------------------------------------------------------ tick
    def tick(self) -> None:
        cfg = self.cfg
        if self._force_refresh or _now() - self.leaders_updated > cfg.leader_refresh_minutes * 60:
            self._force_refresh = False
            try:
                self.refresh_leaders()
            except Exception as e:  # noqa: BLE001
                self.event("error", f"Falha a ler o leaderboard: {e}")

        meta = self.info.meta()
        mids = self.info.all_mids()
        snapshots = {}
        for l in self.leaders:
            try:
                snapshots[l["address"]] = parse_user_state(self.leader_info.user_state(l["address"]))
            except Exception as e:  # noqa: BLE001
                self.event("warn", f"Não consegui ler {l['address'][:10]}…: {e}")

        equity = self.executor.equity(mids)

        # Reset diário + kill-switch de perda diária
        if self.day != _today() or self.day_start_equity is None:
            self.day = _today()
            self.day_start_equity = equity
            if self.halted and self.halt_reason == "daily_loss":
                self.halted = False
                self.event("info", "Novo dia: kill-switch diário rearmado.")
        if (not self.halted and self.day_start_equity
                and equity < self.day_start_equity * (1 - cfg.max_daily_loss_pct)):
            self.halted = True
            self.halt_reason = "daily_loss"
            self._close_all = True
            self.event("error", f"Kill-switch: perda diária > {cfg.max_daily_loss_pct:.0%}. A fechar tudo e a parar até amanhã.")

        weights = {l["address"]: l["weight"] for l in self.leaders}
        targets, tinfo = compute_targets(snapshots, weights, equity, mids, cfg)

        # O lock impede o dashboard de ler o portefólio a meio de uma execução.
        with self.lock:
            if self._close_all:
                self._close_all = False
                self._close_everything(mids)
            elif not self.paused and not self.halted:
                self._rebalance(targets, mids, meta)
            if not self.executor.is_live:
                equity = self.executor.equity(mids)

        with self.lock:
            self.mids = mids
            self.snapshots = snapshots
            self.targets = targets
            self.target_info = tinfo
            self.equity = equity
            self.last_tick = _now()
            self.last_error = ""
            if not self.equity_history or _now() - self.equity_history[-1][0] >= 60:
                self.equity_history.append([_now(), round(equity, 2)])
            self.executor.save()
            self._save_history()

    def _record(self, coin: str, side: str, size: float, res: dict, px: float, reason: str) -> None:
        self.trades.appendleft({
            "t": _now(), "coin": coin, "side": side, "size": size,
            "px": res.get("avg_px") or px, "usd": size * (res.get("avg_px") or px),
            "ok": res.get("ok", False), "error": res.get("error"), "reason": reason,
            "realized": res.get("realized"),
        })

    def _rebalance(self, targets: dict, mids: dict, meta: dict) -> None:
        current = self.executor.sizes(mids)
        szd = {c: int(m.get("szDecimals", 4)) for c, m in meta.items()}
        orders = plan_orders(targets, current, mids, szd, self.cfg)
        for o in orders:
            coin, px = o["coin"], mids[o["coin"]]
            side = "buy" if o["is_buy"] else "sell"
            try:
                if o["action"] == "close":
                    res = self.executor.close(coin, px)
                    reason = "fecho (líderes saíram)"
                else:
                    if coin in meta:
                        self.executor.set_leverage(coin, leverage_for(meta[coin], self.cfg))
                    res = self.executor.market_order(coin, o["is_buy"], o["size"], px)
                    reason = "rebalanceamento"
            except Exception as e:  # noqa: BLE001
                res = {"ok": False, "error": str(e)}
                reason = "erro"
            self._record(coin, side, o["size"], res, px, reason)
            if res.get("ok"):
                self.event("trade", f"{'Compra' if o['is_buy'] else 'Venda'} {o['size']:g} {coin} ≈ ${o['usd']:,.0f}")
            else:
                self.event("error", f"Ordem {coin} falhou: {res.get('error')}")

    def _close_everything(self, mids: dict) -> None:
        for coin, size in list(self.executor.sizes(mids).items()):
            px = mids.get(coin, 0)
            try:
                res = self.executor.close(coin, px)
            except Exception as e:  # noqa: BLE001
                res = {"ok": False, "error": str(e)}
            self._record(coin, "buy" if size < 0 else "sell", abs(size), res, px, "fechar tudo")
        self.event("warn", "Todas as posições foram fechadas.")

    # ------------------------------------------------------------------ loop
    def run_forever(self) -> None:
        self.event("info", f"Bot iniciado em modo {self.cfg.mode.upper()} ({self.cfg.network}).")
        while not self._stop.is_set():
            started = _now()
            try:
                self.tick()
            except Exception as e:  # noqa: BLE001
                with self.lock:
                    self.last_error = str(e)
                self.event("error", f"Erro no ciclo: {e}")
            self._stop.wait(max(1.0, self.cfg.poll_seconds - (_now() - started)))

    def stop(self) -> None:
        self._stop.set()

    # --------------------------------------------------------------- comandos
    def command(self, action: str) -> str:
        if action == "pause":
            self.paused = True
            self.event("warn", "Bot em pausa: não abre nem ajusta posições.")
        elif action == "resume":
            self.paused = False
            if self.halted:
                self.halted = False
                self.day_start_equity = None
            self.event("info", "Bot retomado.")
        elif action == "close_all":
            self.paused = True
            self._close_all = True
            self.event("warn", "Pedido para fechar todas as posições (o bot fica em pausa).")
        elif action == "refresh_leaders":
            self._force_refresh = True
            self.event("info", "Atualização de líderes pedida.")
        else:
            raise ValueError("ação desconhecida")
        return "ok"

    # --------------------------------------------------------------- snapshot
    def snapshot(self) -> dict:
        with self.lock:
            mids = self.mids
            positions = self.executor.positions(mids) if mids else []
            for p in positions:
                p["target"] = self.targets.get(p["coin"], 0.0)
            # alvos sem posição ainda (ex.: abaixo do mínimo)
            for coin, usd in self.targets.items():
                if not any(p["coin"] == coin for p in positions):
                    positions.append({"coin": coin, "size": 0, "entry": 0, "mark": mids.get(coin, 0),
                                      "notional": 0, "upnl": 0, "target": usd})
            positions.sort(key=lambda p: -abs(p["notional"] or p["target"]))
            gross = sum(abs(p["notional"]) for p in positions)
            leaders = []
            for l in self.leaders:
                snap = self.snapshots.get(l["address"]) or {"equity": 0, "positions": {}}
                leaders.append({**l, "live_equity": snap["equity"],
                                "positions": [{"coin": c, "notional": p["notional"], "upnl": p["upnl"]}
                                              for c, p in sorted(snap["positions"].items(),
                                                                 key=lambda kv: -abs(kv[1]["notional"]))]})
            start = getattr(self.executor, "start_equity", None) or self.equity
            return {
                "mode": self.cfg.mode, "network": self.cfg.network,
                "status": "halted" if self.halted else "paused" if self.paused else "running",
                "halt_reason": self.halt_reason if self.halted else "",
                "equity": self.equity, "start_equity": start,
                "pnl_total": self.equity - start,
                "pnl_day": self.equity - (self.day_start_equity or self.equity),
                "gross_exposure": gross,
                "leverage": gross / self.equity if self.equity else 0,
                "positions": positions,
                "leaders": leaders,
                "leaders_updated": self.leaders_updated,
                "trades": list(self.trades)[:100],
                "events": list(self.events)[:60],
                "equity_history": list(self.equity_history),
                "last_tick": self.last_tick, "last_error": self.last_error,
                "settings": {
                    "top_n": self.cfg.top_n, "poll_seconds": self.cfg.poll_seconds,
                    "copy_scale": self.cfg.copy_scale, "max_leverage": self.cfg.max_leverage,
                    "max_position_pct": self.cfg.max_position_pct,
                    "max_daily_loss_pct": self.cfg.max_daily_loss_pct,
                    "min_leaders_agree": self.cfg.min_leaders_agree,
                },
            }
