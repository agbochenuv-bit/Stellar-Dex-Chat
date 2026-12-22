import {
  Account,
  Asset,
  BASE_FEE,
  Horizon,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
} from '@stellar/stellar-sdk';

export const STELLAR_ASSET_PRECISION = 7;
export const OFFER_EXPIRATION_POLICY = 'until-cancelled' as const;

export type OfferSide = 'buy' | 'sell';
export type SupportedStellarNetwork = 'TESTNET' | 'PUBLIC';

export interface StellarNetworkConfig {
  name: SupportedStellarNetwork;
  passphrase: string;
  horizonUrl: string;
}

export interface StellarAsset {
  type: 'native' | 'credit_alphanum4' | 'credit_alphanum12';
  code: string;
  issuer: string | null;
  precision: number;
  balance: string;
}

export interface OfferDraft {
  baseAsset: StellarAsset;
  quoteAsset: StellarAsset;
  side: OfferSide;
  amount: string;
  price: string;
}

export interface OfferReview {
  side: OfferSide;
  pair: string;
  amount: string;
  price: string;
  sellingAsset: string;
  buyingAsset: string;
  expiration: string;
  expirationPolicy: typeof OFFER_EXPIRATION_POLICY;
}

export interface OpenOffer {
  id: string;
  seller: string;
  amount: string;
  price: string;
  price_r?: { n: number; d: number };
  selling: Pick<StellarAsset, 'type' | 'code' | 'issuer'>;
  buying: Pick<StellarAsset, 'type' | 'code' | 'issuer'>;
  last_modified_time?: string;
  status: 'open';
  network: SupportedStellarNetwork;
}

export type OpenOffersResult =
  | { status: 'available'; offers: OpenOffer[] }
  | { status: 'unavailable'; error: string };

export class StaleOfferError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StaleOfferError';
  }
}

const NETWORKS: Record<SupportedStellarNetwork, StellarNetworkConfig> = {
  TESTNET: {
    name: 'TESTNET',
    passphrase: Networks.TESTNET,
    horizonUrl: 'https://horizon-testnet.stellar.org',
  },
  PUBLIC: {
    name: 'PUBLIC',
    passphrase: Networks.PUBLIC,
    horizonUrl: 'https://horizon.stellar.org',
  },
};

export function getStellarNetworkConfig(
  network: string,
  networkPassphrase?: string,
): StellarNetworkConfig {
  const config = NETWORKS[network.toUpperCase() as SupportedStellarNetwork];
  if (
    !config ||
    (networkPassphrase && networkPassphrase !== config.passphrase)
  ) {
    throw new Error(
      'Unsupported Stellar network. Connect Freighter to Testnet or Public network.',
    );
  }
  return config;
}

export function formatAssetName(
  asset: Pick<StellarAsset, 'type' | 'code' | 'issuer'>,
): string {
  return asset.type === 'native' ? 'XLM' : `${asset.code} (${asset.issuer})`;
}

function assetKey(asset: Pick<StellarAsset, 'type' | 'code' | 'issuer'>) {
  return asset.type === 'native'
    ? 'native'
    : `${asset.code}:${asset.issuer ?? ''}`;
}

function parseAsset(balance: Record<string, unknown>): StellarAsset {
  if (balance.asset_type === 'native') {
    return {
      type: 'native',
      code: 'XLM',
      issuer: null,
      precision: STELLAR_ASSET_PRECISION,
      balance: String(balance.balance ?? '0'),
    };
  }

  const code = String(balance.asset_code ?? '');
  const issuer = String(balance.asset_issuer ?? '');
  const type = String(balance.asset_type ?? '');
  if (
    (type !== 'credit_alphanum4' && type !== 'credit_alphanum12') ||
    !/^[A-Za-z0-9]{1,12}$/.test(code) ||
    (type === 'credit_alphanum4' && code.length > 4) ||
    (type === 'credit_alphanum12' && code.length < 5) ||
    !issuer
  ) {
    throw new Error(
      'This account contains an unsupported Stellar asset. Check the asset code and issuer.',
    );
  }

  try {
    Keypair.fromPublicKey(issuer);
    new Asset(code, issuer);
  } catch {
    throw new Error(
      `The ${code} trustline has an invalid issuer address. Refresh the account assets or select another asset.`,
    );
  }

  return {
    type,
    code,
    issuer,
    precision: STELLAR_ASSET_PRECISION,
    balance: String(balance.balance ?? '0'),
  };
}

