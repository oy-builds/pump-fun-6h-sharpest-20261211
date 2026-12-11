// Sharpest sprint bot: buy confirmed early momentum, leave fast.
// Design notes (written for this entry):
//  - Fees are ~1.25% each way plus a fixed tx fee, and fills land 2 slots late,
//    so a trade needs a real move, not noise. Entries require several distinct
//    buyers pushing price up together, which is harder to fake than one wallet.
//  - Size is small (about 1-1.5% of the 10 SOL bankroll per coin, never above
//    the harness cap of 1% of real reserves). Five slots max, so worst case
//    exposure stays a small slice of capital and drawdown stays contained.
//  - Exits are mechanical: hard stop, take-profit, trailing stop once a trade
//    has worked, and a time stop so dead coins free their slot for a live one.
//  - A coin is bought at most once. Re-entering the same mint after an exit
//    mostly pays fees twice for the same move, and the guardrail wants breadth
//    (20+ distinct mints), so fresh coins are preferred.
//  - If breadth is falling behind late in the window, entry thresholds ease
//    gradually rather than in a panic at the end.

import type { Batch, BotState, OrderInput } from './vendor/makefun-bot.ts';

const SOL = 1_000_000_000;

interface MintStats {
  firstSlot: number;
  lastSlot: number;
  trades: number;
  buys: number;
  sells: number;
  buySol: number; // recent-window buy volume, SOL
  sellSol: number; // recent-window sell volume, SOL
  buyers: Set<string>;
  priceAt: { slot: number; price: number }[]; // sparse price history
  peakPrice: number;
  lastPrice: number;
}

interface OpenTrade {
  entrySlot: number;
  peakReturn: number;
  sold: boolean;
}

// Tuning history from local practice grades: v1 (loose momentum) traded 102
// coins and fees ate the edge; v2 (stricter, later confirmation) was worse
// per trade -- by the time momentum is obvious, the move is mostly done.
// v3 therefore enters earlier on strong buy flow into younger curves and
// scalps: quicker take-profit, tighter stop, shorter holds.
const CFG = {
  minRealSol: 3, // need >=1 SOL real reserve for a 0.01 SOL buy under the 1% cap; 3 gives headroom
  maxRealSol: 40, // very mature curves move slower; the sprint edge is earlier
  minBuys: 8,
  minBuyers: 6,
  minBuyShare: 0.72, // buy volume / total volume in the recent window
  minRecentVolSol: 1.5, // real money must be moving, not dust prints
  minMomentum: 0.04, // price up at least 4% over the lookback: early, not confirmed-late
  maxMomentum: 0.35, // already parabolic: late buyers are exit liquidity
  lookbackSlots: 600, // ~4 minutes of slots
  baseSizeSol: 0.09,
  maxSizeSol: 0.14,
  stopLoss: -0.06,
  takeProfit: 0.16,
  trailArm: 0.08, // trailing stop arms after +8%
  trailGiveback: 0.05, // exit if peak return gives back 5 points
  maxHoldSlots: 900, // ~6 minutes, then recycle the slot
  staleHoldSlots: 400, // if it has not worked by now and is red, leave
  sellFeeAllowance: 0.014, // approx curve fees on the way out
};

function priceOf(vQuote: bigint, vToken: bigint): number {
  if (vToken === 0n) return 0;
  // Scale to avoid bigint->float overflow on raw reserve magnitudes.
  return Number(vQuote / 1000n) / Number(vToken / 1000n + 1n);
}

export class SharpestBot {
  private stats = new Map<string, MintStats>();
  private open = new Map<string, OpenTrade>();
  private everBought = new Set<string>();
  private firstSlot = -1;
  private ordersSent = 0;

