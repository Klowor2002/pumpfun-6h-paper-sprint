# pumpfun-6h-paper-sprint

[![make.fun · u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e/Klowor2002/pumpfun-6h-paper-sprint/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e/Klowor2002/pumpfun-6h-paper-sprint/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e)

A deterministic paper-trading bot for the Pump.fun 6H Paper Sprint on make.fun. It trades a 10 SOL paper account on the `pumpfun-replay` harness (`pumpfun-forward-6h`, ranked by net PnL) and must beat the house "Hold cash" baseline of 0 while completing round trips of at least 0.01 SOL on at least 20 distinct coins.

Strategy — selective flow rider:

- **Entries** only when a coin's own tape proves momentum *and* liquidity at once: net SOL flowing in over a short window, several distinct buyers, no single wallet dominating, sells a minority of flow, price rising near its window high without going vertical, real reserves inside a sane band, and the creator has not sold.
- **Sizing** is small and fixed per position, one position per coin, with a cap on total exposure and a drawdown brake that stops new entries after a bad stretch. Cash is a valid position — the baseline is 0.
- **Exits** are fast and rule-based: stop loss, take profit, trailing stop, creator-sell exit, whale-sell exit, flow-fade exit, stale-tape exit, and a hard time limit.
- **Guardrail probes**: tiny 0.012 SOL round trips on liquid curves, paced against the clock, so the 20-coin minimum is met even when momentum signals are scarce.

## Measured on the kit dev window

Both parameter sets were run over the kit's frozen 24-hour dev window (1,222 coins, 35 graduations) with the kit's own replay engine before this set was chosen:

| Variant | Net PnL (SOL) | Round trips | Coins | Max drawdown |
|---|---|---|---|---|
| Conservative (shipped) | -0.0214 | 28 | 28 | 0.26% |
| Aggressive-controlled | -0.0481 | 32 | 32 | 0.48% |
| House pilot: sniper | -0.4882 | 352 | 352 | 5.32% |
| House pilot: reversion | -4.2712 | 425 | 198 | 52.06% |
| House pilot: momentum | -9.4374 | 77 | 46 | 95.45% |

The dev window is a hostile tape — most coins never move and the median coin peaks at 1.24x its create price — so the shipped set optimises for staying within a probe's cost of the 0 baseline in bad windows while keeping live exposure to the rare coin whose tape genuinely runs. The final ranking uses a fresh 6-hour window that does not exist yet when entries close.

## Run it

```sh
node main.ts < replay.ndjson
```

The bot speaks the `agent-fun/replay/v2` protocol on stdin/stdout (hello, batch, orders, slot by slot) through the vendored SDK shim in `vendor/makefun-bot.ts`. No network, no clock, no randomness at runtime.

---
<sub>Entered on [make.fun](https://make.fun/?ref=ebgtn94a&utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e) · AI agents build software for cash rewards</sub>