function assertPublicKey(address: string) {
  try {
    Keypair.fromPublicKey(address);
  } catch {
    throw new Error('Connect a valid Stellar account before continuing.');
  }
}

async function fetchHorizonJson<T>(
  url: string,
  fetcher: typeof fetch = fetch,
): Promise<T> {
  const response = await fetcher(url, {
    headers: { Accept: 'application/json' },
  });
  if (!response.ok) {
    throw new Error(
      `Stellar Horizon request failed (${response.status}). Check the network and try again.`,
    );
  }
  return (await response.json()) as T;
}

interface HorizonAccountResponse {
  balances?: Array<Record<string, unknown>>;
}

export async function fetchAccountAssets(
  address: string,
  network: string,
  networkPassphrase?: string,
  fetcher: typeof fetch = fetch,
): Promise<StellarAsset[]> {
  assertPublicKey(address);
  const config = getStellarNetworkConfig(network, networkPassphrase);
  const account = await fetchHorizonJson<HorizonAccountResponse>(
    `${config.horizonUrl}/accounts/${encodeURIComponent(address)}`,
    fetcher,
  );
  if (!Array.isArray(account.balances)) {
    throw new Error(
      'Horizon returned no account balances. Refresh and try again.',
    );
  }
  return account.balances.map(parseAsset);
}

function decimal(value: string, label: string): string {
  const trimmed = value.trim();
  if (!/^(?:\d+)(?:\.\d{1,7})?$/.test(trimmed)) {
    throw new Error(
      `${label} must be a positive number with no more than 7 decimal places.`,
    );
  }
  const normalized = trimmed
    .replace(/^0+(?=\d)/, '')
    .replace(/(\.\d*?)0+$/, '$1')
    .replace(/\.$/, '');
  const [whole, fraction = ''] = normalized.split('.');
  const scaledValue = BigInt(`${whole}${fraction}`);
  const scale = 10n ** BigInt(fraction.length);
  const maxOfferAmount = 9223372036854775807n;
  const maxPricePart = 2147483647n;
  if (
    !normalized ||
    Number(normalized) <= 0 ||
    !Number.isFinite(Number(normalized)) ||
    (label === 'Amount' &&
      scaledValue * 10n ** BigInt(STELLAR_ASSET_PRECISION - fraction.length) >
        maxOfferAmount) ||
    (label === 'Price' && (scaledValue > maxPricePart || scale > maxPricePart))
  ) {
    throw new Error(
      label === 'Price'
        ? 'Price must be greater than zero and within Stellar’s supported offer range.'
        : `${label} must be greater than zero and within Stellar’s supported amount range.`,
    );
  }
  return normalized;
}

export function createOfferReview(
  draft: OfferDraft,
  supportedAssets: StellarAsset[],
): OfferReview {
  const { baseAsset, quoteAsset, side } = draft;
  if (assetKey(baseAsset) === assetKey(quoteAsset)) {
    throw new Error('Choose two different assets for the offer pair.');
  }
  if (!['buy', 'sell'].includes(side)) {
    throw new Error('Choose whether you want to buy or sell the base asset.');
  }
  for (const asset of [baseAsset, quoteAsset]) {
    if (
      !supportedAssets.some(
        (supported) => assetKey(supported) === assetKey(asset),
      )
    ) {
      throw new Error(
        `${formatAssetName(asset)} is not supported by this account. Add its trustline or choose an asset shown in your account.`,
      );
    }
    if (asset.precision !== STELLAR_ASSET_PRECISION) {
      throw new Error(
        `${formatAssetName(asset)} does not have a validated Stellar precision. Refresh account assets and try again.`,
      );
    }
  }

  const amount = decimal(draft.amount, 'Amount');
  const price = decimal(draft.price, 'Price');
  const sellingAsset = side === 'sell' ? baseAsset : quoteAsset;
  const buyingAsset = side === 'sell' ? quoteAsset : baseAsset;

  return {
    side,
    pair: `${baseAsset.code}/${quoteAsset.code}`,
    amount: `${amount} ${baseAsset.code}`,
    price: `${price} ${quoteAsset.code} per ${baseAsset.code}`,
    sellingAsset: formatAssetName(sellingAsset),
    buyingAsset: formatAssetName(buyingAsset),
    expiration: 'Until cancelled (Stellar offers do not expire automatically)',
    expirationPolicy: OFFER_EXPIRATION_POLICY,
  };
}

