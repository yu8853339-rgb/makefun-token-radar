// token-radar-01: the value model and the board builder.
//
// The model is a formula, never a list of names. A pre-token protocol's
// implied value is its TVL times the mcap/TVL multiple its category earns
// among protocols whose token already trades, adjusted by how fast its TVL
// is growing, how long it has run with no token, and how many chains it
// reaches. Every number below comes from the snapshot itself.

export interface Protocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: Protocol[];
  watchlist: string[];
}

export interface ScoredRow {
  slug: string;
  name: string;
  rank: number;
  implied_value_usd: number;
  farm_steps: string[];
  category: string;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  age_days: number | null;
  multiple: number;
  growth_factor: number;
  age_factor: number;
  chain_factor: number;
  watchlist: boolean;
}

export interface LiveRow {
  slug: string;
  name: string;
  category: string;
  tvl_usd: number;
  mcap_usd: number;
  multiple: number;
}

export interface Radar {
  rows: ScoredRow[];
  live: LiveRow[];
  meta: {
    as_of: string;
    floor_usd: number;
    protocols_total: number;
    watchlist_total: number;
    tokenless_total: number;
    below_floor_kept: number;
    below_floor_excluded: number;
    above_floor_excluded: number;
    global_multiple: number;
    formula: string;
  };
}

/** Parse and lightly validate the sealed snapshot. */
export function parseSnapshot(text: string): Snapshot {
  const raw = JSON.parse(text) as Snapshot;
  if (!Array.isArray(raw.protocols) || !Array.isArray(raw.watchlist)) {
    throw new Error('snapshot: protocols and watchlist must be arrays');
  }
  for (const p of raw.protocols) {
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number') {
      throw new Error('snapshot: a protocol is missing slug, name or tvl_usd');
    }
    if (!Array.isArray(p.chains)) p.chains = [];
  }
  return raw;
}

/** True when the snapshot records no token for the protocol. */
export function hasNoToken(p: Protocol): boolean {
  return p.gecko_id === null && p.symbol === null;
}

const VERSION_SUFFIX = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const EXCHANGE_PREFIX =
  /^(binance|coinbase|bybit|kraken|bitget|okx|bitfinex|gemini)/i;
const WRAPPED_WORD = /\bwrapped\b|\bstaked\b|\bstaking\b/i;
/** Categories that are a wrapped, staked or bridged product of a token that trades. */
const PRODUCT_CATEGORIES = new Set([
  'Bridge',
  'Canonical Bridge',
  'Liquid Staking',
  'Liquid Restaking',
  'Restaked BTC',
  'CEX',
]);

/**
 * The house's watchlist rule, applied to protocols below the floor as well:
 * a versioned release, a wrapped/staked product, a bridge or a centralised
 * exchange is not a protocol waiting on a launch of its own, so it never
 * ranks as a pre-token candidate. The rule is the same for every protocol;
 * no name is special-cased.
 */
export function isProductOfTradingToken(p: Protocol): boolean {
  if (p.category !== null && PRODUCT_CATEGORIES.has(p.category)) return true;
  if (VERSION_SUFFIX.test(p.name)) return true;
  if (WRAPPED_WORD.test(p.name)) return true;
  if (EXCHANGE_PREFIX.test(p.name)) return true;
  return false;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]!
    : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function clamp(value: number, low: number, high: number): number {
  return Math.max(low, Math.min(high, value));
}

export function daysBetween(from: string, to: string): number {
  const a = Date.parse(`${from}T00:00:00Z`);
  const b = Date.parse(`${to}T00:00:00Z`);
  return Math.max(0, Math.round((b - a) / 86_400_000));
}

/**
 * The category multiple: the median mcap/TVL of the category's protocols
 * whose token already trades, shrunk toward the global median so a category
 * with one or two traded tokens cannot set the price on its own. The
 * shrinkage weight is 5: a category with 15 traded tokens is ~75% its own
 * median, one with a single traded token is ~17%. Clamped to [0.02, 2.0]
 * so an outlier multiple cannot explode a valuation.
 */
