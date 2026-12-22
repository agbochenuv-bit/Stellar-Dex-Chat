import {
  Asset,
  Horizon,
  Operation,
  TransactionBuilder,
} from '@stellar/stellar-sdk';
import { getStellarDeploymentConfig } from '@/lib/clientEnv';

const STROOPS_PER_ASSET = 10_000_000n;
const QUOTE_TTL_MS = 30_000;
const MAX_ORDER_BOOK_LEVELS = 10;

export interface SwapAsset {
  code: string;
  issuer: string | null;
}

export interface SwapQuote {
  id: string;
  createdAt: number;
  expiresAt: number;
  sourceAccount: string | null;
  networkPassphrase: string;
  source: SwapAsset;
  destination: SwapAsset;
  sourceAmount: string;
  expectedReceive: string;
  minimumReceive: string;
  slippageBps: number;
  priceImpactBps: string | null;
  priceImpactError: string | null;
  networkFeeStroops: string;
  providerFee: '0';
  path: SwapAsset[];
}

export interface OrderBookLevel {
  price: string;
  amount: string;
  total: string;
}

export interface SwapOrderBook {
  bids: OrderBookLevel[];
  asks: OrderBookLevel[];
  fetchedAt: number;
}

export function toAssetUnits(amount: string): bigint {
  if (!/^(?:0|[1-9]\d*)(?:\.\d{1,7})?$/.test(amount)) {
    throw new RangeError('Amount must be a positive decimal with at most 7 places.');
  }
  const [whole, fraction = ''] = amount.split('.');
  const units = BigInt(whole) * STROOPS_PER_ASSET + BigInt(fraction.padEnd(7, '0'));
  if (units <= 0n) throw new RangeError('Amount must be greater than zero.');
  return units;
}

export function fromAssetUnits(units: bigint): string {
  if (units < 0n) throw new RangeError('Asset units cannot be negative.');
  const whole = units / STROOPS_PER_ASSET;
  const fraction = (units % STROOPS_PER_ASSET).toString().padStart(7, '0').replace(/0+$/, '');
  return fraction ? `${whole}.${fraction}` : whole.toString();
}

export function calculateMinimumReceive(expectedUnits: bigint, slippageBps: number): bigint {
  if (!Number.isInteger(slippageBps) || slippageBps < 0 || slippageBps > 5_000) {
    throw new RangeError('Slippage must be an integer between 0 and 5000 basis points.');
  }
  return (expectedUnits * BigInt(10_000 - slippageBps)) / 10_000n;
}

export function parseSwapAsset(codeInput: string, issuerInput: string): SwapAsset {
  const code = codeInput.trim().toUpperCase();
  const issuer = issuerInput.trim();
  if (code === 'XLM' && !issuer) return { code, issuer: null };
  if (!/^[A-Z0-9]{1,12}$/.test(code) || !issuer) {
    throw new RangeError('Enter an asset code and issuer, or XLM without an issuer.');
  }
  if (issuer.length !== 56 || !issuer.startsWith('G')) {
    throw new RangeError('A Stellar asset issuer must be a valid public account address.');
  }
  return { code, issuer };
}

function toSdkAsset(asset: SwapAsset): Asset {
  return asset.issuer ? new Asset(asset.code, asset.issuer) : Asset.native();
}

function fromHorizonAsset(asset: {
  asset_type: string;
  asset_code?: string;
  asset_issuer?: string;
}): SwapAsset {
  if (asset.asset_type === 'native') return { code: 'XLM', issuer: null };
  if (!asset.asset_code || !asset.asset_issuer) {
    throw new Error('The quote returned an invalid path asset.');
  }
  return { code: asset.asset_code, issuer: asset.asset_issuer };
}

function rationalParts(value: { n: number | string; d: number | string }): [bigint, bigint] {
  const numerator = BigInt(value.n);
  const denominator = BigInt(value.d);
  if (numerator <= 0n || denominator <= 0n) {
    throw new RangeError('Price ratio must be positive.');
  }
  return [numerator, denominator];
}

function estimateImpactBps(
  sourceUnits: bigint,
  expectedUnits: bigint,
  bestBid: { price_r: { n: number | string; d: number | string } } | undefined,
): string | null {
  if (!bestBid) return null;
  const [numerator, denominator] = rationalParts(bestBid.price_r);
  const referenceUnits = (sourceUnits * numerator) / denominator;
  if (referenceUnits === 0n) return null;
  return (((referenceUnits - expectedUnits) * 10_000n) / referenceUnits).toString();
}

const config = getStellarDeploymentConfig();
const horizon = new Horizon.Server(
  config.horizonUrl ??
    (config.rpcUrl.includes('testnet')
      ? 'https://horizon-testnet.stellar.org'
      : 'https://horizon.stellar.org'),
);

