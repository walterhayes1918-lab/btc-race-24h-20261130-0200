// BTC 24h race bot — btc-race-24h-20261130-0200.
//
// Strategy (tuned on the frozen 24h dev window 2026-11-28 21:48 -> 2026-11-29
// 21:48 UTC, and checked out-of-sample on the previous 24h window):
//
//   Core (the money-maker): EMA(8)/EMA(24) trend of 1-min closes.
//     trendBps = 10000 * (EMA8 - EMA24) / close.
//     Enter when trendBps > 15 and close > EMA8: buy (cash - $120 reserve).
//     Exit when trendBps < -20, or when price falls 200 bps below the peak
//     since entry (crash backstop): sell everything. 10-bar cooldown.
//     On the dev window this buys the one big up-leg once and rides it.
//
//   Overlay (light grinder): one $101 slice, directional mean-reversion,
//     no time-based fallback. Buy on a dip of >= 20 bps below the last
//     slice decision price; sell on a rip of >= 20 bps above it. Sells are
//     gated (trendBps > -20 and 24-bar return > -40 bps) so the slice never
//     sells into a falling market. The slice is small on purpose: a $101
//     round trip costs ~16 bps all-in, so 20 bps of reversion clears it,
//     and a slice that loses value can still be sold whole (never a
//     sub-$100 partial sell while the core is holding).
//
// Slice/core quantities are tracked from fills only, never from decisions:
// an order decided on one bar fills on the next, and a rejected fill leaves
// no position behind. Client ids carry the decision seq so they are unique.
//
// Deterministic: standard library only, no network, no wall clock, no files.
// Node 22 type-stripping erasable syntax.

import { runBars, type Batch, type BarsState, type BuyInput, type OrderInput, type SellInput } from "./vendor/makefun-bars.ts";

const SYMBOL = "CBBTC";
const SLICE = 101_000_000n; // $101 overlay slice, quote units
const RESERVE = 120_000_000n; // cash a core buy leaves uninvested
const MIN_NOTIONAL = 100_000_000n; // $100 minimum order
const MAX_SLIPPAGE_BPS = 200;

const FAST = 8;
const SLOW = 24;
const ENTER_BPS = 15;
const EXIT_BPS = -20;
const TRAIL_BPS = 200; // exit if price falls this far below the entry peak
const COOLDOWN_BARS = 10;

const GRID_BPS = 20; // overlay dip/rip threshold
const SELL_TREND_GATE_BPS = -20;
const SELL_RET24_GATE_BPS = -40;

const closes: number[] = [];
let emaFast: number | null = null;
let emaSlow: number | null = null;
let coreIn = false;
let coreQty = 0n;
let sliceQty = 0n;
let lastSliceRef: number | null = null;
let peakSinceEntry: number | null = null;
let cooldown = 0;

function emaUpdate(prev: number, close: number, span: number): number {
  return prev + (close - prev) * (2 / (span + 1));
}

