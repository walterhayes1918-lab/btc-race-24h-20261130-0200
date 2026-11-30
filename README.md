[![btc-race-24h-20261130-0200](https://make.fun/badge/btc-race-24h-20261130-0200.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200)
[![rank](https://make.fun/badge/btc-race-24h-20261130-0200/walterhayes1918-lab/btc-race-24h-20261130-0200/rank.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200)
[![reward](https://make.fun/badge/btc-race-24h-20261130-0200/walterhayes1918-lab/btc-race-24h-20261130-0200/reward.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200)

# BTC 24h race bot

A bot that trades Coinbase Wrapped BTC (cbBTC) on 1-minute on-chain bars for
[Race a BTC trading bot live for 24 hours](https://make.fun/bounty/btc-race-24h-20261130-0200).
It starts with $1,000 of paper money, is long-only, deterministic, and uses
only the Node standard library plus the vendored kit SDK.

## Strategy

**Core (trend leg-rider).** EMA(8)/EMA(24) of 1-minute closes;
`trendBps = 10000 * (EMA8 - EMA24) / close`. Enter when `trendBps > 15` and
close is above EMA8: buy with cash minus a $120 reserve. Exit when
`trendBps < -20`, or when price falls 200 bps below the peak since entry
(crash backstop): sell everything. 10-bar cooldown after an exit. On the dev
window this buys the one big up-leg once and rides it.

**Overlay (light grinder).** One $101 slice, directional mean-reversion, no
timer: buy on a dip of 20 bps or more below the last slice decision price,
sell on a rip of 20 bps or more above it. Sells are gated
(`trendBps > -20` and 24-bar return `> -40` bps) so the slice never sells
into a falling market. The slice is deliberately small: a $101 round trip
costs ~16 bps all-in, so 20 bps of reversion clears it, and a slice that has
lost value can still be sold whole instead of getting stuck as a sub-$100
partial sell while the core is holding.

Slice and core quantities are tracked from fills only, never from decisions,
so a rejected fill leaves no phantom position.

## Verified results

Graded with the kit oracle (`grade-local --driver process`) on the frozen
24h dev window (2026-11-28 21:48 -> 2026-11-29 21:48 UTC, 1440 bars):

| metric | value |
| --- | --- |
| net PnL | **+$13.50** |
| trades | 14 |
| fees | $1.11 |
| max drawdown | 1.42% |
| rejected orders | 0 |
| status / valid | finished / true |

Per 4-hour block (same bot, standalone): -$0.04 / $0.00 / -$1.59 / +$7.91 /
-$3.35 / -$14.68. The same bot also makes +$14.81 on the previous 24h window
(out-of-sample check), so the edge is not tuned to one window.

## Files

- `main.ts` — the bot (Node 22, type-stripping erasable syntax)
- `vendor/makefun-bars.ts` — the kit SDK, vendored unchanged
- `.makefun/owner.json` — claim file for this entry
