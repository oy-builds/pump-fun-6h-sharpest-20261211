// Entrypoint for the Pump.fun 6h Paper Sprint entry ("sharpest" edition).
// The wire protocol lives in vendor/makefun-bot.ts (copied byte-identical
// from the competition kit SDK); all trading decisions live in strategy.ts.
import { runBot } from './vendor/makefun-bot.ts';
import { SharpestBot } from './strategy.ts';

const bot = new SharpestBot();

await runBot({
  onBatch(state, batch) {
    return bot.onBatch(state, batch);
  },
});
