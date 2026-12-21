import { describe, expect, it } from 'vitest';
import {
  createOfferReview,
  getStellarNetworkConfig,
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
