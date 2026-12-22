'use client';

import Link from 'next/link';
import { FormEvent, useEffect, useMemo, useState } from 'react';
import { useStellarWallet } from '@/contexts/StellarWalletContext';
import { useOpenOffers } from '@/hooks/useOpenOffers';
import {
  buildCreateOfferXdr,
  cancelOpenOffer,
  createOfferReview,
  fetchAccountAssets,
  formatAssetName,
  OfferDraft,
  OpenOffer,
  OfferReview,
  StaleOfferError,
  StellarAsset,
  submitSignedXdr,
} from '@/lib/sdex';

export default function SdexOffersPage() {
  const { connection, connect, signTx } = useStellarWallet();
  const openOffers = useOpenOffers(
    connection.isConnected ? connection.address : '',
    connection.network,
    connection.networkPassphrase,
  );
  const [assets, setAssets] = useState<StellarAsset[]>([]);
  const [assetsLoading, setAssetsLoading] = useState(false);
  const [draft, setDraft] = useState<OfferDraft | null>(null);
  const [review, setReview] = useState<OfferReview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [offerToCancel, setOfferToCancel] = useState<OpenOffer | null>(null);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const [cancelNotice, setCancelNotice] = useState<string | null>(null);
  const [cancellingId, setCancellingId] = useState<string | null>(null);

  useEffect(() => {
    setOfferToCancel(null);
    setCancelError(null);
    setCancelNotice(null);
  }, [connection.address, connection.network, connection.networkPassphrase]);

  useEffect(() => {
    let active = true;
    setAssets([]);
    setDraft(null);
    setReview(null);
    setError(null);
    setNotice(null);

    if (!connection.isConnected || !connection.address) {
      setAssetsLoading(false);
      return () => {
        active = false;
      };
    }

    setAssetsLoading(true);
    void fetchAccountAssets(
      connection.address,
      connection.network,
      connection.networkPassphrase,
    )
      .then((accountAssets) => {
        if (!active) return;
        setAssets(accountAssets);
        const baseAsset = accountAssets[0];
        const quoteAsset = accountAssets.find(
          (asset) =>
            asset.type !== baseAsset?.type ||
            asset.code !== baseAsset?.code ||
            asset.issuer !== baseAsset?.issuer,
        );
        if (baseAsset && quoteAsset) {
          setDraft({
            baseAsset,
            quoteAsset,
            side: 'sell',
            amount: '',
            price: '',
          });
        }
      })
      .catch((cause) => {
        if (active) {
          setError(
            cause instanceof Error
              ? cause.message
              : 'Unable to load account assets. Check the network and retry.',
          );
        }
      })
      .finally(() => {
        if (active) setAssetsLoading(false);
      });

    return () => {
      active = false;
    };
  }, [
    connection.address,
    connection.isConnected,
    connection.network,
    connection.networkPassphrase,
  ]);

  const request = useMemo(
    () =>
      connection.isConnected && connection.address && draft
        ? {
            address: connection.address,
            network: connection.network,
            networkPassphrase: connection.networkPassphrase,
            draft,
          }
        : null,
    [connection, draft],
  );

  const updateDraft = <K extends keyof OfferDraft>(
    key: K,
    value: OfferDraft[K],
  ) => {
    setDraft((current) => (current ? { ...current, [key]: value } : current));
    setReview(null);
    setError(null);
    setNotice(null);
  };

  const handleReview = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!draft) return;
    try {
      setReview(createOfferReview(draft, assets));
      setError(null);
      setNotice(null);
    } catch (cause) {
      setReview(null);
      setError(
        cause instanceof Error ? cause.message : 'Offer details are invalid.',
      );
    }
  };

  const handleCreate = async () => {
    if (!request || !review) return;
    setIsSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      const prepared = await buildCreateOfferXdr(request);
      if (JSON.stringify(prepared.review) !== JSON.stringify(review)) {
        throw new Error(
          'The offer details or account assets changed. Review the updated terms before signing.',
        );
      }
      const signedXdr = await signTx(prepared.xdr);
      const hash = await submitSignedXdr(
        signedXdr,
        connection.network,
        connection.networkPassphrase,
      );
      setNotice(`Offer submitted. Transaction: ${hash}`);
      setReview(null);
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : 'Offer submission failed. Your offer was not confirmed.',
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleCancel = async () => {
    if (!offerToCancel || !connection.isConnected || !connection.address)
      return;
    const selectedOffer = offerToCancel;
    setCancellingId(selectedOffer.id);
    setCancelError(null);
    setCancelNotice(null);
    try {
      const result = await cancelOpenOffer(
        selectedOffer,
        connection.address,
        connection.networkPassphrase,
        signTx,
      );
      openOffers.removeOffer(selectedOffer.id);
      setOfferToCancel(null);
      setCancelNotice(
        result.status === 'cancelled'
          ? `Cancellation submitted for offer #${selectedOffer.id}. Transaction: ${result.hash}`
          : `Offer #${selectedOffer.id} is already closed and has been removed.`,
      );
    } catch (cause) {
      setCancelError(
        cause instanceof Error
          ? cause.message
          : 'Offer cancellation failed. The offer remains listed.',
      );
      if (cause instanceof StaleOfferError) {
        setOfferToCancel(null);
        openOffers.refresh();
      }
    } finally {
      setCancellingId(null);
    }
  };

  return (
    <main className="min-h-screen bg-slate-950 px-4 py-8 text-slate-100">
      <div className="mx-auto max-w-3xl">
        <header className="mb-8 flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-sm text-sky-300">Stellar SDEX</p>
            <h1 className="text-3xl font-semibold">Create an offer</h1>
          </div>
          <nav aria-label="Account tools" className="flex gap-4 text-sm">
            <Link className="text-sky-300 hover:underline" href="/portfolio">
              Portfolio
            </Link>
            <Link className="text-sky-300 hover:underline" href="/chat">
              Chat
            </Link>
          </nav>
        </header>

        {!connection.isConnected ? (
          <section className="rounded-xl border border-slate-700 bg-slate-900 p-6">
            <p className="mb-4">Connect Freighter to create a Stellar offer.</p>
            <button
              className="rounded-lg bg-sky-600 px-4 py-2 font-medium hover:bg-sky-500"
              onClick={() => void connect()}
              type="button"
            >
              Connect Freighter
            </button>
          </section>
        ) : (
          <>
            <p className="mb-6 break-all text-sm text-slate-400">
              {connection.address} · {connection.network}
            </p>
            <section
              aria-labelledby="open-offers-title"
              className="mb-6 rounded-xl border border-slate-700 bg-slate-900 p-6"
            >
              <div className="mb-4 flex items-center justify-between gap-4">
                <h2 className="text-xl font-medium" id="open-offers-title">
                  Open offers
                </h2>
                <button
                  className="rounded-lg border border-slate-600 px-3 py-1.5 text-sm hover:bg-slate-800"
                  disabled={openOffers.status === 'loading'}
                  onClick={openOffers.refresh}
                  type="button"
                >
                  Refresh
                </button>
              </div>
              {openOffers.status === 'loading' ? (
                <p role="status">Loading open offers…</p>
              ) : openOffers.status === 'unavailable' ? (
                <p className="text-sm text-red-300" role="alert">
                  Open offers are unavailable: {openOffers.error}
                </p>
              ) : openOffers.status === 'available' &&
                openOffers.offers.length === 0 ? (
                <p className="text-sm text-slate-400">
                  This account has no open offers on {connection.network}.
                </p>
              ) : (
                <ul className="divide-y divide-slate-700">
                  {openOffers.offers.map((offer) => (
                    <li
                      className="grid gap-1 py-3 text-sm sm:grid-cols-2"
                      key={`${offer.network}:${offer.id}`}
                    >
                      <p>
                        Offer <span className="font-mono">#{offer.id}</span>
                      </p>
                      <p>
                        Status: <span className="text-emerald-300">Open</span>
                      </p>
                      <p className="break-words">
                        Pair: {formatAssetName(offer.selling)} →{' '}
                        {formatAssetName(offer.buying)}
                      </p>
                      <p>
                        Remaining: {offer.amount} {offer.selling.code}
                      </p>
                      <p>Price: {offer.price}</p>
                      <button
                        className="w-fit rounded border border-red-800 px-3 py-1 text-red-300 hover:bg-red-950 sm:col-span-2"
                        onClick={() => {
                          setCancelError(null);
                          setCancelNotice(null);
                          setOfferToCancel(offer);
                        }}
                        type="button"
                      >
                        Cancel offer
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {offerToCancel && (
                <section
                  aria-labelledby="cancel-offer-title"
                  className="mt-4 rounded-lg border border-amber-700 bg-amber-950/50 p-4"
                  role="dialog"
                >
                  <h3 className="font-medium" id="cancel-offer-title">
                    Confirm offer cancellation
                  </h3>
                  <p className="mt-2 break-words text-sm">
                    Cancel offer #{offerToCancel.id}: sell{' '}
                    {formatAssetName(offerToCancel.selling)} for{' '}
                    {formatAssetName(offerToCancel.buying)}. Remaining amount:{' '}
                    {offerToCancel.amount} {offerToCancel.selling.code}.
                  </p>
                  <p className="mt-2 text-xs text-amber-200">
                    This will request a wallet signature for the exact offer
                    above.
                  </p>
                  <div className="mt-4 flex gap-3">
                    <button
                      className="rounded-lg bg-red-700 px-4 py-2 text-sm font-medium hover:bg-red-600 disabled:opacity-50"
                      disabled={cancellingId === offerToCancel.id}
                      onClick={() => void handleCancel()}
                      type="button"
                    >
                      {cancellingId === offerToCancel.id
                        ? 'Checking and submitting…'
                        : 'Confirm cancellation'}
                    </button>
                    <button
                      className="rounded-lg border border-slate-600 px-4 py-2 text-sm hover:bg-slate-800"
                      disabled={cancellingId === offerToCancel.id}
                      onClick={() => setOfferToCancel(null)}
                      type="button"
                    >
                      Keep offer
                    </button>
                  </div>
                </section>
              )}
              {cancelError && (
                <p className="mt-4 text-sm text-red-300" role="alert">
                  {cancelError}
                </p>
              )}
              {cancelNotice && (
                <p
                  className="mt-4 break-all text-sm text-emerald-300"
                  role="status"
                >
                  {cancelNotice}
                </p>
              )}
            </section>
            {assetsLoading ? (
              <p role="status">Loading account assets…</p>
            ) : error && assets.length === 0 ? (
              <p
                className="rounded-lg border border-red-800 bg-red-950 p-4 text-red-200"
                role="alert"
              >
                {error}
              </p>
            ) : !draft ? (
              <p className="rounded-lg border border-slate-700 bg-slate-900 p-4">
                Add at least two supported assets or trustlines to this account
                before creating an offer.
              </p>
            ) : (
              <div className="grid gap-6 md:grid-cols-2">
                <form
                  className="space-y-4 rounded-xl border border-slate-700 bg-slate-900 p-6"
                  onSubmit={handleReview}
                >
                  <label className="block text-sm">
                    Side
                    <select
                      className="mt-1 block w-full rounded-lg border border-slate-600 bg-slate-950 p-2"
                      onChange={(event) =>
                        updateDraft(
                          'side',
                          event.target.value as OfferDraft['side'],
                        )
                      }
                      value={draft.side}
                    >
                      <option value="sell">Sell base asset</option>
                      <option value="buy">Buy base asset</option>
                    </select>
                  </label>
                  <label className="block text-sm">
                    Base asset
                    <select
                      className="mt-1 block w-full rounded-lg border border-slate-600 bg-slate-950 p-2"
                      onChange={(event) => {
                        const selected = assets.find(
                          (asset) =>
                            assetKeyForSelect(asset) === event.target.value,
                        );
                        if (selected) updateDraft('baseAsset', selected);
                      }}
                      value={assetKeyForSelect(draft.baseAsset)}
                    >
                      {assets.map((asset) => (
                        <option
                          key={assetKeyForSelect(asset)}
                          value={assetKeyForSelect(asset)}
                        >
                          {formatAssetName(asset)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="block text-sm">
                    Quote asset
                    <select
                      className="mt-1 block w-full rounded-lg border border-slate-600 bg-slate-950 p-2"
                      onChange={(event) => {
                        const selected = assets.find(
                          (asset) =>
                            assetKeyForSelect(asset) === event.target.value,
                        );
                        if (selected) updateDraft('quoteAsset', selected);
                      }}
                      value={assetKeyForSelect(draft.quoteAsset)}
                    >
                      {assets.map((asset) => (
                        <option
                          key={assetKeyForSelect(asset)}
                          value={assetKeyForSelect(asset)}
                        >
                          {formatAssetName(asset)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="block text-sm">
                    Base amount
                    <input
                      autoComplete="off"
                      className="mt-1 block w-full rounded-lg border border-slate-600 bg-slate-950 p-2"
                      inputMode="decimal"
                      onChange={(event) =>
                        updateDraft('amount', event.target.value)
                      }
                      placeholder="0.0000000"
                      value={draft.amount}
                    />
                    <span className="text-xs text-slate-400">
                      Stellar asset precision: 7 decimal places
                    </span>
                  </label>
                  <label className="block text-sm">
                    Limit price ({draft.quoteAsset.code} per{' '}
                    {draft.baseAsset.code})
                    <input
                      autoComplete="off"
                      className="mt-1 block w-full rounded-lg border border-slate-600 bg-slate-950 p-2"
                      inputMode="decimal"
                      onChange={(event) =>
                        updateDraft('price', event.target.value)
                      }
                      placeholder="0.0000000"
                      value={draft.price}
                    />
                  </label>
                  <p className="text-xs text-slate-400">
                    Expiration policy: until cancelled. Stellar SDEX offers do
                    not expire automatically.
                  </p>
                  <button
                    className="w-full rounded-lg bg-sky-600 px-4 py-2 font-medium hover:bg-sky-500"
                    type="submit"
                  >
                    Review offer
                  </button>
                </form>

                <section
                  aria-labelledby="offer-review-title"
                  className="rounded-xl border border-slate-700 bg-slate-900 p-6"
                >
                  <h2
                    className="mb-4 text-xl font-medium"
                    id="offer-review-title"
                  >
                    Review before signing
                  </h2>
                  {review ? (
                    <>
                      <dl className="space-y-3 text-sm">
                        <ReviewRow label="Side" value={review.side} />
                        <ReviewRow label="Pair" value={review.pair} />
                        <ReviewRow label="Base amount" value={review.amount} />
                        <ReviewRow label="Limit price" value={review.price} />
                        <ReviewRow
                          label="Selling"
                          value={review.sellingAsset}
                        />
                        <ReviewRow label="Buying" value={review.buyingAsset} />
                        <ReviewRow
                          label="Expiration"
                          value={review.expiration}
                        />
                      </dl>
                      <button
                        className="mt-6 w-full rounded-lg bg-emerald-600 px-4 py-2 font-medium hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50"
                        disabled={isSubmitting}
                        onClick={() => void handleCreate()}
                        type="button"
                      >
                        {isSubmitting
                          ? 'Preparing wallet transaction…'
                          : 'Sign and create offer'}
                      </button>
                    </>
                  ) : (
                    <p className="text-sm text-slate-400">
                      Validated offer terms will appear here before Freighter is
                      asked to sign.
                    </p>
                  )}
                  {error && (
                    <p className="mt-4 text-sm text-red-300" role="alert">
                      {error}
                    </p>
                  )}
                  {notice && (
                    <p
                      className="mt-4 break-all text-sm text-emerald-300"
                      role="status"
                    >
                      {notice}
                    </p>
                  )}
                </section>
              </div>
            )}
          </>
        )}
      </div>
    </main>
  );
}

function assetKeyForSelect(asset: StellarAsset): string {
  return asset.type === 'native' ? 'native' : `${asset.code}:${asset.issuer}`;
}

function ReviewRow({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-slate-400">{label}</dt>
      <dd className="break-words font-medium">{value}</dd>
    </div>
  );
}
