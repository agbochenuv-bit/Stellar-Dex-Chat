import { fetchFreshCryptoPrices } from '@/lib/cryptoPriceService';
import {
  fetchAccountAssets,
  getStellarNetworkConfig,
  StellarAsset,
  StellarNetworkConfig,
  SupportedStellarNetwork,
} from '@/lib/sdex';

const PRICE_FRESHNESS_MS = 5 * 60 * 1000;

export interface PortfolioBalance {
  asset: StellarAsset;
  rawBalance: string;
  displayPrecision: number;
  valuationCurrency: 'USD';
  valuation: number | null;
  valuationTimestamp: string | null;
  freshness: 'fresh' | 'stale' | 'unavailable';
}

export type PortfolioResult =
  | {
      status: 'available';
      account: string;
      network: SupportedStellarNetwork;
      balances: PortfolioBalance[];
    }
  | { status: 'unavailable'; error: string };

export async function loadPortfolio(
  address: string,
  network: string,
  networkPassphrase?: string,
  fetcher: typeof fetch = fetch,
): Promise<PortfolioResult> {
  let config: StellarNetworkConfig;
  let assets: StellarAsset[];
  try {
    config = getStellarNetworkConfig(network, networkPassphrase);
    assets = await fetchAccountAssets(
      address,
      config.name,
      config.passphrase,
      fetcher,
    );
  } catch (error) {
    return {
      status: 'unavailable',
      error:
        error instanceof Error
          ? error.message
          : 'Account balances are unavailable. Check the network and retry.',
    };
  }

  let xlmPrice:
    | { price: number; timestamp: string; currency: string }
    | undefined;
  if (assets.some((asset) => asset.type === 'native')) {
    try {
      const prices = await fetchFreshCryptoPrices(['XLM'], 'usd', fetcher);
      xlmPrice = prices.XLM;
    } catch {
      xlmPrice = undefined;
    }
  }

  const timestamp = xlmPrice?.timestamp ?? null;
  const age = timestamp ? Date.now() - Date.parse(timestamp) : Infinity;
  const freshness = !xlmPrice
    ? 'unavailable'
    : age > PRICE_FRESHNESS_MS
      ? 'stale'
      : 'fresh';

  return {
    status: 'available',
    account: address,
    network: config.name,
    balances: assets.map((asset) => {
      const price = asset.type === 'native' ? xlmPrice : undefined;
      const balance = Number(asset.balance);
      const valuation =
        price && Number.isFinite(balance)
          ? Math.round(balance * price.price * 100) / 100
          : null;
      return {
        asset,
        rawBalance: asset.balance,
        displayPrecision: asset.precision,
        valuationCurrency: 'USD',
        valuation,
        valuationTimestamp: price ? timestamp : null,
        freshness: price ? freshness : 'unavailable',
      };
    }),
  };
}
