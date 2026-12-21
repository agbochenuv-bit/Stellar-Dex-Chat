import { useCallback, useEffect, useState } from 'react';
import { loadPortfolio, PortfolioBalance } from '@/lib/portfolio';

export type PortfolioState =
  | { status: 'idle' | 'loading'; balances: PortfolioBalance[]; error: null }
  | { status: 'available'; balances: PortfolioBalance[]; error: null }
  | { status: 'unavailable'; balances: PortfolioBalance[]; error: string };

export function usePortfolio(
  address: string,
  network: string,
  networkPassphrase: string,
) {
  const [reloadId, setReloadId] = useState(0);
  const [state, setState] = useState<PortfolioState>({
    status: 'idle',
    balances: [],
    error: null,
  });
  const refresh = useCallback(() => setReloadId((current) => current + 1), []);

  useEffect(() => {
    let active = true;
    if (!address || !network) {
      setState({ status: 'idle', balances: [], error: null });
      return () => {
        active = false;
      };
    }

    setState({ status: 'loading', balances: [], error: null });
    void loadPortfolio(address, network, networkPassphrase).then((result) => {
      if (!active) return;
      setState(
        result.status === 'available'
          ? { status: 'available', balances: result.balances, error: null }
          : { status: 'unavailable', balances: [], error: result.error },
      );
    });

    return () => {
      active = false;
    };
  }, [address, network, networkPassphrase, reloadId]);

  return { ...state, refresh };
}
