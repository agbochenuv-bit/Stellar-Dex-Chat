'use client';

import { getAddress, getNetwork } from '@stellar/freighter-api';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useStellarWallet } from '@/contexts/StellarWalletContext';
import {
  assertQuoteCurrent,
  buildSwapTransactionXdr,
  fetchSwapOrderBook,
  fetchSwapQuote,
  fromAssetUnits,
  ORDER_BOOK_STALE_AFTER_MS,
  parseSwapAsset,
  submitSignedSwap,
  toAssetUnits,
  type OrderBookLevel,
  type SwapAsset,
  type SwapOrderBook,
  type SwapQuote,
} from '@/lib/swap/swapTrading';

type QuoteState =
  | { status: 'idle' | 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; quote: SwapQuote };

type OrderBookState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; book: SwapOrderBook };

function assetLabel(asset: SwapAsset): string {
  return asset.issuer ? `${asset.code} · ${asset.issuer}` : asset.code;
}

function formatImpact(bps: string): string {
  const value = BigInt(bps);
  const magnitude = value < 0n ? -value : value;
  const percent = `${magnitude / 100n}.${(magnitude % 100n).toString().padStart(2, '0')}%`;
  return value < 0n ? `-${percent}` : percent;
}

function OrderBookSide({
  title,
  levels,
}: {
  title: string;
  levels: OrderBookLevel[];
}) {
  return (
    <div>
      <h4 className="mb-2 font-medium">{title}</h4>
      {levels.length === 0 ? (
        <p className="text-sm text-gray-500">No liquidity at these levels.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="text-gray-500">
                <th className="py-1 pr-3">Price (destination/source)</th>
                <th className="py-1 pr-3">Amount (source)</th>
                <th className="py-1">Cumulative total</th>
              </tr>
            </thead>
            <tbody>
              {levels.map((level, index) => (
                <tr key={`${level.price}-${index}`}>
                  <td className="py-1 pr-3">{level.price}</td>
                  <td className="py-1 pr-3">{level.amount}</td>
                  <td className="py-1">{level.total}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export default function SwapTradePanel() {
  const { connection, connect, signTx } = useStellarWallet();
  const [sourceCode, setSourceCode] = useState('XLM');
  const [sourceIssuer, setSourceIssuer] = useState('');
  const [destinationCode, setDestinationCode] = useState('');
  const [destinationIssuer, setDestinationIssuer] = useState('');
  const [amount, setAmount] = useState('');
  const [slippageBps, setSlippageBps] = useState(50);
  const [quoteState, setQuoteState] = useState<QuoteState>({ status: 'idle' });
  const [acceptedQuoteId, setAcceptedQuoteId] = useState<string | null>(null);
  const [orderBookState, setOrderBookState] = useState<OrderBookState>({
    status: 'loading',
  });
  const [now, setNow] = useState(Date.now());
  const [busy, setBusy] = useState(false);
  const [transactionHash, setTransactionHash] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const quoteRequest = useRef(0);
  const bookRequest = useRef(0);
  const submitLock = useRef(false);

  const refreshQuote = useCallback(async () => {
    const requestId = ++quoteRequest.current;
    setQuoteState({ status: 'loading' });
    setAcceptedQuoteId(null);
    setTransactionHash(null);
    setActionError(null);
    try {
      const source = parseSwapAsset(sourceCode, sourceIssuer);
      const destination = parseSwapAsset(destinationCode, destinationIssuer);
      const quote = await fetchSwapQuote(
        source,
        destination,
        amount,
        slippageBps,
        connection.isConnected ? connection.address : null,
      );
      if (requestId === quoteRequest.current) {
        setQuoteState({ status: 'ready', quote });
      }
    } catch (error) {
      if (requestId === quoteRequest.current) {
        setQuoteState({
          status: 'error',
          message: error instanceof Error ? error.message : 'Quote could not be loaded.',
        });
      }
    }
  }, [
    amount,
    connection.address,
    connection.isConnected,
    destinationCode,
    destinationIssuer,
    slippageBps,
    sourceCode,
    sourceIssuer,
  ]);

  useEffect(() => {
    const timer = setTimeout(() => void refreshQuote(), 300);
    return () => {
      clearTimeout(timer);
      quoteRequest.current += 1;
    };
  }, [refreshQuote]);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (
      quoteState.status === 'ready' &&
      now >= quoteState.quote.expiresAt
    ) {
      void refreshQuote();
    }
  }, [now, quoteState, refreshQuote]);

  const refreshOrderBook = useCallback(async () => {
    const requestId = ++bookRequest.current;
    try {
      const source = parseSwapAsset(sourceCode, sourceIssuer);
      const destination = parseSwapAsset(destinationCode, destinationIssuer);
      const book = await fetchSwapOrderBook(source, destination);
      if (requestId === bookRequest.current) {
        setOrderBookState({ status: 'ready', book });
      }
    } catch (error) {
      if (requestId === bookRequest.current) {
        setOrderBookState({
          status: 'error',
          message: error instanceof Error ? error.message : 'Order book could not be loaded.',
        });
      }
    }
  }, [destinationCode, destinationIssuer, sourceCode, sourceIssuer]);

  useEffect(() => {
    setOrderBookState({ status: 'loading' });
    const timer = setTimeout(() => void refreshOrderBook(), 300);
    const interval = setInterval(() => void refreshOrderBook(), 20_000);
    return () => {
      clearTimeout(timer);
      clearInterval(interval);
      bookRequest.current += 1;
    };
  }, [refreshOrderBook]);

  const quote = quoteState.status === 'ready' ? quoteState.quote : null;
  const inputsMatchQuote = (() => {
    if (!quote) return false;
    try {
      const source = parseSwapAsset(sourceCode, sourceIssuer);
      const destination = parseSwapAsset(destinationCode, destinationIssuer);
      return (
        source.code === quote.source.code &&
        source.issuer === quote.source.issuer &&
        destination.code === quote.destination.code &&
        destination.issuer === quote.destination.issuer &&
        fromAssetUnits(toAssetUnits(amount)) === quote.sourceAmount &&
        slippageBps === quote.slippageBps
      );
    } catch {
      return false;
    }
  })();
  const quoteExpired = quote !== null && now >= quote.expiresAt;
  const maySubmit =
    Boolean(quote) &&
    inputsMatchQuote &&
    !quoteExpired &&
    acceptedQuoteId === quote?.id &&
    connection.isConnected &&
    quote?.sourceAccount === connection.address &&
    connection.networkPassphrase === quote?.networkPassphrase &&
    !busy;

  const submitSwap = async () => {
    if (!quote || !maySubmit || submitLock.current) return;
    submitLock.current = true;
    setBusy(true);
    setActionError(null);
    try {
      assertQuoteCurrent(quote);
      const reviewedAddress = connection.address;
      const xdr = await buildSwapTransactionXdr(
        quote,
        reviewedAddress,
        quote.networkPassphrase,
      );
      const signedXdr = await signTx(xdr, {
        address: reviewedAddress,
        networkPassphrase: quote.networkPassphrase,
      });
      assertQuoteCurrent(quote);

      const [addressResult, networkResult] = await Promise.all([
        getAddress(),
        getNetwork(),
      ]);
      if (
        addressResult.error ||
        addressResult.address !== reviewedAddress ||
        networkResult.error ||
        networkResult.networkPassphrase !== quote.networkPassphrase
      ) {
        throw new Error('Wallet account or network changed; the signed swap was not submitted.');
      }

      const result = await submitSignedSwap(signedXdr, quote.networkPassphrase);
      setTransactionHash(result.hash);
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Swap submission failed.');
    } finally {
      submitLock.current = false;
      setBusy(false);
    }
  };

  const bookIsStale =
    orderBookState.status === 'ready' &&
    now - orderBookState.book.fetchedAt >= ORDER_BOOK_STALE_AFTER_MS;

  return (
    <main className="mx-auto max-w-5xl space-y-8 px-4 py-10 text-[var(--color-text-primary)]">
      <header>
        <h1 className="text-3xl font-bold">Stellar swap</h1>
        <p className="mt-2 text-sm text-[var(--color-text-secondary)]">
          Review the route, minimum received, price impact, and fees before Freighter signs.
        </p>
      </header>

      <section aria-labelledby="swap-form-title" className="space-y-4 rounded-xl border p-5">
        <h2 id="swap-form-title" className="text-xl font-semibold">Trade details</h2>
        <div className="grid gap-4 md:grid-cols-2">
          <label className="space-y-1 text-sm">
            <span>Asset to send</span>
            <input
              aria-label="Asset to send"
              className="w-full rounded border bg-transparent p-2"
              value={sourceCode}
              onChange={(event) => setSourceCode(event.target.value)}
              placeholder="XLM"
            />
            <input
              aria-label="Sending asset issuer"
              className="w-full rounded border bg-transparent p-2"
              value={sourceIssuer}
              onChange={(event) => setSourceIssuer(event.target.value)}
              placeholder="Issuer public key (leave empty for XLM)"
            />
          </label>
          <label className="space-y-1 text-sm">
            <span>Asset to receive</span>
            <input
              aria-label="Asset to receive"
              className="w-full rounded border bg-transparent p-2"
              value={destinationCode}
              onChange={(event) => setDestinationCode(event.target.value)}
              placeholder="Asset code"
            />
            <input
              aria-label="Receiving asset issuer"
              className="w-full rounded border bg-transparent p-2"
              value={destinationIssuer}
              onChange={(event) => setDestinationIssuer(event.target.value)}
              placeholder="Issuer public key (leave empty for XLM)"
            />
          </label>
          <label className="space-y-1 text-sm">
            <span>Amount to send</span>
            <input
              aria-label="Amount to send"
              className="w-full rounded border bg-transparent p-2"
              inputMode="decimal"
              value={amount}
              onChange={(event) => setAmount(event.target.value)}
              placeholder="0.0"
            />
          </label>
          <label className="space-y-1 text-sm">
            <span>Slippage tolerance (basis points, max 5000)</span>
            <input
              aria-label="Slippage tolerance in basis points"
              className="w-full rounded border bg-transparent p-2"
              type="number"
              min="0"
              max="5000"
              step="1"
              value={slippageBps}
              onChange={(event) => setSlippageBps(Number(event.target.value))}
            />
          </label>
        </div>

        {quoteState.status === 'loading' && (
          <p role="status">Loading a fresh Stellar quote…</p>
        )}
        {quoteState.status === 'error' && (
          <p role="alert" className="text-red-600">{quoteState.message}</p>
        )}
        {quote && (
          <div className="space-y-3 rounded-lg bg-[var(--color-surface-muted)] p-4">
            <h3 className="font-semibold">Review before signing</h3>
            <dl className="grid gap-2 text-sm sm:grid-cols-2">
              <div><dt className="text-gray-500">You send</dt><dd>{quote.sourceAmount} {assetLabel(quote.source)}</dd></div>
              <div><dt className="text-gray-500">Expected output</dt><dd>{quote.expectedReceive} {assetLabel(quote.destination)}</dd></div>
              <div><dt className="text-gray-500">Minimum after slippage</dt><dd>{quote.minimumReceive} {assetLabel(quote.destination)}</dd></div>
              <div>
                <dt className="text-gray-500">Price impact</dt>
                <dd>
                  {quote.priceImpactBps === null
                    ? `Unavailable${quote.priceImpactError ? `: ${quote.priceImpactError}` : ''}`
                    : formatImpact(quote.priceImpactBps)}
                </dd>
              </div>
              <div><dt className="text-gray-500">Network fee</dt><dd>{fromAssetUnits(BigInt(quote.networkFeeStroops))} XLM (estimated)</dd></div>
              <div><dt className="text-gray-500">Provider fee</dt><dd>{quote.providerFee} (no app fee)</dd></div>
              <div><dt className="text-gray-500">Route</dt><dd>{[quote.source, ...quote.path, quote.destination].map(assetLabel).join(' → ')}</dd></div>
              <div><dt className="text-gray-500">Quote expires</dt><dd>{new Date(quote.expiresAt).toLocaleTimeString()}</dd></div>
            </dl>
            {quoteExpired && <p role="alert" className="text-red-600">Quote expired. Refreshing before signing.</p>}
            {!inputsMatchQuote && <p role="alert" className="text-red-600">Trade inputs changed. Wait for a new quote.</p>}
            {connection.isConnected ? (
              <p className="break-all text-xs text-gray-500">Signing account: {connection.address}</p>
            ) : (
              <button type="button" className="rounded border px-3 py-2" onClick={() => void connect()}>
                Connect Freighter to continue
              </button>
            )}
            {connection.isConnected && connection.networkPassphrase !== quote.networkPassphrase && (
              <p role="alert" className="text-red-600">Switch Freighter to the network used for this quote.</p>
            )}
            {acceptedQuoteId !== quote.id && (
              <button
                type="button"
                className="rounded bg-blue-600 px-4 py-2 text-white disabled:opacity-50"
                onClick={() => setAcceptedQuoteId(quote.id)}
                disabled={!inputsMatchQuote || quoteExpired || !connection.isConnected || connection.networkPassphrase !== quote.networkPassphrase}
              >
                Confirm reviewed quote
              </button>
            )}
            {acceptedQuoteId === quote.id && (
              <p role="status">Quote confirmed. Signing is enabled only while it remains fresh.</p>
            )}
          </div>
        )}
        <button
          type="button"
          className="rounded border px-4 py-2"
          onClick={() => void refreshQuote()}
          disabled={quoteState.status === 'loading'}
        >
          Refresh quote
        </button>
        {actionError && <p role="alert" className="text-red-600">{actionError}</p>}
        <button
          type="button"
          className="rounded bg-green-700 px-4 py-2 text-white disabled:opacity-50"
          onClick={() => void submitSwap()}
          disabled={!maySubmit}
        >
          {busy ? 'Waiting for wallet…' : 'Sign and submit swap'}
        </button>
        {transactionHash && (
          <p role="status" className="break-all text-sm">
            Swap submitted: <span className="font-mono">{transactionHash}</span>
          </p>
        )}
      </section>

      <section aria-labelledby="order-book-title" className="space-y-4 rounded-xl border p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="order-book-title" className="text-xl font-semibold">Order book depth</h2>
          <button type="button" className="rounded border px-3 py-1 text-sm" onClick={() => void refreshOrderBook()}>
            Refresh depth
          </button>
        </div>
        <p className="text-sm text-gray-500">
          {sourceCode || 'Source'} / {destinationCode || 'destination'} · levels are sorted by price; totals use exact asset units.
        </p>
        {orderBookState.status === 'loading' && <p role="status">Loading order book…</p>}
        {orderBookState.status === 'error' && (
          <p role="alert" className="text-red-600">Order book unavailable: {orderBookState.message}</p>
        )}
        {orderBookState.status === 'ready' && (
          <>
            <p className={bookIsStale ? 'text-amber-700' : 'text-sm text-gray-500'}>
              {bookIsStale ? 'Order book data is stale; refresh before relying on depth.' : 'Live Horizon order book'}
            </p>
            <div className="grid gap-6 md:grid-cols-2">
              <OrderBookSide title="Bids" levels={orderBookState.book.bids} />
              <OrderBookSide title="Asks" levels={orderBookState.book.asks} />
            </div>
          </>
        )}
      </section>
    </main>
  );
}