export function categoryMultiples(snapshot: Snapshot): {
  byCategory: Map<string, number>;
  global: number;
} {
  const trading = snapshot.protocols.filter(
    (p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0,
  );
  const global = median(trading.map((p) => p.mcap_usd! / p.tvl_usd));
  const byCategory = new Map<string, number>();
  const seen = new Set<string>();
  for (const p of trading) seen.add(p.category ?? 'Unknown');
  for (const category of seen) {
    const values = trading
      .filter((p) => (p.category ?? 'Unknown') === category)
      .map((p) => p.mcap_usd! / p.tvl_usd);
    const own = median(values);
    const shrunk = (values.length * own + 5 * global) / (values.length + 5);
    byCategory.set(category, clamp(shrunk, 0.02, 2.0));
  }
  return { byCategory, global };
}

/**
 * Score one pre-token protocol. Growth is the 7-day TVL change, clamped to
 * +/-30% so one wild week cannot double or halve a valuation; the factor
 * runs 0.80 to 1.20 and a missing reading scores 1.00. Age is the days the
 * protocol has run with no token, capped at 1,500 days, worth up to +25%:
 * a long track record with no token is a launch that has been deliberately
 * held back, not a protocol that never grew. Reach is one percent per chain
 * up to ten. All three factors are small on purpose: TVL and the category
 * multiple do the work, the adjustments only separate near neighbours.
 */
export function scoreProtocol(
  p: Protocol,
  multiple: number,
  asOf: string,
): {
  implied: number;
  growthFactor: number;
  ageFactor: number;
  chainFactor: number;
  ageDays: number | null;
} {
  const growth = p.change_7d === null ? 0 : p.change_7d;
  const growthFactor = 1 + clamp(growth, -30, 30) / 150;
  const ageDays =
    p.listed_at === null ? null : daysBetween(p.listed_at, asOf);
  const ageFactor =
    1 + (ageDays === null ? 0 : (Math.min(ageDays, 1500) / 1500) * 0.25);
  const chainFactor = 1 + Math.min(p.chains.length, 10) * 0.01;
  const implied = Math.max(
    1,
    Math.round(p.tvl_usd * multiple * growthFactor * ageFactor * chainFactor),
  );
  return { implied, growthFactor, ageFactor, chainFactor, ageDays };
}

/** The board: every watchlist protocol, plus every tokenless protocol below
 * the floor that is not a wrapped, staked or bridged product of a token that
 * already trades. Ranked by implied value, ties broken by slug so the
 * order is the same on every run. */
export function buildRadar(snapshot: Snapshot): {
  board: ScoredRow[];
  radar: Radar;
} {
  const { byCategory, global } = categoryMultiples(snapshot);
  const watchlist = new Set(snapshot.watchlist);
  const tokenless = snapshot.protocols.filter(hasNoToken);
  let belowFloorExcluded = 0;
  let aboveFloorExcluded = 0;
  const candidates = tokenless.filter((p) => {
    if (watchlist.has(p.slug)) return true;
    if (p.tvl_usd >= snapshot.floor_usd) {
      // Above the floor but not on the watchlist: the house's rule left
      // it out (a versioned, wrapped, staked or bridged product, or a
      // centralised exchange), so it is not a launch candidate either.
      aboveFloorExcluded += 1;
      return false;
    }
    if (isProductOfTradingToken(p)) {
      belowFloorExcluded += 1;
      return false;
    }
    return true;
  });

  const scored: ScoredRow[] = candidates.map((p) => {
    const multiple =
      byCategory.get(p.category ?? 'Unknown') ?? clamp(global, 0.02, 2.0);
    const s = scoreProtocol(p, multiple, snapshot.as_of);
    return {
      slug: p.slug,
      name: p.name,
      rank: 0,
      implied_value_usd: s.implied,
      farm_steps: farmSteps(p, watchlist.has(p.slug)),
      category: p.category ?? 'Unknown',
      chains: [...p.chains],
      tvl_usd: p.tvl_usd,
      change_7d: p.change_7d,
      age_days: s.ageDays,
      multiple: Math.round(multiple * 10000) / 10000,
      growth_factor: Math.round(s.growthFactor * 10000) / 10000,
      age_factor: Math.round(s.ageFactor * 10000) / 10000,
      chain_factor: Math.round(s.chainFactor * 10000) / 10000,
      watchlist: watchlist.has(p.slug),
    };
  });
  scored.sort((a, b) =>
    b.implied_value_usd !== a.implied_value_usd
      ? b.implied_value_usd - a.implied_value_usd
      : a.slug < b.slug
        ? -1
        : 1,
  );
  scored.forEach((row, i) => {
    row.rank = i + 1;
  });

  // The live set: the comparables the multiples come from. The twelve
  // largest traded tokens by market cap, shown on the dashboard apart from
  // the ranked board so the two populations are never mixed.
  const live: LiveRow[] = snapshot.protocols
    .filter((p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0)
    .sort((a, b) => b.mcap_usd! - a.mcap_usd!)
    .slice(0, 12)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category ?? 'Unknown',
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd!,
      multiple: Math.round((p.mcap_usd! / p.tvl_usd) * 10000) / 10000,
    }));

  const radar: Radar = {
    rows: scored,
    live,
    meta: {
      as_of: snapshot.as_of,
      floor_usd: snapshot.floor_usd,
      protocols_total: snapshot.protocols.length,
      watchlist_total: snapshot.watchlist.length,
      tokenless_total: tokenless.length,
      below_floor_kept: candidates.length - snapshot.watchlist.length,
      below_floor_excluded: belowFloorExcluded,
      above_floor_excluded: aboveFloorExcluded,
      global_multiple: Math.round(global * 10000) / 10000,
      formula:
        'implied = TVL x category multiple (median mcap/TVL of traded tokens in the category, shrunk toward the global median) x growth (1 + 7d change/150, clamped to +/-30%) x age (1 + up to 25% for days listed with no token) x reach (1% per chain, up to 10)',
    },
  };
  return { board: scored, radar };
}

