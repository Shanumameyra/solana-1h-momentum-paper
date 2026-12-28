# Solana 1H Momentum Paper Bot

[![make.fun bounty](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-4f6b32c7.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-4f6b32c7)
[![rank](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-4f6b32c7/Shanumameyra/solana-1h-momentum-paper/rank.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-4f6b32c7)
[![reward](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-4f6b32c7/Shanumameyra/solana-1h-momentum-paper/reward.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-4f6b32c7)

A deterministic paper-trading bot for make.fun's `solana-bars-1h` template
(`bars-forward-72h`, ranked by net PnL). Paper money only; no real funds.

## Strategy

Cross-sectional momentum with a cash refuge, shaped for a 72-bar hourly
window, long only, 25% max weight per symbol, and a prize only above the
equal-weight buy-and-hold baseline:

- Score each symbol by its trailing 12-bar log return, penalised 1% when the
  close is below its 6-bar simple moving average.
- Rebalance every 8 bars into the top 4 symbols scoring above +0.5%,
  equal-sized and capped at the weight cap. Symbols leaving the target are
  sold whole; when nothing clears the bar, the bot holds cash.
- Buys after a selling rebalance are deferred one bar, since sell proceeds
  land at the next open and cannot fund same-reply buys.
- From tradable bar 40, if fewer than 8 fills have landed, the entry gate
  widens so the book still meets the 8-trade guardrail.
- Buy orders refuse gaps beyond 2% past the decision close; sells allow 5%.

Parameters were picked on the kit's dev window and rolling 72-bar slices of
it, preferring a robust plateau over the single best cell. The bot is fully
deterministic: no clock, no environment, no randomness.

## Layout

- `main.ts` — the strategy (entrypoint, run by the grader with Node 22).
- `vendor/makefun-bars.ts` — the kit's `agent-fun/bars-replay/v1` SDK shim,
  vendored unchanged as the kit instructs.

## License

MIT — see `LICENSE`.