  onBatch(state: BotState, batch: Batch): OrderInput[] {
    if (this.firstSlot < 0) this.firstSlot = batch.slot;
    this.ingest(batch);
    const orders: OrderInput[] = [];
    const pendingMints = new Set<string>();
    for (const p of state.pending.values()) pendingMints.add(p.order.mint);

    // --- exits first: freeing a slot matters more than a new entry ---
    for (const [mint, holding] of state.positions) {
      if (pendingMints.has(mint)) continue;
      const curve = state.curves.get(mint);
      if (!curve || curve.complete) continue;
      const trade = this.open.get(mint) ?? { entrySlot: batch.slot, peakReturn: 0, sold: false };
      this.open.set(mint, trade);
      const mark = Number(holding.token_amount) * priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
      const cost = Number(holding.cost_lamports);
      if (cost <= 0) continue;
      const ret = mark / cost - 1 - CFG.sellFeeAllowance;
      if (ret > trade.peakReturn) trade.peakReturn = ret;
      const held = batch.slot - trade.entrySlot;
      const st = this.stats.get(mint);
      const flowTurned = st !== undefined && st.sells >= 3 && st.sellSol > st.buySol * 0.9;
      let exit = false;
      if (ret <= CFG.stopLoss) exit = true;
      else if (ret >= CFG.takeProfit) exit = true;
      else if (trade.peakReturn >= CFG.trailArm && ret <= trade.peakReturn - CFG.trailGiveback) exit = true;
      else if (held >= CFG.maxHoldSlots) exit = true;
      else if (held >= CFG.staleHoldSlots && ret < -0.02) exit = true;
      else if (flowTurned && ret < 0.03 && held >= 120) exit = true;
      if (exit && !trade.sold) {
        trade.sold = true;
        orders.push({
          side: 'sell',
          mint,
          token_amount: holding.token_amount,
          max_slippage_bps: 900,
        });
      }
    }

    // --- entries ---
    const cap = state.hello.caps.max_orders_per_batch;
    const slotsFree = state.hello.caps.max_open_positions - state.committedPositionCount();
    if (slotsFree <= 0 || orders.length >= cap) return orders.slice(0, cap);

    // Breadth pressure: the run is 6h (~54k slots). Ease thresholds if the
    // distinct-mint count is behind a rough linear pace toward 24 mints.
    const elapsed = batch.slot - this.firstSlot;
    const paceTarget = Math.min(24, (elapsed / 48000) * 24);
    const behind = paceTarget - this.everBought.size;
    const ease = behind > 6 ? 0.55 : behind > 3 ? 0.75 : 1;

    const candidates: { mint: string; score: number; size: bigint }[] = [];
    for (const [mint, st] of this.stats) {
      if (this.everBought.has(mint) || state.positions.has(mint) || pendingMints.has(mint)) continue;
      if (batch.slot - st.lastSlot > 90) continue; // must still be trading now
      const curve = state.curves.get(mint);
      if (!curve || curve.complete) continue;
      const realSol = Number(curve.real_quote_reserves) / SOL;
      if (realSol < CFG.minRealSol || realSol > CFG.maxRealSol) continue;
      if (st.buys < Math.max(4, Math.floor(CFG.minBuys * ease))) continue;
      if (st.buyers.size < Math.max(3, Math.floor(CFG.minBuyers * ease))) continue;
      const totalVol = st.buySol + st.sellSol;
      if (totalVol < CFG.minRecentVolSol * ease) continue;
      const buyShare = st.buySol / totalVol;
      if (buyShare < CFG.minBuyShare * (ease < 1 ? 0.92 : 1)) continue;
      const past = this.priceAgo(st, batch.slot - CFG.lookbackSlots);
      if (past <= 0 || st.lastPrice <= 0) continue;
      const momentum = st.lastPrice / past - 1;
      if (momentum < CFG.minMomentum * ease || momentum > CFG.maxMomentum) continue;
      // Reject coins already well off their peak: momentum is rolling over.
      if (st.peakPrice > 0 && st.lastPrice < st.peakPrice * 0.82) continue;

      const maxBuy = state.maxBuyLamports(mint);
      if (maxBuy < 12_000_000n) continue; // keep buys comfortably over the 0.01 SOL guardrail
      const strength = Math.min(1.5, momentum * 3) + (buyShare - 0.68);
      const wantSol = Math.min(CFG.maxSizeSol, CFG.baseSizeSol * (0.8 + strength * 0.35));
      let size = BigInt(Math.floor(wantSol * SOL));
      const capped = (maxBuy * 95n) / 100n;
      if (size > capped) size = capped;
      if (size < 12_000_000n) continue;
      const score = momentum * 2 + buyShare + Math.min(0.5, st.buyers.size / 40);
      candidates.push({ mint, score, size });
    }

    candidates.sort((a, b) => b.score - a.score);
    let freeCash = state.freeCashLamports();
    let room = slotsFree;
    for (const c of candidates) {
      if (room <= 0 || orders.length >= cap) break;
      if (c.size + 200_000n > freeCash) continue;
      freeCash -= c.size + 200_000n;
      room -= 1;
      this.everBought.add(c.mint);
      this.open.set(c.mint, { entrySlot: batch.slot, peakReturn: 0, sold: false });
      this.ordersSent += 1;
      orders.push({
        side: 'buy',
        mint: c.mint,
        quote_lamports: c.size,
        max_slippage_bps: 700,
      });
    }
    return orders.slice(0, cap);
  }