/** Format a dollar amount the way the dashboard prints it. */
export function money(usd: number): string {
  if (usd >= 1_000_000_000) return `$${(usd / 1_000_000_000).toFixed(2)}B`;
  if (usd >= 1_000_000) return `$${(usd / 1_000_000).toFixed(1)}M`;
  if (usd >= 1_000) return `$${(usd / 1_000).toFixed(0)}K`;
  return `$${usd}`;
}

const TRACK_STEP =
  'Track it: open the {name} points page once a week, screenshot your position and wallet history, and keep a simple log of dates and amounts so you can prove activity if the launch asks for it. Cost: free. Time: 5 minutes a week.';

const WATCHLIST_STEP =
  'This one is on the radar watchlist: its TVL is above $50,000,000 with no token recorded, so keep the position active past the 30-day mark and watch for a launch announcement before withdrawing anything. Cost: free. Time: 5 minutes a week.';

/** Farm plans, one five-step set per category. Every step names the
 * protocol, the chain and a concrete action with a cost and a time; the
 * steps differ by what the protocol actually does, so a lending plan is
 * not a swaps plan with the name swapped in. */
const FARM: Record<string, string[]> = {
  Dexs: [
    'Swap $100–$300 of ETH or a stablecoin for the paired asset on {name} on {chain}, one trade a week for four weeks. Cost: about $0.50–$3 in gas per swap plus the trade itself. Time: 10 minutes a week.',
    'Add $200–$500 to a {name} liquidity pool on {chain} and leave it in for at least 30 days. Cost: the pool deposit plus about $1–$4 gas. Time: 15 minutes to set up.',
    'Route a second trade through {name} every week from a different token pair so your activity shows breadth, not one repeated swap. Cost: gas only, about $0.50–$3 a trade. Time: 10 minutes a week.',
    'If {name} shows a points or volume leaderboard, connect the same wallet each time and check your rank weekly; keep the wallet funded with at least $50 of gas. Cost: free to check. Time: 5 minutes a week.',
    'After 30 days, withdraw half the pool position and re-deposit it, which refreshes your activity timestamp without closing the position. Cost: about $1–$4 gas. Time: 10 minutes, once.',
  ],
  Lending: [
    'Deposit $200–$1,000 of a major stablecoin or ETH as collateral into {name} on {chain}. Cost: about $1–$5 gas. Time: 15 minutes.',
    'Borrow 30–40% of your collateral value in a stablecoin and hold it for two weeks, keeping the health factor above 2. Cost: borrow interest, roughly 3–8% a year, plus $1–$5 gas. Time: 10 minutes.',
    'Repay the loan and re-borrow once a month for three months so the account shows repeated use rather than one deposit. Cost: interest plus about $1–$5 gas per cycle. Time: 10 minutes a month.',
    'Supply a second asset type (for example ETH if you started with a stablecoin) so the position is not single-asset. Cost: about $1–$5 gas. Time: 10 minutes, once.',
    TRACK_STEP,
  ],
  Yield: [
    "Deposit $200–$500 into {name}'s main vault on {chain} and leave it compounding for at least 30 days. Cost: about $1–$4 gas. Time: 15 minutes.",
    "Claim or restake the vault's yield once a week instead of letting it sit unclaimed. Cost: about $0.50–$3 gas per claim. Time: 5 minutes a week.",
    'Try a second vault or strategy on {name} with $50–$100 so your wallet touches more than one product. Cost: about $1–$4 gas. Time: 15 minutes, once.',
    'If {name} runs points, link the same wallet to its points page and check the balance weekly; do not split activity across wallets. Cost: free. Time: 5 minutes a week.',
    TRACK_STEP,
  ],
  RWA: [
    "Complete {name}'s verification on {chain} if it asks for KYC, then deposit $200–$1,000 into its tokenised asset vault. Cost: about $1–$5 gas. Time: 20 minutes plus verification.",
    'Hold the position for at least 30 days and collect the yield payout when it lands; do not exit in the first week. Cost: holding is free. Time: 5 minutes a week to check.',
    'Reinvest one yield payout back into the same vault so the position grows instead of sitting flat. Cost: about $1–$4 gas. Time: 10 minutes, once.',
    "Join {name}'s announcements channel and note any snapshot dates for holders; set a calendar reminder for each one. Cost: free. Time: 5 minutes a week.",
    TRACK_STEP,
  ],
  'Risk Curators': [
    'Deposit $200–$500 of a stablecoin into a {name}-curated vault on {chain} and keep it there for 30 days. Cost: about $1–$5 gas. Time: 15 minutes.',
    'Compare two vaults curated by {name} and split the deposit 70/30 across them so you touch both strategies. Cost: about $1–$5 gas per deposit. Time: 15 minutes, once.',
    'Reallocate 20% of the position to a different {name} vault once a month to show active management. Cost: about $1–$5 gas. Time: 10 minutes a month.',
    "Read {name}'s vault risk notes for the vault you use and write down its cap and curator fee so you can answer questions about it later. Cost: free. Time: 10 minutes, once.",
    TRACK_STEP,
  ],
  Restaking: [
    'Restake $100–$300 of liquid-staked ETH through {name} on {chain}. Cost: about $1–$5 gas. Time: 15 minutes.',
    'Delegate to two different operators on {name} instead of one, splitting the stake 50/50. Cost: about $1–$5 gas per delegation. Time: 10 minutes, once.',
    'Keep the restake active for at least 30 days and claim the restaking rewards weekly. Cost: about $0.50–$3 gas per claim. Time: 5 minutes a week.',
    'If {name} shows points, check the points balance weekly from the same wallet and keep the position above $100. Cost: free. Time: 5 minutes a week.',
    TRACK_STEP,
  ],
  CDP: [
    "Open a vault on {name} on {chain} with $200–$500 of ETH collateral and mint 30% of its value in the protocol's stablecoin. Cost: about $1–$5 gas. Time: 15 minutes.",
    'Hold the minted stablecoin for two weeks, then use it to buy back collateral or pay down the vault, keeping the ratio above 200%. Cost: about $1–$5 gas. Time: 10 minutes.',
    'Top up the collateral once with another $50–$100 to show the vault is actively managed. Cost: about $1–$5 gas. Time: 10 minutes, once.',
    "Check the vault's liquidation price weekly and set an alert if the collateral ratio falls below 250%. Cost: free. Time: 5 minutes a week.",
    TRACK_STEP,
  ],
  'Yield Aggregator': [
    "Deposit $200–$500 into {name}'s top strategy on {chain} and leave it auto-compounding for 30 days. Cost: about $1–$4 gas. Time: 15 minutes.",
    'Move $50–$100 into a second {name} strategy with a different asset so the wallet shows two positions. Cost: about $1–$4 gas. Time: 10 minutes, once.',
    "Harvest and restake the yield once a week rather than leaving rewards unclaimed. Cost: about $0.50–$3 gas per harvest. Time: 5 minutes a week.",
    "Compare {name}'s strategy APYs weekly and move 20% of the deposit to the best one once a month. Cost: about $1–$4 gas. Time: 10 minutes a month.",
    TRACK_STEP,
  ],
  'Basis Trading': [
    "Deposit $200–$500 of a stablecoin into {name}'s basis vault on {chain}. Cost: about $1–$5 gas. Time: 15 minutes.",
    'Hold the vault position through at least one funding-rate cycle (about two weeks) and note the yield it pays. Cost: free to hold. Time: 5 minutes a week.',
    'Add a second $100 deposit after two weeks to average into the vault. Cost: about $1–$5 gas. Time: 10 minutes, once.',
    'Keep the same wallet connected to {name} and check the vault performance page weekly so the activity is attributed to one address. Cost: free. Time: 5 minutes a week.',
    TRACK_STEP,
  ],
  Derivatives: [
    'Open a $50–$150 perpetual position on {name} on {chain} with 2x leverage or less and hold it for at least 24 hours. Cost: about $1–$5 gas plus funding. Time: 15 minutes.',
    'Close the position and open a second one the following week so the account shows repeated trading, not a single trade. Cost: about $1–$5 gas per trade. Time: 10 minutes a week.',
    'Place one limit order on {name} in addition to market orders so your activity includes order-book use. Cost: about $1–$5 gas. Time: 10 minutes, once.',
    'Keep total exposure under $300 and set a stop-loss on every position so a bad week cannot wipe the wallet. Cost: free to set. Time: 5 minutes a trade.',
    TRACK_STEP,
  ],
  'Onchain Capital Allocator': [
    'Deposit $200–$500 into a {name} allocation vault on {chain} and keep it invested for 30 days. Cost: about $1–$5 gas. Time: 15 minutes.',
    "Review the vault's allocation report and shift 20% of the deposit to a different {name} strategy once. Cost: about $1–$5 gas. Time: 15 minutes, once.",
    "Claim the vault's distributions when they land and reinvest half of them back into the vault. Cost: about $1–$4 gas. Time: 10 minutes a month.",
    "Follow {name}'s allocation updates weekly and note any new vaults it opens for depositors. Cost: free. Time: 5 minutes a week.",
    TRACK_STEP,
  ],
  'Liquidity Manager': [
    'Deposit $200–$500 into a {name}-managed concentrated liquidity position on {chain} with a narrow range around the current price. Cost: about $1–$5 gas. Time: 15 minutes.',
    "Rebalance the range once when the price moves out of it, following {name}'s suggested range. Cost: about $1–$5 gas. Time: 10 minutes, once.",
    'Collect the trading fees weekly and compound half of them back into the position. Cost: about $0.50–$3 gas per collection. Time: 5 minutes a week.',
    'Keep the position open for at least 30 days; do not withdraw in the first week. Cost: free to hold. Time: 5 minutes a week to check.',
    TRACK_STEP,
  ],
  'Leveraged Farming': [
    'Open a $100–$200 leveraged farm on {name} on {chain} at 2x leverage or less and monitor the health factor daily for the first week. Cost: about $1–$5 gas. Time: 15 minutes to set up.',
    'Close and reopen the farm once after two weeks to refresh activity while keeping leverage at 2x or below. Cost: about $1–$5 gas. Time: 10 minutes, once.',
    'Harvest the farm rewards weekly and restake half of them. Cost: about $0.50–$3 gas per harvest. Time: 5 minutes a week.',
    'Set a liquidation alert and keep the health factor above 1.8 at all times. Cost: free. Time: 5 minutes a day to check.',
    TRACK_STEP,
  ],
  Chain: [
    'Bridge $100–$300 to the {name} chain and hold a native gas balance of at least $20 so every later action is possible. Cost: bridge fee about $1–$10. Time: 15 minutes.',
    'Use a native app on {name} once a week — a swap, a transfer or a contract call — for four weeks in a row. Cost: about $0.10–$2 gas per action. Time: 10 minutes a week.',
    "Deploy or interact with a simple contract on {name} if you can; otherwise stake $50–$100 of the chain's native token through a native validator. Cost: about $1–$5 gas. Time: 20 minutes, once.",
    "Join {name}'s ecosystem announcements and note any testnet or points program dates. Cost: free. Time: 5 minutes a week.",
    TRACK_STEP,
  ],
  'Staking Pool': [
    'Stake $100–$300 through {name} on {chain} and keep it staked for at least 30 days. Cost: about $1–$5 gas. Time: 15 minutes.',
    'Claim the staking rewards weekly and restake half of them. Cost: about $0.50–$3 gas per claim. Time: 5 minutes a week.',
    'Delegate to a second validator or pool on {name} with $50–$100 so the stake is split across two. Cost: about $1–$5 gas. Time: 10 minutes, once.',
    "Check the pool's yield and validator performance weekly from the same wallet. Cost: free. Time: 5 minutes a week.",
    TRACK_STEP,
  ],
  'Anchor BTC': [
    'Deposit $100–$300 of BTC or a BTC-pegged asset into {name} on {chain}. Cost: about $1–$5 gas. Time: 15 minutes.',
    'Hold the deposit for at least 30 days and collect any yield it pays weekly. Cost: about $0.50–$3 gas per claim. Time: 5 minutes a week.',
    'Use the deposit as collateral once, borrowing no more than 30% of its value, and repay it within two weeks. Cost: interest plus about $1–$5 gas. Time: 10 minutes.',
    "Track the peg and the vault's backing weekly and keep the same wallet for all actions. Cost: free. Time: 5 minutes a week.",
    TRACK_STEP,
  ],
};