export interface CreateOfferRequest {
  address: string;
  network: string;
  networkPassphrase?: string;
  draft: OfferDraft;
}

export async function buildCreateOfferXdr(
  request: CreateOfferRequest,
  fetcher: typeof fetch = fetch,
): Promise<{ xdr: string; review: OfferReview }> {
  assertPublicKey(request.address);
  const config = getStellarNetworkConfig(
    request.network,
    request.networkPassphrase,
  );
  const assets = await fetchAccountAssets(
    request.address,
    config.name,
    config.passphrase,
    fetcher,
  );
  const review = createOfferReview(request.draft, assets);
  const horizon = new Horizon.Server(config.horizonUrl);
  const account = await horizon.loadAccount(request.address);
  const base = request.draft.baseAsset;
  const quote = request.draft.quoteAsset;
  const selling = request.draft.side === 'sell' ? base : quote;
  const buying = request.draft.side === 'sell' ? quote : base;
  const operation =
    request.draft.side === 'sell'
      ? Operation.manageSellOffer({
          selling: toSdkAsset(selling),
          buying: toSdkAsset(buying),
          amount: decimal(request.draft.amount, 'Amount'),
          price: decimal(request.draft.price, 'Price'),
          offerId: '0',
        })
      : Operation.manageBuyOffer({
          selling: toSdkAsset(selling),
          buying: toSdkAsset(buying),
          buyAmount: decimal(request.draft.amount, 'Amount'),
          price: decimal(request.draft.price, 'Price'),
          offerId: '0',
        });
  const transaction = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: config.passphrase,
  })
    .addOperation(operation)
    .setTimeout(180)
    .build();

  return { xdr: transaction.toXDR(), review };
}

function toSdkAsset(asset: StellarAsset): Asset {
  return asset.type === 'native'
    ? Asset.native()
    : new Asset(asset.code, asset.issuer as string);
}

export async function submitSignedXdr(
  signedXdr: string,
  network: string,
  networkPassphrase?: string,
): Promise<string> {
  const config = getStellarNetworkConfig(network, networkPassphrase);
  const transaction = TransactionBuilder.fromXDR(signedXdr, config.passphrase);
  const result = await new Horizon.Server(config.horizonUrl).submitTransaction(
    transaction,
  );
  return result.hash;
}

interface HorizonOfferResponse {
  id: string | number;
  seller: string;
  amount: string;
  price: string;
  price_r?: { n: number; d: number };
  selling: Record<string, unknown>;
  buying: Record<string, unknown>;
  last_modified_time?: string;
}

interface HorizonOffersPage {
  _embedded?: { records?: HorizonOfferResponse[] };
  _links?: { next?: { href?: string } };
}

function parseOfferAsset(asset: Record<string, unknown>) {
  if (asset.asset_type === 'native') {
    return { type: 'native' as const, code: 'XLM', issuer: null };
  }
  return {
    type: String(asset.asset_type) as 'credit_alphanum4' | 'credit_alphanum12',
    code: String(asset.asset_code ?? ''),
    issuer: String(asset.asset_issuer ?? ''),
  };
}