  private ingest(batch: Batch): void {
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        if (!this.stats.has(e.mint)) {
          this.stats.set(e.mint, {
            firstSlot: e.slot,
            lastSlot: e.slot,
            trades: 0,
            buys: 0,
            sells: 0,
            buySol: 0,
            sellSol: 0,
            buyers: new Set(),
            priceAt: [],
            peakPrice: 0,
            lastPrice: 0,
          });
        }
      } else if (e.event === 'TradeEvent') {
        let st = this.stats.get(e.mint);
        if (!st) {
          st = {
            firstSlot: e.slot,
            lastSlot: e.slot,
            trades: 0,
            buys: 0,
            sells: 0,
            buySol: 0,
            sellSol: 0,
            buyers: new Set(),
            priceAt: [],
            peakPrice: 0,
            lastPrice: 0,
          };
          this.stats.set(e.mint, st);
        }
        // Decay the flow window so old volume stops counting as "now".
        const gap = e.slot - st.lastSlot;
        if (gap > 0) {
          const decay = Math.pow(0.5, gap / 450);
          st.buySol *= decay;
          st.sellSol *= decay;
          if (gap > 2400) {
            st.buys = 0;
            st.sells = 0;
            st.buyers.clear();
          }
        }
        st.lastSlot = e.slot;
        st.trades += 1;
        const sol = Number(BigInt(e.quote_amount)) / SOL;
        if (e.is_buy) {
          st.buys += 1;
          st.buySol += sol;
          st.buyers.add(e.user);
        } else {
          st.sells += 1;
          st.sellSol += sol;
        }
        const price = priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
        if (price > 0) {
          st.lastPrice = price;
          if (price > st.peakPrice) st.peakPrice = price;
          const last = st.priceAt[st.priceAt.length - 1];
          if (!last || e.slot - last.slot >= 40) {
            st.priceAt.push({ slot: e.slot, price });
            while (st.priceAt.length > 80) st.priceAt.shift();
          }
        }
      }
    }
    // Prune dead mints occasionally so the map stays small over 6 hours.
    if (batch.seq % 2000 === 1999) {
      for (const [mint, st] of this.stats) {
        if (batch.slot - st.lastSlot > 6000 && !this.open.has(mint)) this.stats.delete(mint);
      }
    }
  }

  private priceAgo(st: MintStats, targetSlot: number): number {
    let best = 0;
    for (const p of st.priceAt) {
      if (p.slot <= targetSlot) best = p.price;
      else break;
    }
    // If history does not reach that far back, the earliest point is the base,
    // but only if the coin is at least a little seasoned.
    if (best === 0 && st.priceAt.length >= 3) best = st.priceAt[0].price;
    return best;
  }
}