const DEFAULT_STEPS = [
  'Create or fund a wallet on {chain} with at least $200 in a major asset and $20 for gas. Cost: about $1–$5 gas. Time: 15 minutes.',
  "Use {name}'s main product on {chain} with $100–$300 and keep the position open for at least 30 days. Cost: about $1–$5 gas. Time: 15 minutes.",
  'Repeat the core action once a week for four weeks — a second deposit, a swap, or a claim — so the wallet shows steady use. Cost: about $0.50–$5 gas per action. Time: 10 minutes a week.',
  'If {name} runs a points program, connect the same wallet and check your points weekly; never split activity across wallets. Cost: free. Time: 5 minutes a week.',
  TRACK_STEP,
];

/** Build one row's farm plan from its category template, filled in with the
 * protocol's own name and primary chain. Watchlist rows get a sixth step. */
export function farmSteps(p: Protocol, onWatchlist: boolean): string[] {
  const chain = p.chains.length > 0 ? p.chains[0]! : 'Ethereum';
  const templates = FARM[p.category ?? ''] ?? DEFAULT_STEPS;
  const steps = templates.map((t) =>
    t.replaceAll('{name}', p.name).replaceAll('{chain}', chain),
  );
  if (onWatchlist) {
    steps.push(WATCHLIST_STEP);
  }
  return steps;
}