export async function fetchSwapQuote(
  source: SwapAsset,
  destination: SwapAsset,
  sourceAmount: string,
  slippageBps: number,
  sourceAccount: string | null,
  now = Date.now(),
): Promise<SwapQuote> {
  const sourceUnits = toAssetUnits(sourceAmount);
  if (source.code === destination.code && source.issuer === destination.issuer) {
    throw new RangeError('Choose two different assets.');
  }
  const sourceAsset = toSdkAsset(source);
  const destinationAsset = toSdkAsset(destination);
  const amount = fromAssetUnits(sourceUnits);
  const [paths, networkFeeStroops, orderBookResult] = await Promise.all([
    horizon.strictSendPaths(sourceAsset, amount, [destinationAsset]).call(),
    horizon.fetchBaseFee(),
    horizon
      .orderbook(sourceAsset, destinationAsset)
      .call()
      .then((book) => ({ book }))
      .catch((error: unknown) => ({ error })),
  ]);
  const path = paths.records[0];
  if (!path) throw new Error('No Stellar path is currently available for this pair.');

  const receiveUnits = toAssetUnits(path.destination_amount);
  const minimumReceiveUnits = calculateMinimumReceive(receiveUnits, slippageBps);
  if (minimumReceiveUnits === 0n) {
    throw new RangeError('Minimum received rounds to zero; reduce slippage or increase the amount.');
  }

  return {
    id: `${now}:${sourceAccount ?? 'disconnected'}:${source.code}:${source.issuer ?? 'native'}:${destination.code}:${destination.issuer ?? 'native'}:${amount}:${path.destination_amount}:${slippageBps}`,
    createdAt: now,
    expiresAt: now + QUOTE_TTL_MS,
    sourceAccount,
    networkPassphrase: config.networkPassphrase,
    source,
    destination,
    sourceAmount: amount,
    expectedReceive: fromAssetUnits(receiveUnits),
    minimumReceive: fromAssetUnits(minimumReceiveUnits),
    slippageBps,
    priceImpactBps:
      'book' in orderBookResult
        ? estimateImpactBps(sourceUnits, receiveUnits, orderBookResult.book.bids[0])
        : null,
    priceImpactError:
      'error' in orderBookResult
        ? orderBookResult.error instanceof Error
          ? orderBookResult.error.message
          : 'Order book data could not be loaded.'
        : null,
    networkFeeStroops: String(networkFeeStroops),
    providerFee: '0',
    path: path.path.map(fromHorizonAsset),
  };
}

export function assertQuoteCurrent(quote: SwapQuote, now = Date.now()): void {
  if (now >= quote.expiresAt) {
    throw new Error('This quote has expired. Refresh it before signing.');
  }
}

export function assertQuoteContext(
  quote: SwapQuote,
  sourceAccount: string,
  networkPassphrase: string,
): void {
  if (quote.sourceAccount !== sourceAccount) {
    throw new Error('The wallet account changed after this quote was created. Refresh the quote.');
  }
  if (quote.networkPassphrase !== networkPassphrase) {
    throw new Error('The wallet network changed after this quote was created. Refresh the quote.');
  }
}

export async function buildSwapTransactionXdr(
  quote: SwapQuote,
  sourceAccount: string,
  networkPassphrase: string,
): Promise<string> {
  assertQuoteCurrent(quote);
  assertQuoteContext(quote, sourceAccount, networkPassphrase);
  const account = await horizon.loadAccount(sourceAccount);
  const operation = Operation.pathPaymentStrictSend({
    sendAsset: toSdkAsset(quote.source),
    sendAmount: quote.sourceAmount,
    destination: sourceAccount,
    destAsset: toSdkAsset(quote.destination),
    destMin: quote.minimumReceive,
    path: quote.path.map(toSdkAsset),
  });
  const transaction = new TransactionBuilder(account, {
    fee: quote.networkFeeStroops,
    networkPassphrase,
  })
    .addOperation(operation)
    .setTimeout(30)
    .build();
  return transaction.toXDR();
}

export async function submitSignedSwap(
  signedXdr: string,
  networkPassphrase: string,
): Promise<{ hash: string }> {
  const transaction = TransactionBuilder.fromXDR(signedXdr, networkPassphrase);
  const result = await horizon.submitTransaction(transaction);
  return { hash: result.hash };
}

export function normalizeOrderBookLevels(
  levels: Array<{
    amount: string;
    price: string;
    price_r: { n: number | string; d: number | string };
  }>,
  descending: boolean,
): OrderBookLevel[] {
  const sorted = [...levels].sort((a, b) => {
    const [aN, aD] = rationalParts(a.price_r);
    const [bN, bD] = rationalParts(b.price_r);
    const difference = aN * bD - bN * aD;
    return (difference < 0n ? -1 : difference > 0n ? 1 : 0) * (descending ? -1 : 1);
  });
  let runningTotal = 0n;
  return sorted.slice(0, MAX_ORDER_BOOK_LEVELS).map((level) => {
    const amountUnits = toAssetUnits(level.amount);
    runningTotal += amountUnits;
    return {
      price: level.price,
      amount: fromAssetUnits(amountUnits),
      total: fromAssetUnits(runningTotal),
    };
  });
}

export async function fetchSwapOrderBook(
  source: SwapAsset,
  destination: SwapAsset,
  fetchedAt = Date.now(),
): Promise<SwapOrderBook> {
  const book = await horizon.orderbook(toSdkAsset(source), toSdkAsset(destination)).call();
  return {
    bids: normalizeOrderBookLevels(book.bids, true),
    asks: normalizeOrderBookLevels(book.asks, false),
    fetchedAt,
  };
}

export const ORDER_BOOK_STALE_AFTER_MS = 30_000;
