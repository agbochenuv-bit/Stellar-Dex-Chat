'use client';

import {
  createContext,
  useContext,
  useState,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  ReactNode,
} from 'react';
import {
  isConnected as freighterIsConnected,
  getAddress,
  getNetwork,
  signTransaction,
  requestAccess,
  setAllowed,
  WatchWalletChanges,
} from '@stellar/freighter-api';
import { fetchXlmBalance } from '@/lib/stellarContract';

/** Canonical Stellar testnet passphrase — avoids importing the full SDK at module scope. */
export const TESTNET_PASSPHRASE = 'Test SDF Network ; September 2015';

export const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
export const STORAGE_KEY_ADDRESS = 'stellar_address';
export const STORAGE_KEY_INDEX = 'stellar_selected_account_index';
export const STORAGE_KEY_TIMESTAMP = 'stellar_connection_timestamp';

export const EXPECTED_NETWORK = 'TESTNET';

declare global {
  interface Window {
    freighter?: {
      getAccounts?: () => Promise<{ accounts: string[]; error?: string }>;
      setAllowedBack?: (address: string) => Promise<void>;
    };
    /** Test-only bridge, registered only for E2E or non-production builds. */
    mockStellarConnect?: (address: string) => void;
    /**
     * Test-only wallet bridge, registered only for E2E or non-production
     * builds. Lets cross-browser smoke specs drive wallet state
     * deterministically (connect, signature rejection, pending tx recovery).
     */
    mockStellarWallet?: MockStellarWalletBridge;
  }
}

export type MockSignatureOutcome = 'approve' | 'reject';

export interface MockStellarWalletBridge {
  /** Connect the wallet to the given address (defaults to a fixture address). */
  connect: (address?: string) => void;
  /** Disconnect the wallet and clear persisted session state. */
  disconnect: () => void;
  /** Configure how the next `signTx` call behaves. */
  setSignatureOutcome: (outcome: MockSignatureOutcome) => void;
  /** Simulate a wallet that is still awaiting user approval (pending tx). */
  setPendingTransaction: (pending: boolean) => void;
  /** Simulate the wallet losing authorization mid-session. */
  expireSession: () => void;
  /** Read the current mock state (useful for assertions). */
  getState: () => MockStellarWalletState;
}

export interface MockStellarWalletState {
  connected: boolean;
  address: string;
  signatureOutcome: MockSignatureOutcome;
  pendingTransaction: boolean;
}

export const MOCK_WALLET_DEFAULT_ADDRESS =
  'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';

async function getFreighterAccounts(): Promise<{
  accounts: string[];
  error?: string;
}> {
  if (typeof window !== 'undefined' && window.freighter?.getAccounts) {
    return window.freighter.getAccounts();
  }
  return { accounts: [], error: 'Freighter getAccounts not available' };
}

async function setFreighterAllowedBack(address: string): Promise<void> {
  if (typeof window !== 'undefined' && window.freighter?.setAllowedBack) {
    return window.freighter.setAllowedBack(address);
  }
  await setAllowed();
}

export interface StellarWalletConnection {
  address: string;
  publicKey: string;
  isConnected: boolean;
  network: string;
  networkPassphrase: string;
}

export interface WalletAccount {
  address: string;
  label?: string;
}

export interface BalanceFreshnessInfo {
  source: 'rpc' | 'cache' | 'fallback';
  lastFetchedAt: number | null;
  isStale: boolean;
  isPartial: boolean;
  refreshing: boolean;
}