/** The dashboard's data file: the board rows, the live comparables and the
 * model metadata, as one deterministic script the page reads. */
export function dataScript(radar: Radar): string {
  const payload = {
    as_of: radar.meta.as_of,
    floor_usd: radar.meta.floor_usd,
    protocols_total: radar.meta.protocols_total,
    watchlist_total: radar.meta.watchlist_total,
    tokenless_total: radar.meta.tokenless_total,
    below_floor_kept: radar.meta.below_floor_kept,
    below_floor_excluded: radar.meta.below_floor_excluded,
    above_floor_excluded: radar.meta.above_floor_excluded,
    global_multiple: radar.meta.global_multiple,
    formula: radar.meta.formula,
    rows: radar.rows,
    live: radar.live,
  };
  return `window.RADAR = ${JSON.stringify(payload)};\n`;
}

/** The gate's own shape, checked before writing anything: the board must
 * cover the watchlist, rank 1..N with non-increasing implied values that
 * are not all equal, and every row's farm plan must be 3–12 steps of
 * 20–600 characters. Returns the first problem, or null. */
export function boardIssue(board: ScoredRow[], snapshot: Snapshot): string | null {
  if (board.length < 100) return `board holds ${board.length} rows, fewer than 100`;
  const slugs = new Set(snapshot.protocols.map((p) => p.slug));
  const seen = new Set<string>();
  for (const row of board) {
    if (!slugs.has(row.slug)) return `row names ${row.slug}, not a snapshot protocol`;
    if (seen.has(row.slug)) return `row repeats ${row.slug}`;
    seen.add(row.slug);
    if (!row.name) return `row ${row.slug} has no name`;
    if (row.farm_steps.length < 3 || row.farm_steps.length > 12) {
      return `row ${row.slug} holds ${row.farm_steps.length} farm steps`;
    }
    for (const step of row.farm_steps) {
      const trimmed = step.trim();
      if (trimmed.length < 20 || trimmed.length > 600) {
        return `row ${row.slug} has a farm step of ${trimmed.length} characters`;
      }
    }
  }
  for (const slug of snapshot.watchlist) {
    if (!seen.has(slug)) return `watchlist protocol ${slug} is missing from the board`;
  }
  const sorted = [...board].sort((a, b) => a.rank - b.rank);
  for (let i = 0; i < sorted.length; i += 1) {
    if (sorted[i]!.rank !== i + 1) return `ranks are not exactly 1..${board.length}`;
    if (
      i > 0 &&
      sorted[i]!.implied_value_usd > sorted[i - 1]!.implied_value_usd
    ) {
      return `implied value rises from rank ${i} to rank ${i + 1}`;
    }
  }
  const values = new Set(board.map((r) => r.implied_value_usd));
  if (values.size === 1) return 'every implied value is the same';
  return null;
}
