import { Networks } from '@stellar/stellar-sdk';
import { describe, expect, it, vi } from 'vitest';
import { loadPortfolio } from './portfolio';

const address = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
const issuer = address;

const response = (body: unknown, status = 200) =>
  ({
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? 'OK' : 'Unavailable',
    json: async () => body,
  }) as Response;

const account = {
  balances: [
    { asset_type: 'native', balance: '10.2500000' },
    {
      asset_type: 'credit_alphanum4',
      asset_code: 'USDC',
      asset_issuer: issuer,
      balance: '22.5000000',
    },
  ],
};

describe('portfolio summaries', () => {
  it('keeps exact balances while valuing only a live supported asset price', async () => {
    const updatedAt = Math.floor(Date.now() / 1000);
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(response(account))
      .mockResolvedValueOnce(
        response({
          stellar: { usd: 0.2, last_updated_at: updatedAt },
        }),
      );

    const result = await loadPortfolio(
      address,
      'TESTNET',
      Networks.TESTNET,
      fetcher,
    );

    expect(result.status).toBe('available');
    if (result.status !== 'available') return;
    expect(result.network).toBe('TESTNET');
    expect(result.balances).toHaveLength(2);
    expect(result.balances[0]).toMatchObject({
      rawBalance: '10.2500000',
      displayPrecision: 7,
      valuationCurrency: 'USD',
      valuation: 2.05,
      freshness: 'fresh',
    });
    expect(result.balances[0].valuationTimestamp).toBeTruthy();
    expect(result.balances[1]).toMatchObject({
      rawBalance: '22.5000000',
      displayPrecision: 7,
      valuationCurrency: 'USD',
      valuation: null,
      valuationTimestamp: null,
      freshness: 'unavailable',
    });
  });

  it('retains available account balances when the live price request fails', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(response(account))
      .mockResolvedValueOnce(response({}, 503));

    const result = await loadPortfolio(
      address,
      'TESTNET',
      Networks.TESTNET,
      fetcher,
    );

    expect(result.status).toBe('available');
    if (result.status !== 'available') return;
    expect(result.balances.map((balance) => balance.rawBalance)).toEqual([
      '10.2500000',
      '22.5000000',
    ]);
    expect(result.balances[0].valuation).toBeNull();
    expect(result.balances[0].freshness).toBe('unavailable');
  });

  it('keeps an old quote visible but marks its valuation stale', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(response(account))
      .mockResolvedValueOnce(
        response({
          stellar: { usd: 0.2, last_updated_at: 1 },
        }),
      );

    const result = await loadPortfolio(
      address,
      'TESTNET',
      Networks.TESTNET,
      fetcher,
    );

    expect(result.status).toBe('available');
    if (result.status !== 'available') return;
    expect(result.balances[0]).toMatchObject({
      valuation: 2.05,
      valuationTimestamp: '1970-01-01T00:00:01.000Z',
      freshness: 'stale',
    });
  });

  it('distinguishes unavailable account data from a successful empty balance list', async () => {
    const unavailable = await loadPortfolio(
      address,
      'TESTNET',
      Networks.TESTNET,
      vi.fn().mockResolvedValue(response({}, 503)),
    );
    const empty = await loadPortfolio(
      address,
      'TESTNET',
      Networks.TESTNET,
      vi.fn().mockResolvedValue(response({ balances: [] })),
    );

    expect(unavailable.status).toBe('unavailable');
    expect(empty).toMatchObject({ status: 'available', balances: [] });
  });
});
