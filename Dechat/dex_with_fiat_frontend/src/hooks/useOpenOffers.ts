import { useCallback, useEffect, useState } from 'react';
import { listOpenOffers, OpenOffer } from '@/lib/sdex';

export type OpenOffersState =
  | { status: 'idle' | 'loading'; offers: OpenOffer[]; error: null }
  | { status: 'available'; offers: OpenOffer[]; error: null }
  | { status: 'unavailable'; offers: OpenOffer[]; error: string };

export function useOpenOffers(
  address: string,
  network: string,
  networkPassphrase: string,
) {
  const [reloadId, setReloadId] = useState(0);
  const [state, setState] = useState<OpenOffersState>({
    status: 'idle',
    offers: [],
    error: null,
  });

  const refresh = useCallback(() => setReloadId((current) => current + 1), []);
  const removeOffer = useCallback((offerId: string) => {
    setState((current) =>
      current.status === 'available'
        ? {
            ...current,
            offers: current.offers.filter((offer) => offer.id !== offerId),
          }
        : current,
    );
  }, []);

  useEffect(() => {
    let active = true;
    if (!address || !network) {
      setState({ status: 'idle', offers: [], error: null });
      return () => {
        active = false;
      };
    }

    setState({ status: 'loading', offers: [], error: null });
    void listOpenOffers(address, network, networkPassphrase).then((result) => {
      if (!active) return;
      setState(
        result.status === 'available'
          ? { status: 'available', offers: result.offers, error: null }
          : { status: 'unavailable', offers: [], error: result.error },
      );
    });

    return () => {
      active = false;
    };
  }, [address, network, networkPassphrase, reloadId]);

  return { ...state, refresh, removeOffer };
}
