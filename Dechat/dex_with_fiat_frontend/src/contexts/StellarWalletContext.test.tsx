import React from 'react';
import { renderHook, act, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Networks } from '@stellar/stellar-sdk';
import {
  StellarWalletProvider,
  useStellarWallet,
} from './StellarWalletContext';

const freighter = vi.hoisted(() => ({
  isConnected: vi.fn(),
  getAddress: vi.fn(),
  getNetwork: vi.fn(),
  requestAccess: vi.fn(),
  signTransaction: vi.fn(),
  setAllowed: vi.fn(),
}));

vi.mock('@stellar/freighter-api', () => freighter);

const fetchXlmBalance = vi.hoisted(() => vi.fn());
vi.mock('@/lib/stellarContract', () => ({ fetchXlmBalance }));

function wrapper({ children }: { children: React.ReactNode }) {
  return <StellarWalletProvider>{children}</StellarWalletProvider>;
}

const ADDRESS = 'GABCDEF1234567890TESTADDRESS';
const SECOND_ADDRESS = 'GSECONDACCOUNTADDRESS1234567';

describe('StellarWalletContext', () => {
  beforeEach(() => {
    localStorage.clear();
    delete (window as { freighter?: unknown }).freighter;
    vi.clearAllMocks();
    freighter.isConnected.mockResolvedValue({ isConnected: false });
    freighter.getAddress.mockResolvedValue({ address: ADDRESS });
    freighter.getNetwork.mockResolvedValue({
      network: 'TESTNET',
      networkPassphrase: Networks.TESTNET,
    });
    freighter.requestAccess.mockResolvedValue({ address: ADDRESS });
    freighter.signTransaction.mockResolvedValue({ signedTxXdr: 'SIGNED_XDR' });
    freighter.setAllowed.mockResolvedValue({ isAllowed: true });
    fetchXlmBalance.mockResolvedValue('100.0000000');
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it('defaults to a disconnected state when Freighter is not installed', async () => {
    const { result } = renderHook(() => useStellarWallet(), { wrapper });

    await waitFor(() =>
      expect(result.current.isFreighterInstalled).toBe(false),
    );

    expect(result.current.connection.isConnected).toBe(false);
    expect(result.current.accounts).toEqual([]);
    expect(result.current.xlmBalance).toBe('');
    expect(result.current.isNetworkMismatch).toBe(false);
  });

  describe('connect', () => {
    it('sets connection, balance, and persists to localStorage on success', async () => {
      const { result } = renderHook(() => useStellarWallet(), { wrapper });

      await act(async () => {
        await result.current.connect();
      });

      expect(result.current.connection.isConnected).toBe(true);
      expect(result.current.connection.address).toBe(ADDRESS);
      expect(result.current.xlmBalance).toBe('100.0000000');
      expect(localStorage.getItem('stellar_address')).toBe(ADDRESS);
      expect(result.current.error).toBeNull();
    });

    it('sets an error and leaves the connection unset on a network mismatch', async () => {
      freighter.getNetwork.mockResolvedValue({
        network: 'PUBLIC',
        networkPassphrase: Networks.PUBLIC,
      });

      const { result } = renderHook(() => useStellarWallet(), { wrapper });

      await act(async () => {
        await result.current.connect();
      });

      expect(result.current.error).toBe('Please switch Freighter to Testnet');
      expect(result.current.connection.isConnected).toBe(false);
    });

    it('sets an error when Freighter reports a failure', async () => {
      freighter.requestAccess.mockResolvedValue({
        error: 'User declined access',
      });

      const { result } = renderHook(() => useStellarWallet(), { wrapper });

      await act(async () => {
        await result.current.connect();
      });

      expect(result.current.error).toBe('User declined access');
      expect(result.current.isLoading).toBe(false);
    });
  });

  it('disconnect resets connection, accounts, balance, and storage', async () => {
    const { result } = renderHook(() => useStellarWallet(), { wrapper });

    await act(async () => {
      await result.current.connect();
    });
    expect(result.current.connection.isConnected).toBe(true);

    act(() => {
      result.current.disconnect();
    });

    expect(result.current.connection.isConnected).toBe(false);
    expect(result.current.accounts).toEqual([]);
    expect(result.current.xlmBalance).toBe('');
    expect(localStorage.getItem('stellar_address')).toBeNull();
  });

  it('updates the selected account when Freighter changes accounts', async () => {
    vi.useFakeTimers();
    window.freighter = {
      getAccounts: vi
        .fn()
        .mockResolvedValue({ accounts: [ADDRESS, SECOND_ADDRESS] }),
    };
    const { result } = renderHook(() => useStellarWallet(), { wrapper });

    await act(async () => {
      await result.current.connect();
    });
    freighter.getAddress.mockResolvedValue({ address: SECOND_ADDRESS });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });

    expect(result.current.connection.address).toBe(SECOND_ADDRESS);
    expect(result.current.selectedAccountIndex).toBe(1);
    expect(localStorage.getItem('stellar_address')).toBe(SECOND_ADDRESS);
    expect(fetchXlmBalance).toHaveBeenLastCalledWith(SECOND_ADDRESS);
  });

  it('marks a switched network as mismatched and blocks signing', async () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useStellarWallet(), { wrapper });

    await act(async () => {
      await result.current.connect();
    });
    freighter.getNetwork.mockResolvedValue({
      network: 'PUBLIC',
      networkPassphrase: Networks.PUBLIC,
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });

    expect(result.current.isNetworkMismatch).toBe(true);
    await expect(result.current.signTx('UNSIGNED_XDR')).rejects.toThrow(
      'Please switch Freighter to Testnet',
    );
    expect(freighter.signTransaction).not.toHaveBeenCalled();
  });

  it('stops polling when disconnected or unmounted', async () => {
    vi.useFakeTimers();
    const { result, unmount } = renderHook(() => useStellarWallet(), {
      wrapper,
    });

    await act(async () => {
      await result.current.connect();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    freighter.getAddress.mockClear();

    act(() => result.current.disconnect());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(freighter.getAddress).not.toHaveBeenCalled();

    await act(async () => {
      await result.current.connect();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    freighter.getAddress.mockClear();
    unmount();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(freighter.getAddress).not.toHaveBeenCalled();
  });

  describe('selectAccount', () => {
    it('switches the active account and persists the new selection', async () => {
      window.freighter = {
        getAccounts: vi
          .fn()
          .mockResolvedValue({ accounts: [ADDRESS, SECOND_ADDRESS] }),
      };

      const { result } = renderHook(() => useStellarWallet(), { wrapper });

      await act(async () => {
        await result.current.connect();
      });
      expect(result.current.accounts).toHaveLength(2);

      await act(async () => {
        await result.current.selectAccount(1);
      });

      expect(result.current.selectedAccountIndex).toBe(1);
      expect(result.current.connection.address).toBe(SECOND_ADDRESS);
      expect(localStorage.getItem('stellar_selected_account_index')).toBe('1');
    });

    it('is a no-op for an out-of-range index', async () => {
      window.freighter = {
        getAccounts: vi.fn().mockResolvedValue({ accounts: [ADDRESS] }),
      };

      const { result } = renderHook(() => useStellarWallet(), { wrapper });

      await act(async () => {
        await result.current.connect();
      });
      expect(result.current.accounts).toHaveLength(1);

      await act(async () => {
        await result.current.selectAccount(5);
      });

      expect(result.current.selectedAccountIndex).toBe(0);
    });
  });

  describe('signTx', () => {
    it('returns the signed XDR on success', async () => {
      const { result } = renderHook(() => useStellarWallet(), { wrapper });

      await act(async () => {
        await result.current.connect();
      });

      const signed = await result.current.signTx('UNSIGNED_XDR');

      expect(signed).toBe('SIGNED_XDR');
    });

    it('throws when Freighter returns an error', async () => {
      freighter.signTransaction.mockResolvedValue({ error: 'User rejected' });
      const { result } = renderHook(() => useStellarWallet(), { wrapper });

      await act(async () => {
        await result.current.connect();
      });

      await expect(result.current.signTx('UNSIGNED_XDR')).rejects.toThrow(
        'User rejected',
      );
    });
    it('rejects when account switches prior to signing (Issue #54)', async () => {
      const { result } = renderHook(() => useStellarWallet(), { wrapper });

      await act(async () => {
        await result.current.connect();
      });

      // Wallet switches account behind the scenes
      freighter.getAddress.mockResolvedValue({ address: SECOND_ADDRESS });

      await expect(
        result.current.signTx('UNSIGNED_XDR', {
          address: ADDRESS,
          networkPassphrase: Networks.TESTNET,
        }),
      ).rejects.toThrow('WALLET_CONTEXT_CHANGED');
      expect(freighter.signTransaction).not.toHaveBeenCalled();
    });

    it('rejects when network switches prior to signing (Issue #54)', async () => {
      const { result } = renderHook(() => useStellarWallet(), { wrapper });

      await act(async () => {
        await result.current.connect();
      });

      // Wallet switches network behind the scenes
      freighter.getNetwork.mockResolvedValue({
        network: 'PUBLIC',
        networkPassphrase: Networks.PUBLIC,
      });

      await expect(
        result.current.signTx('UNSIGNED_XDR', {
          address: ADDRESS,
          networkPassphrase: Networks.TESTNET,
        }),
      ).rejects.toThrow('WALLET_CONTEXT_CHANGED');
      expect(freighter.signTransaction).not.toHaveBeenCalled();
    });

    it('rejects when wallet disconnects prior to signing (Issue #54)', async () => {
      const { result } = renderHook(() => useStellarWallet(), { wrapper });

      await act(async () => {
        await result.current.connect();
      });

      // Disconnect
      act(() => {
        result.current.disconnect();
      });

      await expect(
        result.current.signTx('UNSIGNED_XDR', {
          address: ADDRESS,
          networkPassphrase: Networks.TESTNET,
        }),
      ).rejects.toThrow('Wallet is not connected');
    });
  });

  describe('multi-account isolation & confirmation (Issue #58)', () => {
    it('requestAccountSwitch stages pendingAccountSwitch without immediately switching', async () => {
      window.freighter = {
        getAccounts: vi
          .fn()
          .mockResolvedValue({ accounts: [ADDRESS, SECOND_ADDRESS] }),
      };
      const { result } = renderHook(() => useStellarWallet(), { wrapper });

      await act(async () => {
        await result.current.connect();
      });

      act(() => {
        result.current.requestAccountSwitch(1);
      });

      expect(result.current.pendingAccountSwitch).toEqual({
        targetIndex: 1,
        targetAddress: SECOND_ADDRESS,
      });
      // Active address remains unchanged until confirmation
      expect(result.current.connection.address).toBe(ADDRESS);
    });

    it('cancelAccountSwitch clears pendingAccountSwitch', async () => {
      window.freighter = {
        getAccounts: vi
          .fn()
          .mockResolvedValue({ accounts: [ADDRESS, SECOND_ADDRESS] }),
      };
      const { result } = renderHook(() => useStellarWallet(), { wrapper });

      await act(async () => {
        await result.current.connect();
      });

      act(() => {
        result.current.requestAccountSwitch(1);
      });
      expect(result.current.pendingAccountSwitch).not.toBeNull();

      act(() => {
        result.current.cancelAccountSwitch();
      });
      expect(result.current.pendingAccountSwitch).toBeNull();
      expect(result.current.connection.address).toBe(ADDRESS);
    });

    it('confirmAccountSwitch completes switch and increments contextVersion', async () => {
      window.freighter = {
        getAccounts: vi
          .fn()
          .mockResolvedValue({ accounts: [ADDRESS, SECOND_ADDRESS] }),
      };
      const { result } = renderHook(() => useStellarWallet(), { wrapper });

      await act(async () => {
        await result.current.connect();
      });

      const initialVersion = result.current.contextVersion;

      act(() => {
        result.current.requestAccountSwitch(1);
      });

      await act(async () => {
        await result.current.confirmAccountSwitch();
      });

      expect(result.current.pendingAccountSwitch).toBeNull();
      expect(result.current.connection.address).toBe(SECOND_ADDRESS);
      expect(result.current.selectedAccountIndex).toBe(1);
      expect(result.current.contextVersion).toBeGreaterThan(initialVersion);
      expect(localStorage.getItem('stellar_address')).toBe(SECOND_ADDRESS);
    });
  });

  describe('mock wallet bridge (E2E)', () => {
    it('mockConnect sets a TESTNET connection directly', () => {
      vi.stubEnv('NEXT_PUBLIC_E2E', 'true');
      const { result } = renderHook(() => useStellarWallet(), { wrapper });

      act(() => {
        result.current.mockConnect?.(ADDRESS);
      });

      expect(result.current.connection.isConnected).toBe(true);
      expect(result.current.connection.address).toBe(ADDRESS);
      expect(result.current.connection.network).toBe('TESTNET');
    });

    it('exposes window.mockStellarConnect when E2E is enabled', async () => {
      vi.stubEnv('NEXT_PUBLIC_E2E', 'true');
      const { result } = renderHook(() => useStellarWallet(), { wrapper });

      await waitFor(() =>
        expect(typeof window.mockStellarConnect).toBe('function'),
      );

      act(() => {
        window.mockStellarConnect?.(SECOND_ADDRESS);
      });

      expect(result.current.connection.isConnected).toBe(true);
      expect(result.current.connection.address).toBe(SECOND_ADDRESS);
      expect(result.current.connection.network).toBe('TESTNET');
    });

    it('mockConnect populates a deterministic balance for smoke assertions', async () => {
      vi.stubEnv('NEXT_PUBLIC_E2E', 'true');
      const { result } = renderHook(() => useStellarWallet(), { wrapper });

      act(() => {
        result.current.mockConnect?.(ADDRESS);
      });

      expect(result.current.xlmBalance).toBe('100.0000000');
      expect(result.current.error).toBeNull();
    });

    it('mockConnect can simulate a rejected signature for failure-path smoke coverage', async () => {
      vi.stubEnv('NEXT_PUBLIC_E2E', 'true');
      const { result } = renderHook(() => useStellarWallet(), { wrapper });

      act(() => {
        result.current.mockConnect?.(ADDRESS);
      });

      freighter.signTransaction.mockResolvedValue({
        error: 'User rejected',
      });

      await expect(result.current.signTx('UNSIGNED_XDR')).rejects.toThrow(
        'User rejected',
      );
    });

    it('mockConnect can simulate a pending transaction recovery state', async () => {
      vi.stubEnv('NEXT_PUBLIC_E2E', 'true');
      const { result } = renderHook(() => useStellarWallet(), { wrapper });

      act(() => {
        result.current.mockConnect?.(ADDRESS);
      });

      // Simulate a wallet that drops the connection mid-flight so the
      // recovery path surfaces a reconnect prompt instead of signing.
      freighter.getAddress.mockResolvedValue({ error: 'Connection lost' });

      await expect(result.current.signTx('UNSIGNED_XDR')).rejects.toThrow(
        'Wallet connection lost or authorization expired. Please reconnect.',
      );
    });

    it('does not expose the mock wallet bridge in production when E2E is disabled', async () => {
      vi.stubEnv('NEXT_PUBLIC_E2E', 'false');
      vi.stubEnv('NODE_ENV', 'production');
      delete window.mockStellarConnect;

      const { result } = renderHook(() => useStellarWallet(), { wrapper });

      await waitFor(() =>
        expect(result.current.isFreighterInstalled).toBe(false),
      );
      expect(window.mockStellarConnect).toBeUndefined();
      expect(result.current.mockConnect).toBeUndefined();
      vi.unstubAllEnvs();
    });
  });


  it('clearSessionExpired resets the sessionExpired flag after an expired session is detected', async () => {
    localStorage.setItem('stellar_address', ADDRESS);
    localStorage.setItem(
      'stellar_connection_timestamp',
      String(Date.now() - 25 * 60 * 60 * 1000),
    );
    freighter.isConnected.mockResolvedValue({ isConnected: true });

    const { result } = renderHook(() => useStellarWallet(), { wrapper });

    await waitFor(() => expect(result.current.sessionExpired).toBe(true));

    act(() => {
      result.current.clearSessionExpired();
    });

    expect(result.current.sessionExpired).toBe(false);
  });

  describe('session expiry and write protection', () => {
    it('aborts signTx if wallet session has expired before write action', async () => {
      const { result } = renderHook(() => useStellarWallet(), { wrapper });

      await act(async () => {
        await result.current.connect();
      });

      // Simulate expired session timestamp
      localStorage.setItem(
        'stellar_connection_timestamp',
        String(Date.now() - 25 * 60 * 60 * 1000),
      );

      await expect(result.current.signTx('UNSIGNED_XDR')).rejects.toThrow(
        'Wallet session expired. Please reconnect to continue.',
      );
      await waitFor(() => expect(result.current.sessionExpired).toBe(true));
    });

    it('aborts signTx if wallet connection is dropped before write action', async () => {
      const { result } = renderHook(() => useStellarWallet(), { wrapper });

      await act(async () => {
        await result.current.connect();
      });

      // Simulate lost connection or revoked authorization
      freighter.getAddress.mockResolvedValue({ error: 'Connection lost' });

      await expect(result.current.signTx('UNSIGNED_XDR')).rejects.toThrow(
        'Wallet connection lost or authorization expired. Please reconnect.',
      );
    });

    it('reconnect re-authenticates and clears sessionExpired', async () => {
      const { result } = renderHook(() => useStellarWallet(), { wrapper });

      await act(async () => {
        await result.current.connect();
      });

      // Trigger session expired
      localStorage.setItem(
        'stellar_connection_timestamp',
        String(Date.now() - 25 * 60 * 60 * 1000),
      );

      await act(async () => {
        const isValid = await result.current.verifySession();
        expect(isValid).toBe(false);
      });
      expect(result.current.sessionExpired).toBe(true);

      // Reconnect
      await act(async () => {
        await result.current.reconnect();
      });

      expect(result.current.sessionExpired).toBe(false);
      expect(result.current.connection.isConnected).toBe(true);
    });

    it('ensures zero secret keys, signer seeds, or signed XDR are stored in localStorage', async () => {
      const { result } = renderHook(() => useStellarWallet(), { wrapper });

      await act(async () => {
        await result.current.connect();
      });

      await result.current.signTx('SAMPLE_UNSIGNED_XDR');

      // Check all localStorage keys and values
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i)!;
        const val = localStorage.getItem(key)!;

        // No secret keys (S... Stellar secret key pattern)
        expect(key).not.toMatch(/^S[A-Z0-9]{55}$/);
        expect(val).not.toMatch(/S[A-Z0-9]{55}/);

        // No signed XDR persisted
        expect(val).not.toContain('SIGNED_XDR');

        // No private key / secret keywords
        expect(key.toLowerCase()).not.toContain('secret');
        expect(key.toLowerCase()).not.toContain('private');
      }
    });
  });

  it('throws a clear error when consumed outside the provider', () => {
    expect(() => renderHook(() => useStellarWallet())).toThrow(
      'useStellarWallet must be used inside StellarWalletProvider',
    );
  });
});
