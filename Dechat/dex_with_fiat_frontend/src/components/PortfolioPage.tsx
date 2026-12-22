'use client';

import Link from 'next/link';
import { useStellarWallet } from '@/contexts/StellarWalletContext';
import { usePortfolio } from '@/hooks/usePortfolio';
import { formatAssetName } from '@/lib/sdex';

export default function PortfolioPage() {
  const { connection, connect } = useStellarWallet();
  const portfolio = usePortfolio(
    connection.isConnected ? connection.address : '',
    connection.network,
    connection.networkPassphrase,
  );

  return (
    <main className="min-h-screen bg-slate-950 px-4 py-8 text-slate-100">
      <div className="mx-auto max-w-6xl">
        <header className="mb-8 flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-sm text-sky-300">Stellar account</p>
            <h1 className="text-3xl font-semibold">Portfolio</h1>
          </div>
          <nav aria-label="Account tools" className="flex gap-4 text-sm">
            <Link className="text-sky-300 hover:underline" href="/offers">
              SDEX offers
            </Link>
            <Link className="text-sky-300 hover:underline" href="/chat">
              Chat
            </Link>
          </nav>
        </header>

        {!connection.isConnected ? (
          <section className="rounded-xl border border-slate-700 bg-slate-900 p-6">
            <p className="mb-4">Connect Freighter to view account balances.</p>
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
            <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
              <p className="break-all text-sm text-slate-400">
                {connection.address} · {connection.network}
              </p>
              <button
                className="rounded-lg border border-slate-600 px-3 py-1.5 text-sm hover:bg-slate-800 disabled:opacity-50"
                disabled={portfolio.status === 'loading'}
                onClick={portfolio.refresh}
                type="button"
              >
                Refresh balances
              </button>
            </div>
            {portfolio.status === 'idle' || portfolio.status === 'loading' ? (
              <p role="status">Loading account balances…</p>
            ) : portfolio.status === 'unavailable' ? (
              <p
                className="rounded-lg border border-red-800 bg-red-950 p-4 text-red-200"
                role="alert"
              >
                Portfolio data is unavailable: {portfolio.error}
              </p>
            ) : portfolio.status === 'available' &&
              portfolio.balances.length === 0 ? (
              <p className="rounded-xl border border-slate-700 bg-slate-900 p-6 text-slate-300">
                No balances were returned for this account on{' '}
                {connection.network}.
              </p>
            ) : (
              <section className="overflow-hidden rounded-xl border border-slate-700 bg-slate-900">
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[850px] text-left text-sm">
                    <thead className="bg-slate-800 text-xs uppercase text-slate-300">
                      <tr>
                        <th className="px-4 py-3">Asset</th>
                        <th className="px-4 py-3">Raw balance</th>
                        <th className="px-4 py-3">Display precision</th>
                        <th className="px-4 py-3">Valuation (USD)</th>
                        <th className="px-4 py-3">Valuation timestamp</th>
                        <th className="px-4 py-3">Freshness</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-700">
                      {portfolio.balances.map((balance) => (
                        <tr
                          key={`${balance.asset.type}:${balance.asset.code}:${balance.asset.issuer ?? ''}`}
                        >
                          <td className="max-w-72 break-all px-4 py-3 font-medium">
                            {formatAssetName(balance.asset)}
                          </td>
                          <td className="whitespace-nowrap px-4 py-3 font-mono">
                            {balance.rawBalance}
                          </td>
                          <td className="px-4 py-3">
                            {balance.displayPrecision} decimal places
                          </td>
                          <td className="px-4 py-3">
                            {balance.valuation === null
                              ? 'Unavailable'
                              : new Intl.NumberFormat('en-US', {
                                  style: 'currency',
                                  currency: balance.valuationCurrency,
                                }).format(balance.valuation)}
                          </td>
                          <td className="whitespace-nowrap px-4 py-3 text-slate-300">
                            {balance.valuationTimestamp ? (
                              <time dateTime={balance.valuationTimestamp}>
                                {new Date(
                                  balance.valuationTimestamp,
                                ).toLocaleString()}
                              </time>
                            ) : (
                              'Unavailable'
                            )}
                          </td>
                          <td className="px-4 py-3 capitalize">
                            {balance.freshness}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p className="border-t border-slate-700 px-4 py-3 text-xs text-slate-400">
                  Balances are read from the selected Stellar network. Live USD
                  valuations are currently available only for native XLM;
                  trustline symbols are not treated as verified assets.
                  Unavailable prices do not change balances or imply zero value.
                </p>
              </section>
            )}
          </>
        )}
      </div>
    </main>
  );
}