interface StellarWalletContextType {
  connection: StellarWalletConnection;
  accounts: WalletAccount[];
  selectedAccountIndex: number;
  xlmBalance: string;
  balanceFreshness?: BalanceFreshnessInfo;
  selectAccount: (index: number) => Promise<void>;
  requestAccountSwitch: (index: number) => void;
  confirmAccountSwitch: () => Promise<void>;
  cancelAccountSwitch: () => void;
  pendingAccountSwitch: AccountSwitchRequest | null;
  connect: () => Promise<void>;
  disconnect: () => void;
  signTx: (
    xdr: string,
    expectedContext?: { address?: string; networkPassphrase?: string },
  ) => Promise<string>;
  isFreighterInstalled: boolean;
  isLoading: boolean;
  error: string | null;
  sessionExpired: boolean;
  clearSessionExpired: () => void;
  mockConnect?: (address: string) => void;
  isNetworkMismatch: boolean;
  reconnect: () => Promise<void>;
  verifySession: () => Promise<boolean>;
  refreshXlmBalance: () => Promise<void>;
  contextVersion: number;
}

const defaultConnection: StellarWalletConnection = {
  address: '',
  publicKey: '',
  isConnected: false,
  network: '',
  networkPassphrase: '',
};

export const StellarWalletContext = createContext<
  StellarWalletContextType | undefined
>(undefined);

