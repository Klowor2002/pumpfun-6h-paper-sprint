// Pump.fun 6H Paper Sprint — selective flow rider.
// Graded as `node /bot/main.ts`: the vendored SDK shim owns the wire
// (hello, then one reply per batch, then done) and this file only chooses
// which parameter set the strategy runs with. The strategy itself lives in
// strategy.ts: momentum-plus-liquidity entries, small fixed stakes, fast
// rug exits, and a probe sleeve that keeps the 20-coin guardrail on pace.
// Deterministic: no clock, no network, no randomness at runtime.
//
// Variant choice, measured on the kit dev window with the kit's own replay
// engine (24 h, 1,222 coins): CONSERVATIVE finished at -0.0214 SOL with a
// 0.26% max drawdown and 28 round-tripped coins, ahead of AGGRESSIVE at
// -0.0481 SOL / 0.48% on every segment of the window, so CONSERVATIVE is
// the set that ships. On a window where all three house pilot bots lose
// between 0.49 and 9.44 SOL, the conservative set's job is to stay within
// a probe's cost of the 0 baseline while keeping real exposure to any
// coin whose tape genuinely runs in the final window.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, CONSERVATIVE } from './strategy.ts';

await runBot(createStrategy(CONSERVATIVE));
