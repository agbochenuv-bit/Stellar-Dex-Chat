import { describe, expect, it } from 'vitest';
import {
  assertQuoteContext,
  assertQuoteCurrent,
  calculateMinimumReceive,
  fromAssetUnits,
  normalizeOrderBookLevels,
  parseSwapAsset,
  toAssetUnits,
  type SwapQuote,
} from './swapTrading';

const quote: SwapQuote = {
  id: 'quote-1',
  createdAt: 1_000,
  expiresAt: 2_000,
  sourceAccount: 'GACCOUNT',
  networkPassphrase: 'testnet',
  source: { code: 'XLM', issuer: null },
  destination: { code: 'USDC', issuer: 'GISSUER' },
  sourceAmount: '1',
  expectedReceive: '2',
  minimumReceive: '1.99',
  slippageBps: 50,
  priceImpactBps: '10',
  priceImpactError: null,
  networkFeeStroops: '100',
  providerFee: '0',
  path: [],
};

describe('swap review exact arithmetic', () => {
  it('converts asset units without floating-point rounding', () => {
    expect(toAssetUnits('12.0000001')).toBe(120_000_001n);
    expect(fromAssetUnits(120_000_001n)).toBe('12.0000001');
    expect(() => toAssetUnits('0.00000001')).toThrow(RangeError);
    expect(() => toAssetUnits('0')).toThrow(RangeError);
  });

  it('floors minimum output at exact slippage boundaries', () => {
    expect(calculateMinimumReceive(1_001n, 50)).toBe(995n);
    expect(calculateMinimumReceive(200n, 5_000)).toBe(100n);
    expect(calculateMinimumReceive(200n, 0)).toBe(200n);
    expect(() => calculateMinimumReceive(1n, 5_001)).toThrow(RangeError);
    expect(() => calculateMinimumReceive(1n, 0.5)).toThrow(RangeError);
  });

  it('normalizes native and credit assets and validates issuer input', () => {
    expect(parseSwapAsset(' xlm ', '')).toEqual({ code: 'XLM', issuer: null });
    expect(parseSwapAsset('usdc', 'G'.padEnd(56, 'A'))).toEqual({
      code: 'USDC',
      issuer: 'G'.padEnd(56, 'A'),
    });
    expect(() => parseSwapAsset('USDC', '')).toThrow(RangeError);
  });

  it('sorts levels, bounds output, and accumulates exact source totals', () => {
    const levels = Array.from({ length: 12 }, (_, index) => ({
      amount: '1.0000001',
      price: String(index + 1),
      price_r: { n: index + 1, d: 1 },
    }));
    const bids = normalizeOrderBookLevels(levels, true);
    expect(bids).toHaveLength(10);
    expect(bids[0]).toMatchObject({ price: '12', amount: '1.0000001', total: '1.0000001' });
    expect(bids[1].total).toBe('2.0000002');
    const asks = normalizeOrderBookLevels(levels, false);
    expect(asks[0].price).toBe('1');
  });

  it('rejects a quote at its expiry boundary', () => {
    expect(() => assertQuoteCurrent(quote, 1_999)).not.toThrow();
    expect(() => assertQuoteCurrent(quote, 2_000)).toThrow(/expired/i);
  });

  it('rejects changed account or network context', () => {
    expect(() => assertQuoteContext(quote, 'GACCOUNT', 'testnet')).not.toThrow();
    expect(() => assertQuoteContext(quote, 'GOTHER', 'testnet')).toThrow(/account changed/i);
    expect(() => assertQuoteContext(quote, 'GACCOUNT', 'mainnet')).toThrow(/network changed/i);
  });
});
