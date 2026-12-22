import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PortfolioBalance } from '@/lib/portfolio';

const loadPortfolio = vi.hoisted(() => vi.fn());
vi.mock('@/lib/portfolio', () => ({ loadPortfolio }));

import { usePortfolio } from './usePortfolio';

const balance: PortfolioBalance = {
  asset: {
    type: 'native',
    code: 'XLM',
    issuer: null,
    precision: 7,
    balance: '1.0000000',
  },
  rawBalance: '1.0000000',
  displayPrecision: 7,
  valuationCurrency: 'USD',
  valuation: 0.1,
  valuationTimestamp: '2026-01-01T00:00:00.000Z',
  freshness: 'fresh',
};

describe('usePortfolio', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('reloads and scopes balances to the newly selected account and network', async () => {
    loadPortfolio
      .mockResolvedValueOnce({
        status: 'available',
        account: 'GACCOUNT1',
        network: 'TESTNET',
        balances: [balance],
      })
      .mockResolvedValueOnce({
        status: 'available',
        account: 'GACCOUNT2',
        network: 'PUBLIC',
        balances: [{ ...balance, rawBalance: '3.0000000' }],
      });

    const { result, rerender } = renderHook(
      ({ address, network }) =>
        usePortfolio(address, network, `passphrase:${network}`),
      { initialProps: { address: 'GACCOUNT1', network: 'TESTNET' } },
    );
    await waitFor(() => expect(result.current.status).toBe('available'));
    expect(result.current.balances[0].rawBalance).toBe('1.0000000');

    rerender({ address: 'GACCOUNT2', network: 'PUBLIC' });
    expect(result.current.status).toBe('loading');
    expect(result.current.balances).toEqual([]);
    await waitFor(() => expect(result.current.status).toBe('available'));
    expect(result.current.balances[0].rawBalance).toBe('3.0000000');
    expect(loadPortfolio).toHaveBeenLastCalledWith(
      'GACCOUNT2',
      'PUBLIC',
      'passphrase:PUBLIC',
    );
  });

  it('ignores a prior account response that resolves after a switch', async () => {
    let resolveOld!: (value: {
      status: 'available';
      account: string;
      network: 'TESTNET';
      balances: PortfolioBalance[];
    }) => void;
    loadPortfolio
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveOld = resolve;
          }),
      )
      .mockResolvedValueOnce({
        status: 'available',
        account: 'GNEW',
        network: 'TESTNET',
        balances: [{ ...balance, rawBalance: '2.0000000' }],
      });

    const { result, rerender } = renderHook(
      ({ address }) => usePortfolio(address, 'TESTNET', 'test'),
      { initialProps: { address: 'GOLD' } },
    );
    rerender({ address: 'GNEW' });
    await waitFor(() => expect(result.current.status).toBe('available'));
    await act(async () => {
      resolveOld({
        status: 'available',
        account: 'GOLD',
        network: 'TESTNET',
        balances: [balance],
      });
    });

    expect(result.current.balances[0].rawBalance).toBe('2.0000000');
  });
});