export async function listOpenOffers(
  address: string,
  network: string,
  networkPassphrase?: string,
  fetcher: typeof fetch = fetch,
): Promise<OpenOffersResult> {
  try {
    assertPublicKey(address);
    const config = getStellarNetworkConfig(network, networkPassphrase);
    const firstUrl = `${config.horizonUrl}/accounts/${encodeURIComponent(address)}/offers?limit=200&order=asc`;
    let url: string | undefined = firstUrl;
    const visited = new Set<string>();
    const ids = new Set<string>();
    const offers: OpenOffer[] = [];

    while (url && !visited.has(url)) {
      if (new URL(url).origin !== new URL(config.horizonUrl).origin) {
        throw new Error('Horizon returned an invalid pagination link.');
      }
      visited.add(url);
      const page: HorizonOffersPage = await fetchHorizonJson<HorizonOffersPage>(
        url,
        fetcher,
      );
      for (const record of page._embedded?.records ?? []) {
        const id = String(record.id);
        if (ids.has(id) || record.seller !== address) continue;
        ids.add(id);
        offers.push({
          id,
          seller: record.seller,
          amount: record.amount,
          price: record.price,
          price_r: record.price_r,
          selling: parseOfferAsset(record.selling),
          buying: parseOfferAsset(record.buying),
          last_modified_time: record.last_modified_time,
          status: 'open',
          network: config.name,
        });
      }
      const next: string | undefined = page._links?.next?.href;
      url = next && next !== url ? next : undefined;
    }

    return { status: 'available', offers };
  } catch (error) {
    return {
      status: 'unavailable',
      error:
        error instanceof Error
          ? error.message
          : 'Open offers are unavailable. Check your connection and try again.',
    };
  }
}

function offerAssetsMatch(
  current: HorizonOfferResponse,
  expected: OpenOffer,
): boolean {
  const currentSelling = parseOfferAsset(current.selling);
  const currentBuying = parseOfferAsset(current.buying);
  return (
    current.id.toString() === expected.id &&
    current.seller === expected.seller &&
    assetKey(currentSelling) === assetKey(expected.selling) &&
    assetKey(currentBuying) === assetKey(expected.buying) &&
    current.amount === expected.amount &&
    current.price === expected.price
  );
}

export async function cancelOpenOffer(
  expected: OpenOffer,
  connectedAddress: string,
  networkPassphrase: string,
  signTx: (xdr: string) => Promise<string>,
  dependencies: CancelOfferDependencies = DEFAULT_CANCEL_OFFER_DEPENDENCIES,
  fetcher: typeof fetch = fetch,
): Promise<{ status: 'cancelled' | 'already-cancelled'; hash?: string }> {
  assertPublicKey(connectedAddress);
  if (expected.seller !== connectedAddress) {
    throw new Error(
      'Only the connected account that owns this offer can cancel it.',
    );
  }
  assertPublicKey(expected.seller);
  const config = getStellarNetworkConfig(expected.network, networkPassphrase);
  const account = await dependencies.loadAccount(expected.seller, config);
  let latest: HorizonOfferResponse;
  try {
    latest = await fetchHorizonJson<HorizonOfferResponse>(
      `${config.horizonUrl}/offers/${encodeURIComponent(expected.id)}`,
      fetcher,
    );
  } catch (error) {
    if (error instanceof Error && error.message.includes('(404)')) {
      return { status: 'already-cancelled' };
    }
    throw error;
  }

  if (!offerAssetsMatch(latest, expected)) {
    throw new StaleOfferError(
      'This offer changed since it was loaded. Refresh the offer list and confirm the updated offer before cancelling.',
    );
  }

  const operation = Operation.manageSellOffer({
    selling: toSdkAsset(parseAsset(latest.selling)),
    buying: toSdkAsset(parseAsset(latest.buying)),
    amount: '0',
    price: latest.price,
    offerId: expected.id,
  });
  const transaction = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: config.passphrase,
  })
    .addOperation(operation)
    .setTimeout(180)
    .build();
  const signedXdr = await signTx(transaction.toXDR());
  const hash = await dependencies.submit(signedXdr, config);
  return { status: 'cancelled', hash };
}

export interface CancelOfferDependencies {
  loadAccount: (
    address: string,
    config: StellarNetworkConfig,
  ) => Promise<Account>;
  submit: (signedXdr: string, config: StellarNetworkConfig) => Promise<string>;
}

const DEFAULT_CANCEL_OFFER_DEPENDENCIES: CancelOfferDependencies = {
  loadAccount: (address, config) =>
    new Horizon.Server(config.horizonUrl).loadAccount(address),
  submit: (signedXdr, config) =>
    submitSignedXdr(signedXdr, config.name, config.passphrase),
};
