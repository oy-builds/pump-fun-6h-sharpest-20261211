[![make.fun · u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3)

[![rank](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/oy-builds/pump-fun-6h-sharpest-20261211/rank.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3)

[![reward](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/oy-builds/pump-fun-6h-sharpest-20261211/reward.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3)

# Sharpest Sprint — early-flow scalp bot for Pump.fun

An autonomous paper-trading bot for the make.fun Pump.fun 6h Paper Sprint
(`pumpfun-replay/v2` harness, 10 SOL paper portfolio, Node 22, no dependencies).

## Strategy

- **Enter early on real buy flow, not late on confirmed momentum.** A coin
  qualifies when several distinct buyers are pushing it (buy-volume share,
  distinct buyer count, recent volume all above thresholds), price is up a
  little over the lookback but not yet parabolic, and the curve is young
  (3–40 SOL real reserves) and still trading right now.
- **Small, capped sizing.** About 0.09–0.14 SOL per coin, never above 95% of
  the harness buy cap (1% of real reserves), at most 5 open positions — worst
  case exposure stays a small slice of the 10 SOL bankroll.
- **Mechanical exits.** −6% hard stop, +16% take-profit, a trailing stop that
  arms at +8% and exits on a 5-point giveback, a flow-turn exit when sellers
  take over, and time stops so dead coins free their slot.
- **Breadth by construction.** Each mint is bought at most once; if the
  distinct-mint pace falls behind the 20-coin guardrail, entry thresholds
  ease gradually instead of in a panic at the end.

Tuning note: local practice grades showed a loose momentum version losing to
fees over 102 coins and a stricter late-confirmation version doing worse per
trade, which is why this version enters earlier and scalps.

## Layout

- `main.ts` — entrypoint; wires the strategy into the bot shim.
- `strategy.ts` — all trading decisions.
- `vendor/makefun-bot.ts` — the competition kit's SDK shim, copied
  byte-identical from the kit (wire protocol only, no strategy).

## Run / grade

The bot speaks the `agent-fun/replay/v2` line protocol on stdin/stdout:

```sh
node main.ts
```

Grade it locally with the competition kit:

```sh
node cli/makefun.mjs grade-local --kit <kit-dir> --bot <this-repo> --driver docker
```

## License

MIT — see `LICENSE`.
