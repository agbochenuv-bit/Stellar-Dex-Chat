import { describe, expect, it } from 'vitest';
import {
  createOfferReview,
  getStellarNetworkConfig,
  listOpenOffers,
  OfferDraft,
  StellarAsset,
} from './sdex';

const xlm: StellarAsset = {
  type: 'native',
  code: 'XLM',
  issuer: null,
  precision: 7,
  balance: '20.0000000',
};

const usd: StellarAsset = {
  type: 'credit_alphanum4',
  code: 'USDC',
  issuer: 'GISSUER',
  precision: 7,
  balance: '100.0000000',
};

const draft: OfferDraft = {
  baseAsset: xlm,
  quoteAsset: usd,
  side: 'sell',
  amount: '2.5000000',
  price: '0.1250000',
};

describe('SDEX offer review', () => {
  it('creates exact review terms from account-supported assets and Stellar precision', () => {
    expect(createOfferReview(draft, [xlm, usd])).toEqual({
      side: 'sell',
      pair: 'XLM/USDC',
      amount: '2.5 XLM',
      price: '0.125 USDC per XLM',
      sellingAsset: 'XLM',
      buyingAsset: 'USDC (GISSUER)',
      expiration:
        'Until cancelled (Stellar offers do not expire automatically)',
      expirationPolicy: 'until-cancelled',
    });
  });

  describe('SDEX open offers', () => {
    const address = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
    const offer = (id: string, seller = address) => ({
      id,
      seller,
      amount: '2.0000000',
      price: '0.5',
      price_r: { n: 1, d: 2 },
      selling: { asset_type: 'native' },
      buying: {
        asset_type: 'credit_alphanum4',
        asset_code: 'USD',
        asset_issuer: 'GISSUER',
      },
      last_modified_time: '2026-01-01T00:00:00Z',
    });
    const response = (body: unknown, status = 200) =>
      ({
        ok: status >= 200 && status < 300,
        status,
        json: async () => body,
      }) as Response;

    it('paginates within the selected account and deduplicates offer IDs', async () => {
      const fetcher = vi
        .fn()
        .mockResolvedValueOnce(
          response({
            _embedded: { records: [offer('1')] },
            _links: {
              next: {
                href: 'https://horizon.stellar.org/accounts/page-2',
              },
            },
          }),
        )
        .mockResolvedValueOnce(
          response({
            _embedded: {
              records: [offer('1'), offer('2'), offer('foreign', 'GOTHER')],
            },
          }),
        );

      const result = await listOpenOffers(
        address,
        'PUBLIC',
        undefined,
        fetcher,
      );

      expect(result).toMatchObject({
        status: 'available',
        offers: [
          { id: '1', status: 'open', network: 'PUBLIC', amount: '2.0000000' },
          { id: '2', status: 'open', network: 'PUBLIC', amount: '2.0000000' },
        ],
      });
      expect(fetcher).toHaveBeenCalledTimes(2);
      expect(String(fetcher.mock.calls[0][0])).toContain(
        `/accounts/${address}/offers?`,
      );
      expect(String(fetcher.mock.calls[0][0])).toContain(
        'https://horizon.stellar.org',
      );
    });

    it('returns a successful empty result separately from unavailable data', async () => {
      const emptyResult = await listOpenOffers(
        address,
        'TESTNET',
        undefined,
        vi.fn().mockResolvedValue(response({ _embedded: { records: [] } })),
      );
      const unavailableResult = await listOpenOffers(
        address,
        'TESTNET',
        undefined,
        vi.fn().mockResolvedValue(response({}, 503)),
      );

      expect(emptyResult).toEqual({ status: 'available', offers: [] });
      expect(unavailableResult.status).toBe('unavailable');
    });
  });

  it('rejects assets not present in the validated account trustlines', () => {
    expect(() => createOfferReview(draft, [xlm])).toThrow(
      'USDC (GISSUER) is not supported by this account',
    );
  });

  it.each(['0', '-1', 'NaN', '1e2', '1.00000001', ''])(
    'rejects invalid amount %s locally',
    (amount) => {
      expect(() => createOfferReview({ ...draft, amount }, [xlm, usd])).toThrow(
        /Amount must be/,
      );
    },
  );

  it.each(['0', '-0.1', 'Infinity', '1e-3', '0.00000001', ''])(
    'rejects invalid price %s locally',
    (price) => {
      expect(() => createOfferReview({ ...draft, price }, [xlm, usd])).toThrow(
        /Price must be/,
      );
    },
  );

  it('rejects a pair without validated seven-place precision', () => {
    expect(() =>
      createOfferReview({ ...draft, baseAsset: { ...xlm, precision: 6 } }, [
        xlm,
        usd,
      ]),
    ).toThrow('does not have a validated Stellar precision');
  });

  it('rejects identical assets in the pair', () => {
    expect(() =>
      createOfferReview({ ...draft, quoteAsset: xlm }, [xlm, usd]),
    ).toThrow('Choose two different assets');
  });

  it('allows only known Stellar network/passphrase combinations', () => {
    expect(getStellarNetworkConfig('TESTNET').name).toBe('TESTNET');
    expect(() =>
      getStellarNetworkConfig('TESTNET', 'wrong passphrase'),
    ).toThrow('Unsupported Stellar network');
    expect(() => getStellarNetworkConfig('FUTURENET')).toThrow(
      'Unsupported Stellar network',
    );
  });
});
