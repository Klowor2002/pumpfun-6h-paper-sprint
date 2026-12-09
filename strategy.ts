// Selective flow rider for the pump.fun 6-hour paper sprint (agent-fun/replay/v2).
//
// Idea in one paragraph: most fresh pump.fun curves are traps, so this bot spends
// most of its life in cash. It only buys a coin after the coin's own tape has
// proved three things at once: real buyers are arriving (several distinct
// wallets, net SOL flowing in, the newer half of the window at least as strong
// as the older half), the curve already holds real liquidity (enough real SOL
// that a small fixed stake is a rounding error, not the market), and the price
// is rising but has not gone vertical. Positions are small and fixed-size, one
// per coin, and every position carries its exit rules from the moment it opens:
// stop loss, take profit, a trailing stop once it is comfortably up, an instant
// exit when the creator sells or a whale-sized sell lands, a fade exit when the
// flow turns, a stale exit when the tape goes quiet, and a hard time limit.
// Holding cash is a position: the house baseline is 0, so a coin that cannot
// pass every gate is simply skipped.
//
// A separate, deliberately boring pacing sleeve protects the guardrail bar
// (round trips of at least 0.01 SOL on at least 20 distinct coins). If the
// count of finished round trips falls behind the pace the clock implies, the
// bot opens tiny probe round trips on the most liquid active curves and closes
// them as soon as they land. Probes are insurance, sized so that even twenty
// of them going wrong costs less than one bad momentum entry.
//
// Everything is a pure function of the hello, batch and slot stream: no clock,
// no network, no files, no randomness. Prices and flows are tracked per coin
// from the events themselves, in insertion order, so two runs over the same
// data produce the same orders byte for byte.

import { BPS, type Batch, type BotState, type OrderInput, type Pubkey } from './vendor/makefun-bot.ts';

export interface RiderParams {
  /** Slots of tape the entry signal reads. */
  window: number;
  /** A coin may first be bought only between these ages (slots since create). */
  minAge: number;
  maxAge: number;
  /** Real SOL reserve window at entry, in SOL. */
  minReserveSol: number;
  maxReserveSol: number;
  /** Net SOL (buys minus sells) required inside the window. */
  minNetSol: number;
  /** Buy trades and distinct non-creator buyers required inside the window. */
  minWindowBuys: number;
  minWindowBuyers: number;
  /** Sells may be at most this share of gross window flow. */
  maxSellShare: number;
  /** One wallet may be at most this share of window buy SOL. */
  maxSingleBuyerShare: number;
  /** Price change inside the window: at least minUp, at most maxUp (fractions). */
  minUp: number;
  maxUp: number;
  /** Newer-half net flow must be at least accel times the older half's. */
  accel: number;
  /** Price must sit at least this close to the window high (fraction of it). */
  nearHigh: number;
  /** Price over the create price may not exceed this multiple at entry. */
  maxRunupX: number;
  /** Fixed stake per position, and the smallest buy worth its tx fee (SOL). */
  stakeSol: number;
  minBuySol: number;
  /** Pyramid adds: at most this many, each addSol, once price is addStep above the last buy. */
  maxAdds: number;
  addSol: number;
  addStep: number;
  /** Buy slippage tolerance (bps); exits always use 10000. */
  buySlipBps: number;
  /** Exit fractions against cost: stop loss, take profit, trailing arm/giveback. */
  stopLoss: number;
  takeProfit: number;
  trailArm: number;
  trailGive: number;
  /** Exit when net flow over the last fadeWindow slots drops below -fadeNetSol. */
  fadeWindow: number;
  fadeNetSol: number;
  /** Exit at once when the creator sells while held (off: creator sells are tape, not verdicts). */
  exitOnDevSell: boolean;
  /** Exit on a single recorded sell of at least this many SOL while held. */
  bigSellSol: number;
  /** Exit when no trade has touched the coin for this many slots. */
  staleSlots: number;
  /** Hard holding limit in slots. */
  maxHold: number;
  /** Slots after an exit before the same coin may be entered again; entries per coin cap. */
  cooldown: number;
  maxEntriesPerCoin: number;
  /** Most momentum positions open at once (one slot of headroom stays free). */
  maxMain: number;
  /** Most SOL at cost across all open positions at once. */
  maxExposureSol: number;
  /** Stop opening new momentum positions after this equity drawdown from the peak. */
  brakeDrawdown: number;
  /** Guardrail pacing: round trips wanted, the seconds they are paced over, probe size. */
  targetCoins: number;
  paceSecs: number;
  probeSol: number;
}