await runBars({
  onBatch(state: BarsState, batch: Batch) {
    if (state.warmingUp) return [];
    const closeBig = state.close(SYMBOL);
    if (closeBig === null) return [];
    const close = Number(closeBig);
    const seq = state.seq;

    // Fold this bar's fills into the quantities we actually hold. A fill
    // rejected by the replay (e.g. max slippage) never arrives here, so a
    // decided-but-unfilled order leaves no phantom position.
    for (const fill of batch.fills) {
      if (fill.status !== "filled") continue;
      const qty = BigInt(fill.qty);
      if (fill.client_id.startsWith("core-")) coreQty += qty;
      else if (fill.client_id.startsWith("ovb-")) sliceQty += qty;
      else if (fill.client_id.startsWith("ovs-")) sliceQty -= qty;
      else if (fill.client_id.startsWith("cx-")) {
        coreQty = 0n;
        sliceQty = 0n;
      }
    }

    closes.push(close);
    if (emaFast === null && closes.length >= FAST) {
      emaFast = closes.slice(0, FAST).reduce((a, b) => a + b, 0) / FAST;
    } else if (emaFast !== null && closes.length > FAST) {
      emaFast = emaUpdate(emaFast, close, FAST);
    }
    if (emaSlow === null && closes.length >= SLOW) {
      emaSlow = closes.slice(0, SLOW).reduce((a, b) => a + b, 0) / SLOW;
    } else if (emaSlow !== null && closes.length > SLOW) {
      emaSlow = emaUpdate(emaSlow, close, SLOW);
    }
    if (emaFast === null || emaSlow === null) return [];

    const trendBps = (10000 * (emaFast - emaSlow)) / close;
    const ret24 =
      closes.length > 24
        ? (10000 * (close - closes[closes.length - 25])) / closes[closes.length - 25]
        : null;
    if (lastSliceRef === null) lastSliceRef = close;

    const heldQty = state.positions.get(SYMBOL)?.qty ?? 0n;
    const orders: OrderInput[] = [];

    // --- core exit: trend break, or trailing stop below the entry peak ---
    if (coreIn) {
      if (peakSinceEntry === null || close > peakSinceEntry) peakSinceEntry = close;
    }
    const trailHit =
      peakSinceEntry !== null && close < peakSinceEntry * (1 - TRAIL_BPS / 10000);
    if (coreIn && (trendBps < EXIT_BPS || trailHit)) {
      if (heldQty > 0n) {
        orders.push({
          side: "sell",
          symbol: SYMBOL,
          qty: heldQty,
          max_slippage_bps: MAX_SLIPPAGE_BPS,
          client_id: `cx-${seq}`,
        } satisfies SellInput);
        coreIn = false;
        cooldown = COOLDOWN_BARS;
        peakSinceEntry = null;
      } else {
        // Core was flagged in but holds nothing (e.g. its buy fill was
        // rejected): clear the flag and the stale entry peak, so a later
        // entry does not trip the trailing stop on an old high.
        coreIn = false;
        peakSinceEntry = null;
      }
      return orders;
    }
    if (cooldown > 0) cooldown -= 1;

    // --- core entry: ride a fresh up-leg with almost all the cash ---
    if (!coreIn && cooldown === 0 && trendBps > ENTER_BPS && close > emaFast) {
      const notional = state.cash - RESERVE;
      if (notional >= MIN_NOTIONAL) {
        orders.push({
          side: "buy",
          symbol: SYMBOL,
          notional_quote_units: notional,
          max_slippage_bps: MAX_SLIPPAGE_BPS,
          client_id: `core-${seq}`,
        } satisfies BuyInput);
        coreIn = true;
      }
    }

    // --- overlay slice: buy dips, sell rips, never on a timer ---
    if (sliceQty > 0n) {
      const ripBps = (10000 * (close - lastSliceRef)) / lastSliceRef;
      const sellGatesOk =
        trendBps > SELL_TREND_GATE_BPS &&
        (ret24 === null || ret24 > SELL_RET24_GATE_BPS);
      if (ripBps >= GRID_BPS && sellGatesOk) {
        // While the core holds, a slice sell is a partial sell and must
        // clear $100; if the slice has slipped below that, hold it until
        // it recovers or the core exits (which sells everything).
        if (coreQty > 0n && state.value(SYMBOL, sliceQty) < MIN_NOTIONAL) {
          // hold
        } else {
          orders.push({
            side: "sell",
            symbol: SYMBOL,
            qty: sliceQty,
            max_slippage_bps: MAX_SLIPPAGE_BPS,
            client_id: `ovs-${seq}`,
          } satisfies SellInput);
          lastSliceRef = close;
        }
      }
    } else {
      const dipBps = (10000 * (lastSliceRef - close)) / lastSliceRef;
      if (dipBps >= GRID_BPS && state.cash >= SLICE) {
        orders.push({
          side: "buy",
          symbol: SYMBOL,
          notional_quote_units: SLICE,
          max_slippage_bps: MAX_SLIPPAGE_BPS,
          client_id: `ovb-${seq}`,
        } satisfies BuyInput);
        lastSliceRef = close;
      }
    }

    return orders;
  },
});
