// Solana 1H Bar Paper Sprint — cross-sectional momentum with a cash refuge.
//
// The final window is 72 hourly bars, long only, 25% max weight per symbol,
// 10 bps fee + 5 bps modelled slippage per side, orders decided on bar k
// filling at bar k+1's open, at least 8 trades and at most 25% drawdown to
// meet the guardrails, and a prize only above the equal-weight buy-and-hold
// baseline. That shape rewards concentration in whatever is actually rising
// and punishes sitting fully invested through a falling tape, so this bot:
//
//   - scores every symbol by its trailing 12-bar log return, penalised by
//     1% when the close sits below its 6-bar simple moving average (a
//     short-term downtrend fighting the 12-bar move);
//   - rebalances every 8 bars into the top 4 symbols scoring above +0.5%,
//     equal-sized, each capped at the 25% weight cap; symbols that fall out
//     of the target are sold whole, and when nothing clears the bar the bot
//     holds cash instead of forcing exposure;
//   - defers buys by one bar after a rebalance that sold anything, because
//     sell proceeds land at the next open and cannot fund same-reply buys;
//   - insures the 8-trade guardrail: from tradable bar 40, if fewer than 8
//     fills have landed, the entry bar drops so the book still rotates
//     rather than ranking below every guardrail-meeting entry on a technicality.
//
// Parameters were chosen on the kit's dev window (136 bars, a falling tape
// where buy-and-hold loses about 8.6%) and on rolling 72-bar slices of it,
// preferring the robust plateau (12-bar lookback, 8-bar rebalance, top 4)
// over the single best cell. Everything is deterministic: no clock, no
// environment, no randomness; ties break by universe order.

import { BPS, runBars, type BarsState, type BuyInput, type OrderInput, type SellInput } from './vendor/makefun-bars.ts';

const LOOKBACK = 12; // bars of trailing return in the score
const SMA_BARS = 6; // short trend filter window
const TREND_PENALTY = 0.01; // score penalty when close < SMA
const TOP_N = 4; // most symbols held (4 x 25% cap = fully invested)
const REBALANCE_EVERY = 8; // bars between rebalances
const MIN_SCORE = 0.005; // +0.5% trailing move to be worth entering
const BUY_SLIPPAGE_BPS = 200; // refuse to chase a gap beyond 2% past the close
const SELL_SLIPPAGE_BPS = 500; // exits matter more: allow 5%
const GUARDRAIL_TRADES = 8;
const INSURANCE_FROM_BAR = 40; // tradable bar where the trade count is checked

/** Close history per symbol, one entry per batch it appeared in (raw price units as floats; only ratios are read). */
const history = new Map<string, number[]>();
/** Tradable bars seen so far (warm-up batches excluded). */
let tradableBars = -1;
/** Next tradable bar index that rebalances. */
let nextRebalance = Number.POSITIVE_INFINITY;
/** Symbols to buy on this batch, chosen on the rebalance bar before it (whose sells have now filled). */
let deferredBuys: string[] | null = null;
/** Fills the harness has reported, for the guardrail insurance. */
let filledTrades = 0;

function score(symbol: string): number | null {
  const h = history.get(symbol);
  if (h === undefined || h.length <= LOOKBACK) return null;
  const last = h[h.length - 1]!;
  const then = h[h.length - 1 - LOOKBACK]!;
  if (last <= 0 || then <= 0) return null;
  let s = Math.log(last / then);
  const window = h.slice(-SMA_BARS);
  const sma = window.reduce((a, b) => a + b, 0) / window.length;
  if (last < sma) s -= TREND_PENALTY;
  return s;
}

function buyOrders(state: BarsState, symbols: readonly string[]): BuyInput[] {
  const { caps, fees } = state.hello;
  const room = TOP_N - state.positions.size;
  const coming = symbols.filter((s) => !state.positions.has(s) && state.close(s) !== null).slice(0, Math.max(room, 0));
  if (coming.length === 0) return [];
  const even = state.cash / BigInt(coming.length);
  const byWeight = (BigInt(caps.max_weight_bps) * state.equity) / BPS;
  const slice = even < byWeight ? even : byWeight;
  if (slice === 0n || slice < BigInt(fees.min_notional_quote_units)) return [];
  return coming.map((symbol) => ({ side: 'buy', symbol, notional_quote_units: slice, max_slippage_bps: BUY_SLIPPAGE_BPS }));
}

await runBars({
  onHello(state) {
    // First rebalance once 12 bars of history exist: immediately if the
    // warm-up already supplied them, else on tradable bar 12.
    nextRebalance = Math.max(0, LOOKBACK - state.warmupBars);
  },
  onBatch(state, batch) {
    for (const bar of batch.bars) {
      const h = history.get(bar.symbol) ?? [];
      h.push(Number(BigInt(bar.c)));
      history.set(bar.symbol, h);
    }
    for (const fill of batch.fills) if (fill.status === 'filled') filledTrades++;
    if (state.warmingUp) return [];
    tradableBars++;

    // Buys deferred from a selling rebalance: the proceeds are in cash now.
    if (deferredBuys !== null) {
      const orders = buyOrders(state, deferredBuys);
      deferredBuys = null;
      return orders;
    }

    if (tradableBars < nextRebalance) return [];
    nextRebalance = tradableBars + REBALANCE_EVERY;

    const scored: { symbol: string; s: number }[] = [];
    for (const { symbol } of state.hello.symbols) {
      const s = score(symbol);
      if (s !== null) scored.push({ symbol, s });
    }
    if (scored.length === 0) return [];
    // Stable sort: ties keep universe order.
    scored.sort((a, b) => b.s - a.s);

    // Guardrail insurance: late in the window with too few fills, widen the
    // gate so the book rotates instead of failing the 8-trade minimum.
    const insured = tradableBars >= INSURANCE_FROM_BAR && filledTrades < GUARDRAIL_TRADES;
    const minScore = insured ? -0.02 : MIN_SCORE;
    const target = scored.slice(0, TOP_N).filter((x) => x.s > minScore).map((x) => x.symbol);

    const sells: SellInput[] = [];
    for (const symbol of state.positions.keys()) {
      if (!target.includes(symbol)) {
        sells.push({ side: 'sell', symbol, qty: state.positions.get(symbol)!.qty, max_slippage_bps: SELL_SLIPPAGE_BPS });
      }
    }
    const entering = target.filter((s) => !state.positions.has(s));
    if (sells.length > 0) {
      deferredBuys = entering.length > 0 ? entering : null;
      return sells.slice(0, state.hello.caps.max_orders_per_bar);
    }
    const orders: OrderInput[] = buyOrders(state, entering);
    return orders.slice(0, state.hello.caps.max_orders_per_bar);
  },
});