/** Cautious settings: only the strongest, best-proved tapes qualify; tiny stakes. */
export const CONSERVATIVE: RiderParams = {
  window: 60,
  minAge: 1200,
  maxAge: 5000,
  minReserveSol: 15,
  maxReserveSol: 50,
  minNetSol: 4.5,
  minWindowBuys: 12,
  minWindowBuyers: 14,
  maxSellShare: 0.25,
  maxSingleBuyerShare: 0.45,
  minUp: 0.05,
  maxUp: 0.8,
  accel: 1,
  nearHigh: 0.95,
  maxRunupX: 5,
  stakeSol: 0.03,
  minBuySol: 0.02,
  maxAdds: 0,
  addSol: 0,
  addStep: 0,
  buySlipBps: 1200,
  stopLoss: 0.11,
  takeProfit: 0.5,
  trailArm: 0.3,
  trailGive: 0.12,
  fadeWindow: 15,
  fadeNetSol: 0.7,
  exitOnDevSell: true,
  bigSellSol: 1.2,
  staleSlots: 100,
  maxHold: 700,
  cooldown: 300,
  maxEntriesPerCoin: 1,
  maxMain: 3,
  maxExposureSol: 0.8,
  brakeDrawdown: 0.1,
  targetCoins: 22,
  paceSecs: 21600,
  probeSol: 0.012,
};

/** Bolder settings: a notch looser on every gate, larger stakes, one pyramid add. */
export const AGGRESSIVE: RiderParams = {
  window: 50,
  minAge: 900,
  maxAge: 4000,
  minReserveSol: 12,
  maxReserveSol: 55,
  minNetSol: 3.5,
  minWindowBuys: 10,
  minWindowBuyers: 12,
  maxSellShare: 0.25,
  maxSingleBuyerShare: 0.45,
  minUp: 0.05,
  maxUp: 0.8,
  accel: 1,
  nearHigh: 0.95,
  maxRunupX: 6,
  stakeSol: 0.05,
  minBuySol: 0.02,
  maxAdds: 1,
  addSol: 0.03,
  addStep: 0.14,
  buySlipBps: 1500,
  stopLoss: 0.12,
  takeProfit: 0.6,
  trailArm: 0.32,
  trailGive: 0.14,
  fadeWindow: 15,
  fadeNetSol: 0.7,
  exitOnDevSell: true,
  bigSellSol: 1.2,
  staleSlots: 100,
  maxHold: 800,
  cooldown: 240,
  maxEntriesPerCoin: 1,
  maxMain: 4,
  maxExposureSol: 1.6,
  brakeDrawdown: 0.12,
  targetCoins: 22,
  paceSecs: 21600,
  probeSol: 0.012,
};

const LAMPORTS = 1_000_000_000;
const CURVE_FEE_BPS = 125n; // protocol 95 + creator 30, the fallback pair in hello.fees

/** SOL a sale of `tokens` returns against reserves (vq, vt) after curve fees, before the tx fee. */
function saleProceeds(tokens: bigint, vq: bigint, vt: bigint): bigint {
  if (tokens <= 0n || vt <= 0n) return 0n;
  const gross = (tokens * vq) / (vt + tokens);
  return gross - (gross * CURVE_FEE_BPS + BPS - 1n) / BPS;
}

interface TapeTrade {
  slot: number;
  buy: boolean;
  sol: number;
  user: Pubkey;
}

interface CoinTape {
  createdSlot: number;
  creator: Pubkey;
  createVq: bigint;
  createVt: bigint;
  /** Recent trades, oldest first; pruned to the longest lookback the strategy reads. */
  trades: TapeTrade[];
  /** Price (vq/vt) sampled at each trade, parallel to trades. */
  prices: number[];
  devSold: boolean;
  lastTradeSlot: number;
  complete: boolean;
  entries: number;
  lastExitSlot: number;
  /** A probe round trip already used this coin (probes never repeat a coin). */
  probed: boolean;
}

