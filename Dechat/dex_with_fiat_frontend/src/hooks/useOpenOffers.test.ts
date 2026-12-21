import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { OpenOffer } from '@/lib/sdex';

const listOpenOffers = vi.hoisted(() => vi.fn());
vi.mock('@/lib/sdex', () => ({ listOpenOffers }));

import { useOpenOffers } from './useOpenOffers';

const testOffer = (id: string, network: 'TESTNET' | 'PUBLIC'): OpenOffer => ({
  id,
  seller: `G${id}`,
  amount: '2.0000000',
  price: '0.5',
  selling: { type: 'native', code: 'XLM', issuer: null },
  buying: { type: 'credit_alphanum4', code: 'USD', issuer: 'GISSUER' },
  status: 'open',
  network,
});

describe('useOpenOffers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('clears the previous scope and loads offers for a new account and network', async () => {
    listOpenOffers
      .mockResolvedValueOnce({
        status: 'available',
        offers: [testOffer('old', 'TESTNET')],
      })
      .mockResolvedValueOnce({
        status: 'available',
        offers: [testOffer('new', 'PUBLIC')],
      });

    const { result, rerender } = renderHook(
      ({ address, network }) =>
        useOpenOffers(
          address,
          network,
          network === 'PUBLIC' ? 'public' : 'test',
        ),
      { initialProps: { address: 'GACCOUNT1', network: 'TESTNET' } },
    );

    await waitFor(() => expect(result.current.status).toBe('available'));
    expect(result.current.offers.map((offer) => offer.id)).toEqual(['old']);

    rerender({ address: 'GACCOUNT2', network: 'PUBLIC' });
    expect(result.current.status).toBe('loading');
    expect(result.current.offers).toEqual([]);
    await waitFor(() => expect(result.current.status).toBe('available'));
    expect(result.current.offers.map((offer) => offer.id)).toEqual(['new']);
    expect(listOpenOffers).toHaveBeenLastCalledWith(
      'GACCOUNT2',
      'PUBLIC',
      'public',
    );
  });

  it('does not apply an earlier account response after a scope switch', async () => {
    let resolveOld!: (value: {
      status: 'available';
      offers: OpenOffer[];
    }) => void;
    listOpenOffers
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveOld = resolve;
          }),
      )
      .mockResolvedValueOnce({
        status: 'available',
        offers: [testOffer('current', 'TESTNET')],
      });

    const { result, rerender } = renderHook(
      ({ address }) => useOpenOffers(address, 'TESTNET', 'test'),
      { initialProps: { address: 'GOLDACCOUNT' } },
    );
    rerender({ address: 'GNEWACCOUNT' });
    await waitFor(() => expect(result.current.status).toBe('available'));
    await act(async () => {
      resolveOld({
        status: 'available',
        offers: [testOffer('stale', 'TESTNET')],
      });
    });

    expect(result.current.offers.map((offer) => offer.id)).toEqual(['current']);
  });

  it('keeps unavailable data distinct from an empty successful result', async () => {
    listOpenOffers.mockResolvedValueOnce({
      status: 'unavailable',
      error: 'Horizon is unreachable',
    });
    const { result } = renderHook(
      ({ address }) => useOpenOffers(address, 'TESTNET', 'test'),
      { initialProps: { address: 'GACCOUNT' } },
    );

    await waitFor(() => expect(result.current.status).toBe('unavailable'));
    expect(result.current.offers).toEqual([]);
    expect(result.current.error).toBe('Horizon is unreachable');

    listOpenOffers.mockResolvedValueOnce({ status: 'available', offers: [] });
    act(() => result.current.refresh());
    await waitFor(() => expect(result.current.status).toBe('available'));
    expect(result.current.error).toBeNull();
    expect(result.current.offers).toEqual([]);
  });
});