export function StellarWalletProvider({ children }: { children: ReactNode }) {
  const mockWalletEnabled =
    process.env.NEXT_PUBLIC_E2E === 'true' ||
    process.env.NODE_ENV !== 'production';
  const [connection, setConnection] =
    useState<StellarWalletConnection>(defaultConnection);
  const [accounts, setAccounts] = useState<WalletAccount[]>([]);
  const [selectedAccountIndex, setSelectedAccountIndex] = useState(0);
  const [pendingAccountSwitch, setPendingAccountSwitch] =
    useState<AccountSwitchRequest | null>(null);
  const [contextVersion, setContextVersion] = useState(0);
  const [isFreighterInstalled, setIsFreighterInstalled] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sessionExpired, setSessionExpired] = useState(false);
  const [xlmBalance, setXlmBalance] = useState('');
  const [balanceFreshness, setBalanceFreshness] = useState<BalanceFreshnessInfo>({
    source: 'fallback',
    lastFetchedAt: null,
    isStale: false,
    isPartial: false,
    refreshing: false,
  });
  const refreshPromiseRef = useRef<Promise<void> | null>(null);
  const mockSignatureOutcomeRef = useRef<MockSignatureOutcome>('approve');
  const mockPendingTransactionRef = useRef(false);
  const mockAddressRef = useRef('');

  useEffect(() => {
    const check = async () => {
      try {
        const result = await freighterIsConnected();
        setIsFreighterInstalled(!result.error && result.isConnected);
      } catch {
        setIsFreighterInstalled(false);
      }
    };
    check();
  }, []);

  useEffect(() => {
    const stored = localStorage.getItem(STORAGE_KEY_ADDRESS);
    const storedIndex = localStorage.getItem(STORAGE_KEY_INDEX);
    const storedTimestamp = localStorage.getItem(STORAGE_KEY_TIMESTAMP);
    if (stored && isFreighterInstalled) {
      const connectionTime = storedTimestamp
        ? parseInt(storedTimestamp, 10)
        : 0;
      const now = Date.now();
      if (now - connectionTime > SESSION_TTL_MS) {
        localStorage.removeItem(STORAGE_KEY_ADDRESS);
        localStorage.removeItem(STORAGE_KEY_INDEX);
        localStorage.removeItem(STORAGE_KEY_TIMESTAMP);
        setSessionExpired(true);
        setConnection(defaultConnection);
        setAccounts([]);
        setSelectedAccountIndex(0);
        return;
      }
      getAddress()
        .then(async (addrResult) => {
          if (!addrResult.error && addrResult.address === stored) {
            const netResult = await getNetwork();
            const accountsResult = await getFreighterAccounts();
            if (!accountsResult.error && accountsResult.accounts.length > 0) {
              const walletAccounts: WalletAccount[] =
                accountsResult.accounts.map((addr: string, idx: number) => ({
                  address: addr,
                  label: `Account ${idx + 1}`,
                }));
              setAccounts(walletAccounts);
              const savedIndex = storedIndex ? parseInt(storedIndex, 10) : 0;
              const validIndex = Math.min(
                savedIndex,
                walletAccounts.length - 1,
              );
              setSelectedAccountIndex(validIndex >= 0 ? validIndex : 0);
            }
            setConnection({
              address: addrResult.address,
              publicKey: addrResult.address,
              isConnected: true,
              network: netResult.network || 'TESTNET',
              networkPassphrase: netResult.networkPassphrase || '',
            });
            fetchXlmBalance(addrResult.address)
              .then(setXlmBalance)
              .catch(() => {});
          }
        })
        .catch(() => { });
    }
  }, [isFreighterInstalled]);

  const connect = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    setSessionExpired(false);
    try {
      const accessResult = await requestAccess();
      if (accessResult.error) throw new Error(String(accessResult.error));

      const addrResult = await getAddress();
      if (addrResult.error) throw new Error(String(addrResult.error));

      const netResult = await getNetwork();
      const accountsResult = await getFreighterAccounts();

      const passphrase = netResult.networkPassphrase || '';
      if (passphrase !== TESTNET_PASSPHRASE) {
        setError('Please switch Freighter to Testnet');
        setConnection(defaultConnection);
        setAccounts([]);
        setSelectedAccountIndex(0);
        return;
      }

      const addr = addrResult.address;
      const now = Date.now();
      localStorage.setItem(STORAGE_KEY_ADDRESS, addr);
      localStorage.setItem(STORAGE_KEY_TIMESTAMP, String(now));

      if (!accountsResult.error && accountsResult.accounts.length > 0) {
        const walletAccounts: WalletAccount[] = accountsResult.accounts.map(
          (a: string, idx: number) => ({
            address: a,
            label: `Account ${idx + 1}`,
          }),
        );
        setAccounts(walletAccounts);
        const currentIndex = accountsResult.accounts.indexOf(addr);
        setSelectedAccountIndex(currentIndex >= 0 ? currentIndex : 0);
        localStorage.setItem(
          STORAGE_KEY_INDEX,
          String(currentIndex >= 0 ? currentIndex : 0),
        );
      }

      setConnection({
        address: addr,
        publicKey: addr,
        isConnected: true,
        network: netResult.network || 'TESTNET',
        networkPassphrase: passphrase,
      });
      fetchXlmBalance(addr)
        .then(setXlmBalance)
        .catch(() => {});
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to connect Freighter',
      );
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!connection.isConnected) return;

    let cancelled = false;
    let syncing = false;
    let activeAddress = connection.address;

    const syncWallet = async () => {
      if (cancelled || syncing) return;
      syncing = true;
      try {
        const storedTimestamp = localStorage.getItem(STORAGE_KEY_TIMESTAMP);
        const connectionTime = storedTimestamp
          ? parseInt(storedTimestamp, 10)
          : 0;
        const now = Date.now();
        if (connectionTime > 0 && now - connectionTime > SESSION_TTL_MS) {
          localStorage.removeItem(STORAGE_KEY_ADDRESS);
          localStorage.removeItem(STORAGE_KEY_INDEX);
          localStorage.removeItem(STORAGE_KEY_TIMESTAMP);
          setSessionExpired(true);
          setConnection(defaultConnection);
          setAccounts([]);
          setSelectedAccountIndex(0);
          setXlmBalance('');
          return;
        }

        const [addressResult, networkResult, accountsResult] =
          await Promise.all([getAddress(), getNetwork(), getFreighterAccounts()]);
        if (cancelled) return;
        if (addressResult.error || !addressResult.address) {
          setConnection(defaultConnection);
          setAccounts([]);
          setSelectedAccountIndex(0);
          setPendingAccountSwitch(null);
          setContextVersion((v) => v + 1);
          setXlmBalance('');
          localStorage.removeItem(STORAGE_KEY_ADDRESS);
          localStorage.removeItem(STORAGE_KEY_INDEX);
          localStorage.removeItem(STORAGE_KEY_TIMESTAMP);
          return;
        }

        const address = addressResult.address;
        const walletAccounts = accountsResult.error
          ? []
          : accountsResult.accounts.map((account, index) => ({
              address: account,
              label: `Account ${index + 1}`,
            }));
        const accountIndex = Math.max(
          0,
          walletAccounts.findIndex((account) => account.address === address),
        );
        const network = networkResult.network || '';
        const networkPassphrase = networkResult.networkPassphrase || '';

        setConnection((previous) => {
          if (
            previous.address === address &&
            previous.network === network &&
            previous.networkPassphrase === networkPassphrase
          ) {
            return previous;
          }
          setContextVersion((v) => v + 1);
          return {
            address,
            publicKey: address,
            isConnected: true,
            network,
            networkPassphrase,
          };
        });

        if (walletAccounts.length > 0) {
          setAccounts((previous) =>
            previous.length === walletAccounts.length &&
            previous.every(
              (account, index) =>
                account.address === walletAccounts[index].address,
            )
              ? previous
              : walletAccounts,
          );
          setSelectedAccountIndex(accountIndex);
          localStorage.setItem(STORAGE_KEY_INDEX, String(accountIndex));
        }

        if (address !== activeAddress) {
          activeAddress = address;
          localStorage.setItem(STORAGE_KEY_ADDRESS, address);
          localStorage.setItem(STORAGE_KEY_TIMESTAMP, String(Date.now()));
          fetchXlmBalance(address)
            .then((balance: string) => {
              if (!cancelled && activeAddress === address) {
                setXlmBalance(balance);
              }
            })
            .catch(() => {});
        }
      } catch {
        // Keep the last known wallet state when Freighter is temporarily unavailable.
      } finally {
        syncing = false;
      }
    };

    void syncWallet();
    const interval = setInterval(() => void syncWallet(), 5000);

    let watcher: { stop?: () => void } | null = null;
    try {
      if (typeof WatchWalletChanges === 'function') {
        const w = new WatchWalletChanges(1500);
        if (w && typeof w.watch === 'function') {
          watcher = w;
          w.watch((changes: { address?: string; network?: string; networkPassphrase?: string; error?: string }) => {
            if (cancelled || !changes || changes.error) return;
            void syncWallet();
          });
        }
      }
    } catch {
      // Unsupported wallet event behavior - falls back gracefully to polling
    }

    const handleAccountEvent = () => {
      void syncWallet();
    };
    const handleNetworkEvent = () => {
      void syncWallet();
    };

    if (typeof window !== 'undefined') {
      window.addEventListener('freighter:accountChanged', handleAccountEvent);
      window.addEventListener('freighter:networkChanged', handleNetworkEvent);
    }

    return () => {
      cancelled = true;
      clearInterval(interval);
      if (watcher && typeof watcher.stop === 'function') {
        try {
          watcher.stop();
        } catch {
          // ignore
        }
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('freighter:accountChanged', handleAccountEvent);
        window.removeEventListener('freighter:networkChanged', handleNetworkEvent);
      }
    };
  }, [connection.isConnected]);

  const clearAccountScopedUiState = useCallback((address?: string | null) => {
    if (typeof window === 'undefined') return;
    try {
      if (address) {
        const keysToRemove: string[] = [];
        for (let i = 0; i < localStorage.length; i++) {
          const key = localStorage.key(i);
          if (!key) continue;
          if (
            key.includes(address) ||
            key.startsWith('stellar_pending_tx_') ||
            key === 'stellar_pending_tx'
          ) {
            // Only remove keys scoped to this address or generic pending tx marker.
            if (key === 'stellar_pending_tx' || key.includes(address)) keysToRemove.push(key);
          }
        }
        keysToRemove.forEach((k) => localStorage.removeItem(k));
      } else {
        // Disconnect: clear generic pending marker; account-scoped keys remain isolated by key.
        localStorage.removeItem('stellar_pending_tx');
      }
    } catch {
      // ignore storage errors
    }
  }, []);

  const disconnect = useCallback(() => {
    clearAccountScopedUiState(connection.address);
    localStorage.removeItem(STORAGE_KEY_ADDRESS);
    localStorage.removeItem(STORAGE_KEY_INDEX);
    localStorage.removeItem(STORAGE_KEY_TIMESTAMP);
    setConnection(defaultConnection);
    setAccounts([]);
    setSelectedAccountIndex(0);
    setPendingAccountSwitch(null);
    setContextVersion((v) => v + 1);
    setXlmBalance('');
    setError(null);
    setSessionExpired(false);
  }, [clearAccountScopedUiState, connection.address]);

  const signTx = useCallback(
    async (
      xdr: string,
      expectedContext?: { address?: string; networkPassphrase?: string },
    ): Promise<string> => {
      if (!connection.isConnected) {
        throw new Error('Wallet is not connected');
      }

      // Pre-flight check: verify session has not expired
      const storedTimestamp = localStorage.getItem(STORAGE_KEY_TIMESTAMP);
      const connectionTime = storedTimestamp
        ? parseInt(storedTimestamp, 10)
        : 0;
      const now = Date.now();
      if (
        sessionExpired ||
        (connectionTime > 0 && now - connectionTime > SESSION_TTL_MS)
      ) {
        setSessionExpired(true);
        setConnection(defaultConnection);
        localStorage.removeItem(STORAGE_KEY_ADDRESS);
        localStorage.removeItem(STORAGE_KEY_INDEX);
        localStorage.removeItem(STORAGE_KEY_TIMESTAMP);
        throw new Error('Wallet session expired. Please reconnect to continue.');
      }

      const [addressResult, networkResult] = await Promise.all([
        getAddress(),
        getNetwork(),
      ]);
      if (addressResult.error || !addressResult.address) {
        setConnection((prev) => ({ ...prev, isConnected: false }));
        throw new Error(
          'Wallet connection lost or authorization expired. Please reconnect.',
        );
      }

      const network = networkResult.network || '';
      const networkPassphrase = networkResult.networkPassphrase || '';
      const address = addressResult.address;

      const expectedAddress = expectedContext?.address || connection.address;
      const expectedPassphrase =
        expectedContext?.networkPassphrase || TESTNET_PASSPHRASE;

      const contextChanged =
        address !== expectedAddress ||
        networkPassphrase !== expectedPassphrase;

      if (contextChanged) {
        setConnection((previous) => ({
          ...previous,
          address,
          publicKey: address,
          network,
          networkPassphrase,
        }));
        setContextVersion((v) => v + 1);
        if (address !== connection.address) {
          fetchXlmBalance(address)
            .then(setXlmBalance)
            .catch(() => {});
        }
        throw new Error(
          'WALLET_CONTEXT_CHANGED: wallet account or network changed before signing',
        );
      }

      if (networkPassphrase !== TESTNET_PASSPHRASE) {
        throw new Error(
          'WALLET_CONTEXT_CHANGED: wrong network; expected Stellar Testnet',
        );
      }

      if (mockWalletEnabled) {
        if (mockPendingTransactionRef.current) {
          throw new Error(
            'Transaction is still pending wallet approval. Please retry once the wallet responds.',
          );
        }
        if (mockSignatureOutcomeRef.current === 'reject') {
          throw new Error('Transaction signature was rejected by the wallet.');
        }
      }

      const result = await signTransaction(xdr, {
        networkPassphrase,
        address,
      });
      if (result.error) throw new Error(String(result.error));
      return result.signedTxXdr;
    },
    [
      connection.address,
      connection.networkPassphrase,
      connection.isConnected,
      sessionExpired,
    ],
  );

  const requestAccountSwitch = useCallback(
    (index: number) => {
      if (index < 0 || index >= accounts.length) return;
      if (index === selectedAccountIndex) return;
      setPendingAccountSwitch({
        targetIndex: index,
        targetAddress: accounts[index].address,
      });
    },
    [accounts, selectedAccountIndex],
  );

  const cancelAccountSwitch = useCallback(() => {
    setPendingAccountSwitch(null);
  }, []);

  const selectAccount = useCallback(
    async (index: number) => {
      if (index < 0 || index >= accounts.length) return;
      const selectedAccount = accounts[index];
      try {
        await setFreighterAllowedBack(selectedAccount.address);
        clearAccountScopedUiState(connection.address);
        setSelectedAccountIndex(index);
        localStorage.setItem(STORAGE_KEY_INDEX, String(index));
        setConnection((prev) => ({
          ...prev,
          address: selectedAccount.address,
          publicKey: selectedAccount.address,
        }));
        setContextVersion((v) => v + 1);
        localStorage.setItem(STORAGE_KEY_ADDRESS, selectedAccount.address);
        localStorage.setItem(STORAGE_KEY_TIMESTAMP, String(Date.now()));
        fetchXlmBalance(selectedAccount.address)
          .then(setXlmBalance)
          .catch(() => {});
      } catch (err) {
        setError(
          err instanceof Error ? err.message : 'Failed to switch account',
        );
      }
    },
    [accounts, clearAccountScopedUiState, connection.address],
  );

  const confirmAccountSwitch = useCallback(async () => {
    if (!pendingAccountSwitch) return;
    await selectAccount(pendingAccountSwitch.targetIndex);
  }, [pendingAccountSwitch, selectAccount]);

  const clearSessionExpired = useCallback(() => {
    setSessionExpired(false);
  }, []);

  const reconnect = useCallback(async () => {
    await connect();
  }, [connect]);

  const verifySession = useCallback(async (): Promise<boolean> => {
    if (!connection.isConnected) return false;
    const storedTimestamp = localStorage.getItem(STORAGE_KEY_TIMESTAMP);
    const connectionTime = storedTimestamp
      ? parseInt(storedTimestamp, 10)
      : 0;
    if (connectionTime > 0 && Date.now() - connectionTime > SESSION_TTL_MS) {
      setSessionExpired(true);
      setConnection(defaultConnection);
      return false;
    }
    const isConn = await freighterIsConnected().catch(() => ({
      isConnected: false,
    }));
    return Boolean(isConn.isConnected);
  }, [connection.isConnected]);

  const refreshXlmBalance = useCallback(async () => {
    if (!connection.address) return;
    if (refreshPromiseRef.current) {
      return refreshPromiseRef.current;
    }

    setBalanceFreshness((prev) => ({ ...prev, refreshing: true }));

    const promise = (async () => {
      try {
        const balance = await fetchXlmBalance(connection.address);
        setXlmBalance(balance);
        setBalanceFreshness({
          source: 'rpc',
          lastFetchedAt: Date.now(),
          isStale: false,
          isPartial: false,
          refreshing: false,
        });
      } catch (error) {
        console.error('Failed to refresh XLM balance:', error);
        // Retain previous balance to avoid rendering valid balances as zero
        setBalanceFreshness((prev) => ({
          ...prev,
          source: 'fallback',
          isStale: true,
          isPartial: true,
          refreshing: false,
        }));
      } finally {
        refreshPromiseRef.current = null;
      }
    })();

    refreshPromiseRef.current = promise;
    return promise;
  }, [connection.address]);

  const mockConnect = useCallback((addr: string) => {
    const connectionData = {
      address: addr,
      publicKey: addr,
      isConnected: true,
      network: 'TESTNET',
      networkPassphrase: TESTNET_PASSPHRASE,
    };
    setConnection(connectionData);
    setContextVersion((v) => v + 1);
    localStorage.setItem(STORAGE_KEY_ADDRESS, addr);
    localStorage.setItem(STORAGE_KEY_TIMESTAMP, String(Date.now()));
  }, []);

  useEffect(() => {
    if (!mockWalletEnabled || typeof window === 'undefined') return;
    window.mockStellarConnect = mockConnect;
    return () => {
      if (window.mockStellarConnect === mockConnect) {
        delete window.mockStellarConnect;
      }
    };
  }, [mockConnect, mockWalletEnabled]);

  useEffect(() => {
    if (!mockWalletEnabled || typeof window === 'undefined') return;

    const bridge: MockStellarWalletBridge = {
      connect: (address?: string) => {
        const addr = address || MOCK_WALLET_DEFAULT_ADDRESS;
        mockAddressRef.current = addr;
        mockSignatureOutcomeRef.current = 'approve';
        mockPendingTransactionRef.current = false;
        mockConnect(addr);
      },
      disconnect: () => {
        mockAddressRef.current = '';
        mockSignatureOutcomeRef.current = 'approve';
        mockPendingTransactionRef.current = false;
        disconnect();
      },
      setSignatureOutcome: (outcome: MockSignatureOutcome) => {
        mockSignatureOutcomeRef.current = outcome;
      },
      setPendingTransaction: (pending: boolean) => {
        mockPendingTransactionRef.current = pending;
      },
      expireSession: () => {
        localStorage.removeItem(STORAGE_KEY_ADDRESS);
        localStorage.removeItem(STORAGE_KEY_INDEX);
        localStorage.removeItem(STORAGE_KEY_TIMESTAMP);
        setSessionExpired(true);
        setConnection(defaultConnection);
        setAccounts([]);
        setSelectedAccountIndex(0);
        setXlmBalance('');
        setContextVersion((v) => v + 1);
      },
      getState: () => ({
        connected: Boolean(mockAddressRef.current),
        address: mockAddressRef.current,
        signatureOutcome: mockSignatureOutcomeRef.current,
        pendingTransaction: mockPendingTransactionRef.current,
      }),
    };

    window.mockStellarWallet = bridge;
    return () => {
      if (window.mockStellarWallet === bridge) {
        delete window.mockStellarWallet;
      }
    };
  }, [disconnect, mockConnect, mockWalletEnabled]);

  const isNetworkMismatch =
    connection.isConnected &&
    connection.networkPassphrase !== TESTNET_PASSPHRASE;

  const contextValue = useMemo(
    () => ({
      connection,
      accounts,
      selectedAccountIndex,
      xlmBalance,
      selectAccount,
      requestAccountSwitch,
      confirmAccountSwitch,
      cancelAccountSwitch,
      pendingAccountSwitch,
      connect,
      disconnect,
      signTx,
      isFreighterInstalled,
      isLoading,
      error,
      sessionExpired,
      clearSessionExpired,
      reconnect,
      verifySession,
      ...(mockWalletEnabled ? { mockConnect } : {}),
      isNetworkMismatch,
      refreshXlmBalance,
      balanceFreshness,
    }),
    [
      connection,
      accounts,
      selectedAccountIndex,
      xlmBalance,
      balanceFreshness,
      selectAccount,
      requestAccountSwitch,
      confirmAccountSwitch,
      cancelAccountSwitch,
      pendingAccountSwitch,
      connect,
      disconnect,
      signTx,
      isFreighterInstalled,
      isLoading,
      error,
      sessionExpired,
      clearSessionExpired,
      reconnect,
      verifySession,
      mockConnect,
      mockWalletEnabled,
      isNetworkMismatch,
      refreshXlmBalance,
      contextVersion,
    ],
  );


  return (
    <StellarWalletContext.Provider value={contextValue}>
      {children}
    </StellarWalletContext.Provider>
  );
}

export function useStellarWallet() {
  const ctx = useContext(StellarWalletContext);
  if (!ctx)
    throw new Error(
      'useStellarWallet must be used inside StellarWalletProvider',
    );
  return ctx;
}