interface OpenPosition {
  openedSlot: number;
  txPaid: bigint;
  bestValue: bigint;
  addsSent: number;
  lastBuyPrice: number;
  exiting: boolean;
  probe: boolean;
  /** True once any buy for this position has actually filled. */
  filled: boolean;
}

export function createStrategy(p: RiderParams) {
  const tapes = new Map<Pubkey, CoinTape>();
  const open = new Map<Pubkey, OpenPosition>();
  const probeFlight = new Map<Pubkey, boolean>(); // mint -> true once its probe sell is sent
  const tripped = new Set<Pubkey>(); // mints with a finished round trip of >= 0.01 SOL
  const spentOnMint = new Map<Pubkey, bigint>(); // filled buy lamports per mint, for the trip test
  let firstTime: number | null = null;
  let lastTime = 0;
  let peakEquity = 0n;
  let brakeOn = false;

  const keepSlots = Math.max(p.window, p.fadeWindow) + 8;

  function noteEvents(batch: Batch): void {
    for (const e of batch.events) {
      if (e.block_time !== null) {
        if (firstTime === null) firstTime = e.block_time;
        if (e.block_time > lastTime) lastTime = e.block_time;
      }
      if (e.event === 'CreateEvent') {
        if (!tapes.has(e.mint)) {
          tapes.set(e.mint, {
            createdSlot: e.slot,
            creator: e.creator,
            createVq: BigInt(e.virtual_quote_reserves),
            createVt: BigInt(e.virtual_token_reserves),
            trades: [],
            prices: [],
            devSold: false,
            lastTradeSlot: e.slot,
            complete: false,
            entries: 0,
            lastExitSlot: -1,
            probed: false,
          });
        }
      } else if (e.event === 'TradeEvent') {
        const t = tapes.get(e.mint);
        if (t === undefined) continue;
        const sol = Number(BigInt(e.sol_amount)) / LAMPORTS;
        t.trades.push({ slot: e.slot, buy: e.is_buy, sol, user: e.user });
        t.prices.push(Number(BigInt(e.virtual_quote_reserves)) / Number(BigInt(e.virtual_token_reserves)));
        t.lastTradeSlot = e.slot;
        if (!e.is_buy && e.user === t.creator) t.devSold = true;
        const cutoff = e.slot - keepSlots;
        let drop = 0;
        while (drop < t.trades.length && t.trades[drop]!.slot <= cutoff) drop++;
        if (drop > 0) {
          t.trades.splice(0, drop);
          t.prices.splice(0, drop);
        }
      } else {
        const t = tapes.get(e.mint);
        if (t !== undefined) t.complete = true;
      }
    }
  }

  interface WindowStats {
    net: number;
    grossBuy: number;
    grossSell: number;
    buys: number;
    buyers: Set<Pubkey>;
    topBuyerSol: number;
    firstPrice: number;
    lastPrice: number;
    highPrice: number;
    olderNet: number;
    newerNet: number;
  }

  function windowStats(t: CoinTape, nowSlot: number, span: number): WindowStats | null {
    const from = nowSlot - span;
    let i = t.trades.length - 1;
    while (i >= 0 && t.trades[i]!.slot > from) i--;
    const start = i + 1;
    if (start >= t.trades.length) return null;
    const midSlot = nowSlot - span / 2;
    const s: WindowStats = {
      net: 0, grossBuy: 0, grossSell: 0, buys: 0, buyers: new Set(),
      topBuyerSol: 0, firstPrice: 0, lastPrice: 0, highPrice: 0, olderNet: 0, newerNet: 0,
    };
    const perBuyer = new Map<Pubkey, number>();
    for (let j = start; j < t.trades.length; j++) {
      const tr = t.trades[j]!;
      const px = t.prices[j]!;
      if (s.firstPrice === 0) s.firstPrice = px;
      s.lastPrice = px;
      if (px > s.highPrice) s.highPrice = px;
      if (tr.buy) {
        s.net += tr.sol;
        s.grossBuy += tr.sol;
        s.buys++;
        if (tr.user !== t.creator) {
          s.buyers.add(tr.user);
          perBuyer.set(tr.user, (perBuyer.get(tr.user) ?? 0) + tr.sol);
        }
        if (tr.slot <= midSlot) s.olderNet += tr.sol; else s.newerNet += tr.sol;
      } else {
        s.net -= tr.sol;
        s.grossSell += tr.sol;
        if (tr.slot <= midSlot) s.olderNet -= tr.sol; else s.newerNet -= tr.sol;
      }
    }
    for (const v of perBuyer.values()) if (v > s.topBuyerSol) s.topBuyerSol = v;
    return s;
  }

  function entrySignal(state: BotState, mint: Pubkey, t: CoinTape): boolean {
    const age = state.slot - t.createdSlot;
    if (age < p.minAge || age > p.maxAge) return false;
    if (t.devSold || t.complete) return false;
    if (t.entries >= p.maxEntriesPerCoin) return false;
    if (t.lastExitSlot >= 0 && state.slot - t.lastExitSlot < p.cooldown) return false;
    const curve = state.curves.get(mint);
    if (curve === undefined || curve.complete) return false;
    const reserveSol = Number(curve.real_quote_reserves) / LAMPORTS;
    if (reserveSol < p.minReserveSol || reserveSol > p.maxReserveSol) return false;
    const w = windowStats(t, state.slot, p.window);
    if (w === null || w.firstPrice <= 0) return false;
    if (w.net < p.minNetSol) return false;
    if (w.buys < p.minWindowBuys || w.buyers.size < p.minWindowBuyers) return false;
    const gross = w.grossBuy + w.grossSell;
    if (gross > 0 && w.grossSell / gross > p.maxSellShare) return false;
    if (w.grossBuy > 0 && w.topBuyerSol / w.grossBuy > p.maxSingleBuyerShare) return false;
    const up = w.lastPrice / w.firstPrice - 1;
    if (up < p.minUp || up > p.maxUp) return false;
    if (w.highPrice > 0 && w.lastPrice < p.nearHigh * w.highPrice) return false;
    if (w.olderNet > 0 && w.newerNet < p.accel * w.olderNet) return false;
    const createPrice = Number(t.createVq) / Number(t.createVt);
    if (createPrice > 0 && w.lastPrice / createPrice > p.maxRunupX) return false;
    return true;
  }

  function noteFills(state: BotState, batch: Batch): void {
    for (const f of batch.fills) {
      if (f.client_id.startsWith('_')) {
        // A harness close (completion or final flatten) finishes the trip too.
        const spent = spentOnMint.get(f.mint) ?? 0n;
        if (spent >= 10_000_000n) tripped.add(f.mint);
        open.delete(f.mint);
        probeFlight.delete(f.mint);
        const t = tapes.get(f.mint);
        if (t !== undefined) t.lastExitSlot = f.slot;
        continue;
      }
      if (f.status !== 'filled') {
        // A buy that never filled must not leave a ghost position behind: it
        // would block re-entry and leak the open-position budget forever.
        if (f.side === 'buy') {
          const o = open.get(f.mint);
          const stillPending = [...state.pending.values()].some((pend) => pend.order.mint === f.mint && pend.order.side === 'buy');
          if (o !== undefined && !o.filled && !state.positions.has(f.mint) && !stillPending) open.delete(f.mint);
          if (!state.positions.has(f.mint)) probeFlight.delete(f.mint);
          if (f.status === 'failed') {
            const oo = open.get(f.mint);
            if (oo !== undefined) oo.txPaid += BigInt(f.tx_fee_lamports);
          }
        }
        continue;
      }
      if (f.side === 'buy') {
        spentOnMint.set(f.mint, (spentOnMint.get(f.mint) ?? 0n) + BigInt(f.quote_lamports));
        if (!open.has(f.mint)) {
          open.set(f.mint, {
            openedSlot: f.slot,
            txPaid: BigInt(f.tx_fee_lamports),
            bestValue: 0n,
            addsSent: 0,
            lastBuyPrice: 0,
            exiting: false,
            probe: probeFlight.has(f.mint),
            filled: true,
          });
        } else {
          const o = open.get(f.mint)!;
          o.txPaid += BigInt(f.tx_fee_lamports);
          o.filled = true;
        }
      } else {
        const o = open.get(f.mint);
        if (o !== undefined) o.txPaid += BigInt(f.tx_fee_lamports);
        if (!state.positions.has(f.mint)) {
          const spent = spentOnMint.get(f.mint) ?? 0n;
          if (spent >= 10_000_000n) tripped.add(f.mint);
          open.delete(f.mint);
          probeFlight.delete(f.mint);
          const t = tapes.get(f.mint);
          if (t !== undefined) t.lastExitSlot = f.slot;
        }
      }
    }
  }

  function positionValue(state: BotState, mint: Pubkey, tokens: bigint): bigint {
    const curve = state.curves.get(mint);
    if (curve === undefined) return 0n;
    return saleProceeds(tokens, curve.virtual_quote_reserves, curve.virtual_token_reserves);
  }

  function equityLamports(state: BotState): bigint {
    let eq = state.cash;
    for (const [mint, pos] of state.positions) eq += positionValue(state, mint, pos.token_amount);
    return eq;
  }

  function onBatch(state: BotState, batch: Batch): OrderInput[] {
    noteEvents(batch);
    noteFills(state, batch);
    const orders: OrderInput[] = [];
    const cap = state.hello.caps.max_orders_per_batch;
    const tx = state.txFeeLamports();
    let free = state.freeCashLamports();

    // Drawdown brake: once equity falls brakeDrawdown from its peak, no new
    // momentum entries open until equity recovers to 97% of the peak. Probes
    // and exits are never braked.
    const eq = equityLamports(state);
    if (eq > peakEquity) peakEquity = eq;
    if (peakEquity > 0n) {
      const dd = Number(peakEquity - eq) / Number(peakEquity);
      if (!brakeOn && dd >= p.brakeDrawdown) brakeOn = true;
      if (brakeOn && dd <= 0.03) brakeOn = false;
    }

    const pendingSell = new Set<Pubkey>();
    for (const pend of state.pending.values()) if (pend.order.side === 'sell') pendingSell.add(pend.order.mint);
    const pendingBuy = new Set<Pubkey>();
    for (const pend of state.pending.values()) if (pend.order.side === 'buy') pendingBuy.add(pend.order.mint);

    // ---- exits first: a slot spent selling is never spent buying
    for (const [mint, pos] of state.positions) {
      if (orders.length >= cap) break;
      if (pendingSell.has(mint)) continue;
      const o = open.get(mint);
      if (o === undefined) continue;
      const t = tapes.get(mint);
      const value = positionValue(state, mint, pos.token_amount) - tx;
      if (value > o.bestValue) o.bestValue = value;
      const basis = pos.cost_lamports + o.txPaid;
      let exit = false;
      if (o.probe) {
        exit = true; // a probe closes on the first batch after it lands
      } else if (basis > 0n) {
        const v = Number(value);
        const b = Number(basis);
        if (v >= b * (1 + p.takeProfit)) exit = true;
        if (v <= b * (1 - p.stopLoss)) exit = true;
        if (o.bestValue > 0n && Number(o.bestValue) >= b * (1 + p.trailArm) && v <= Number(o.bestValue) * (1 - p.trailGive)) exit = true;
        if (state.slot - o.openedSlot >= p.maxHold) exit = true;
        if (t !== undefined) {
          if (p.exitOnDevSell && t.devSold) exit = true;
          if (state.slot - t.lastTradeSlot >= p.staleSlots) exit = true;
          const fade = windowStats(t, state.slot, p.fadeWindow);
          if (fade !== null && fade.net < -p.fadeNetSol) exit = true;
          for (const e of batch.events) {
            if (e.event === 'TradeEvent' && e.mint === mint && !e.is_buy && Number(BigInt(e.sol_amount)) / LAMPORTS >= p.bigSellSol) exit = true;
          }
          const curve = state.curves.get(mint);
          if (curve !== undefined && curve.complete) exit = true;
        }
      }
      if (!exit) continue;
      orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
      o.exiting = true;
      free -= tx;
    }

    // ---- pyramid adds on positions that are proving themselves
    if (!brakeOn) {
      for (const [mint, pos] of state.positions) {
        if (orders.length >= cap) break;
        const o = open.get(mint);
        if (o === undefined || o.probe || o.exiting || pendingSell.has(mint) || pendingBuy.has(mint)) continue;
        if (o.addsSent >= p.maxAdds || p.addSol <= 0) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        const price = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
        if (o.lastBuyPrice > 0 && price < o.lastBuyPrice * (1 + p.addStep)) continue;
        const value = positionValue(state, mint, pos.token_amount);
        if (value <= pos.cost_lamports) continue; // adds only into a winning position
        const maxBuy = state.maxBuyLamports(mint);
        const want = BigInt(Math.round(p.addSol * LAMPORTS));
        const amount = want < maxBuy ? want : maxBuy;
        if (amount < BigInt(Math.round(p.minBuySol * LAMPORTS))) continue;
        if (free < amount + tx) continue;
        orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: p.buySlipBps });
        o.addsSent++;
        o.lastBuyPrice = price;
        free -= amount + tx;
      }
    }

    // ---- fresh momentum entries, event-driven: only coins this batch touched
    if (!brakeOn) {
      let mainOpen = 0;
      for (const o of open.values()) if (!o.probe) mainOpen++;
      for (const pend of pendingBuy) if (!open.has(pend)) mainOpen++;
      let exposure = 0n;
      for (const pos of state.positions.values()) exposure += pos.cost_lamports;
      const touched = new Set<Pubkey>();
      for (const e of batch.events) touched.add(e.mint);
      for (const mint of touched) {
        if (orders.length >= cap) break;
        if (mainOpen >= p.maxMain) break;
        if (state.positions.has(mint) || pendingBuy.has(mint) || open.has(mint)) continue;
        const t = tapes.get(mint);
        if (t === undefined) continue;
        if (!entrySignal(state, mint, t)) continue;
        const maxBuy = state.maxBuyLamports(mint);
        const want = BigInt(Math.round(p.stakeSol * LAMPORTS));
        const amount = want < maxBuy ? want : maxBuy;
        if (amount < BigInt(Math.round(p.minBuySol * LAMPORTS))) continue;
        if (exposure + amount > BigInt(Math.round(p.maxExposureSol * LAMPORTS))) continue;
        if (free < amount + tx) continue;
        orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: p.buySlipBps });
        const curve = state.curves.get(mint)!;
        open.set(mint, {
          openedSlot: state.slot, txPaid: 0n, bestValue: 0n, addsSent: 0,
          lastBuyPrice: Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves),
          exiting: false, probe: false, filled: false,
        });
        t.entries++;
        mainOpen++;
        exposure += amount;
        free -= amount + tx;
      }
    }

    // ---- guardrail probes: keep the finished-round-trip count on pace
    if (firstTime !== null && tripped.size < p.targetCoins) {
      const elapsed = Math.max(0, lastTime - firstTime);
      // Pace against the target, never beyond it: on a window longer than
      // paceSecs the quota is already earned, not endlessly re-demanded.
      const due = Math.min(p.targetCoins, (p.targetCoins * elapsed) / p.paceSecs);
      const inFlight = probeFlight.size;
      if (tripped.size + inFlight < Math.ceil(due) && elapsed > p.paceSecs * 0.2) {
        // Pick the most liquid coin this batch touched that we have never used.
        let bestMint: Pubkey | null = null;
        let bestReserve = 0;
        for (const e of batch.events) {
          if (state.positions.has(e.mint) || pendingBuy.has(e.mint) || probeFlight.has(e.mint)) continue;
          const t = tapes.get(e.mint);
          if (t === undefined || t.probed || t.complete || tripped.has(e.mint)) continue;
          if (state.slot - t.createdSlot < 200) continue;
          const curve = state.curves.get(e.mint);
          if (curve === undefined || curve.complete) continue;
          const rq = Number(curve.real_quote_reserves) / LAMPORTS;
          if (rq < 5 || rq > 60) continue;
          if (rq > bestReserve) { bestReserve = rq; bestMint = e.mint; }
        }
        if (bestMint !== null && orders.length < cap) {
          const maxBuy = state.maxBuyLamports(bestMint);
          const want = BigInt(Math.round(p.probeSol * LAMPORTS));
          const amount = want < maxBuy ? want : maxBuy;
          if (amount >= 10_000_000n && free >= amount + tx) {
            orders.push({ side: 'buy', mint: bestMint, quote_lamports: amount, max_slippage_bps: 10_000 });
            probeFlight.set(bestMint, false);
            const t = tapes.get(bestMint)!;
            t.probed = true;
            free -= amount + tx;
          }
        }
      }
    }

    return orders;
  }

  return { onBatch };
}
