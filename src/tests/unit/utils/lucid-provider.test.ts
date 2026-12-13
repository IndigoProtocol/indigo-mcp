import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/**
 * Stand in for the real Lucid so that the provider's wiring is observable:
 * the assertions below care which base URL and key reached `Blockfrost`, and
 * which `Network` reached `Lucid`.
 */
vi.mock('@lucid-evolution/lucid', () => {
  class Blockfrost {
    constructor(
      public readonly url: string,
      public readonly projectId: string
    ) {}
  }
  return {
    Blockfrost,
    Lucid: vi.fn((provider: unknown, network: unknown) => Promise.resolve({ provider, network })),
  };
});

import { Lucid } from '@lucid-evolution/lucid';
import {
  getLucid,
  resetLucid,
  getLucidNetwork,
  resolveChainProvider,
  resolveChainEndpoint,
  detectEndpointNetwork,
} from '../../../utils/lucid-provider.js';

const BLOCKFROST_MAINNET = 'https://cardano-mainnet.blockfrost.io/api/v0';
const BLOCKFROST_PREPROD = 'https://cardano-preprod.blockfrost.io/api/v0';
const BLOCKFROST_PREVIEW = 'https://cardano-preview.blockfrost.io/api/v0';

const MANAGED = ['CHAIN_API_KEY', 'CHAIN_API_ENDPOINT', 'BLOCKFROST_API_KEY', 'CARDANO_NETWORK'];

/** What `Lucid` was handed on the most recent call. */
function lastCall(): { url: string; projectId: string; network: string } {
  const calls = (Lucid as unknown as { mock: { calls: unknown[][] } }).mock.calls;
  const [provider, network] = calls[calls.length - 1];
  const { url, projectId } = provider as { url: string; projectId: string };
  return { url, projectId, network: network as string };
}

describe('lucid-provider', () => {
  let saved: Record<string, string | undefined>;

  beforeEach(() => {
    // vitest loads dotenv, so the ambient environment may already carry these.
    saved = Object.fromEntries(MANAGED.map((name) => [name, process.env[name]]));
    for (const name of MANAGED) delete process.env[name];
    resetLucid();
    vi.clearAllMocks();
  });

  afterEach(() => {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    resetLucid();
    vi.restoreAllMocks();
  });

  describe('the key, and what happens to people who already set one', () => {
    it('uses BLOCKFROST_API_KEY on its own, as it always did', () => {
      process.env.BLOCKFROST_API_KEY = 'old-name-key';

      const provider = resolveChainProvider();

      expect(provider.apiKey).toBe('old-name-key');
    });

    it('uses CHAIN_API_KEY on its own', () => {
      process.env.CHAIN_API_KEY = 'new-name-key';

      const provider = resolveChainProvider();

      expect(provider.apiKey).toBe('new-name-key');
    });

    it('prefers CHAIN_API_KEY when both are set', () => {
      process.env.CHAIN_API_KEY = 'new-name-key';
      process.env.BLOCKFROST_API_KEY = 'old-name-key';

      const provider = resolveChainProvider();

      expect(provider.apiKey).toBe('new-name-key');
    });

    it('falls back when CHAIN_API_KEY is set but blank', () => {
      // As in a .env based on .env.example, with only the legacy key filled in.
      process.env.CHAIN_API_KEY = '';
      process.env.BLOCKFROST_API_KEY = 'old-name-key';

      expect(resolveChainProvider().apiKey).toBe('old-name-key');
    });

    it('strips whitespace a .env file left on the key', () => {
      process.env.BLOCKFROST_API_KEY = ' old-name-key\r\n';

      expect(resolveChainProvider().apiKey).toBe('old-name-key');
    });

    it('throws naming both variables when neither is set', () => {
      expect(() => resolveChainProvider()).toThrow(/CHAIN_API_KEY/);
      expect(() => resolveChainProvider()).toThrow(/BLOCKFROST_API_KEY/);
      expect(() => resolveChainProvider()).toThrow(/required for transactions and on-chain reads/);
    });

    it('throws when both are present but blank', () => {
      process.env.CHAIN_API_KEY = '';
      process.env.BLOCKFROST_API_KEY = '   ';

      expect(() => resolveChainProvider()).toThrow(/required for transactions and on-chain reads/);
    });
  });

  describe('the endpoint', () => {
    it('keeps the Blockfrost default for each network when unset', () => {
      expect(resolveChainEndpoint('Mainnet')).toEqual({ url: BLOCKFROST_MAINNET, fromEnv: false });
      expect(resolveChainEndpoint('Preprod')).toEqual({ url: BLOCKFROST_PREPROD, fromEnv: false });
      expect(resolveChainEndpoint('Preview')).toEqual({ url: BLOCKFROST_PREVIEW, fromEnv: false });
    });

    it('overrides the derived URL when set', () => {
      process.env.CHAIN_API_ENDPOINT = 'https://cardano-mainnet.blockfrost-m1.dmtr.host/api/v0';

      expect(resolveChainEndpoint('Mainnet')).toEqual({
        url: 'https://cardano-mainnet.blockfrost-m1.dmtr.host/api/v0',
        fromEnv: true,
      });
    });

    it('tolerates a trailing slash', () => {
      process.env.CHAIN_API_ENDPOINT = 'https://cardano-mainnet.blockfrost-m1.dmtr.host/api/v0/';

      expect(resolveChainEndpoint('Mainnet').url).toBe(
        'https://cardano-mainnet.blockfrost-m1.dmtr.host/api/v0'
      );
    });

    it('tolerates several trailing slashes and surrounding whitespace', () => {
      process.env.CHAIN_API_ENDPOINT = '  https://example.test/api/v0///  ';

      expect(resolveChainEndpoint('Mainnet').url).toBe('https://example.test/api/v0');
    });

    it('ignores a blank override rather than reaching for an empty URL', () => {
      process.env.CHAIN_API_ENDPOINT = '   ';

      expect(resolveChainEndpoint('Preprod')).toEqual({
        url: BLOCKFROST_PREPROD,
        fromEnv: false,
      });
    });
  });

  describe('network selection, which the endpoint must not disturb', () => {
    it('still reads CARDANO_NETWORK when an endpoint is set', () => {
      process.env.CARDANO_NETWORK = 'preprod';
      process.env.CHAIN_API_ENDPOINT = 'https://cardano-preprod.example.test/api/v0';
      process.env.CHAIN_API_KEY = 'k';

      const provider = resolveChainProvider();

      expect(provider.network).toBe('Preprod');
      expect(provider.url).toBe('https://cardano-preprod.example.test/api/v0');
    });

    it('defaults to Mainnet behind an endpoint that names no network', () => {
      process.env.CHAIN_API_ENDPOINT = 'http://127.0.0.1:3000/api/v0';
      process.env.CHAIN_API_KEY = 'k';

      expect(resolveChainProvider().network).toBe('Mainnet');
      expect(getLucidNetwork()).toBe('Mainnet');
    });

    it('maps CARDANO_NETWORK case-insensitively, as before', () => {
      process.env.CARDANO_NETWORK = 'PreProd';
      expect(getLucidNetwork()).toBe('Preprod');

      process.env.CARDANO_NETWORK = 'PREVIEW';
      expect(getLucidNetwork()).toBe('Preview');

      process.env.CARDANO_NETWORK = 'nonsense';
      expect(getLucidNetwork()).toBe('Mainnet');
    });

    it('ignores whitespace a .env file left on CARDANO_NETWORK', () => {
      process.env.CARDANO_NETWORK = 'preprod\r\n';

      expect(getLucidNetwork()).toBe('Preprod');
    });
  });

  describe('detectEndpointNetwork', () => {
    it('reads the network out of a Blockfrost host', () => {
      expect(detectEndpointNetwork(BLOCKFROST_MAINNET)).toBe('Mainnet');
      expect(detectEndpointNetwork(BLOCKFROST_PREPROD)).toBe('Preprod');
      expect(detectEndpointNetwork(BLOCKFROST_PREVIEW)).toBe('Preview');
    });

    it("reads it out of Demeter's host, which also contains 'blockfrost'", () => {
      expect(detectEndpointNetwork('https://cardano-preprod.blockfrost-m1.dmtr.host/api/v0')).toBe(
        'Preprod'
      );
    });

    it('reads it out of a path, where a self-hosted proxy may put it', () => {
      expect(detectEndpointNetwork('https://proxy.internal/preprod/api/v0')).toBe('Preprod');
    });

    it('says nothing about an endpoint that names no network', () => {
      expect(detectEndpointNetwork('http://127.0.0.1:3000/api/v0')).toBeNull();
      expect(detectEndpointNetwork('https://chain.example.test/api/v0')).toBeNull();
    });

    it('says nothing when a token is only part of a longer word', () => {
      expect(detectEndpointNetwork('https://preprodigy.example.test/api/v0')).toBeNull();
      expect(detectEndpointNetwork('https://example.test/previewer/api')).toBeNull();
    });

    it('says nothing when two networks are named', () => {
      expect(detectEndpointNetwork('https://preprod.example.test/mainnet/api')).toBeNull();
      expect(detectEndpointNetwork('https://example.test/preprod-mainnet/api')).toBeNull();
    });

    it('is unbothered by repeats of a single network', () => {
      expect(detectEndpointNetwork('https://preprod.example.test/preprod/api')).toBe('Preprod');
    });
  });

  describe('the mismatch warning', () => {
    it('warns, naming both values, when the endpoint names another network', () => {
      const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
      process.env.CARDANO_NETWORK = 'mainnet';
      process.env.CHAIN_API_ENDPOINT = 'https://cardano-preprod.blockfrost-m1.dmtr.host/api/v0';
      process.env.CHAIN_API_KEY = 'k';

      const provider = resolveChainProvider();

      expect(stderr).toHaveBeenCalledOnce();
      const message = String(stderr.mock.calls[0][0]);
      expect(message).toMatch(/CHAIN_API_ENDPOINT/);
      expect(message).toMatch(/CARDANO_NETWORK/);
      expect(message).toMatch(/Preprod/);
      expect(message).toMatch(/"mainnet"/);

      // The warning is the whole response: CARDANO_NETWORK still decides the
      // network, and the endpoint is still used, so neither silently overrides
      // the other.
      expect(provider.network).toBe('Mainnet');
      expect(provider.url).toBe('https://cardano-preprod.blockfrost-m1.dmtr.host/api/v0');
    });

    it('names the default when CARDANO_NETWORK is unset', () => {
      const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
      process.env.CHAIN_API_ENDPOINT = 'https://cardano-preprod.blockfrost-m1.dmtr.host/api/v0';
      process.env.CHAIN_API_KEY = 'k';

      resolveChainProvider();

      expect(stderr).toHaveBeenCalledOnce();
      expect(String(stderr.mock.calls[0][0])).toMatch(/CARDANO_NETWORK is unset/);
    });

    it('does not echo the endpoint beyond its host, which may carry a key', () => {
      const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
      process.env.CARDANO_NETWORK = 'mainnet';
      process.env.CHAIN_API_ENDPOINT = 'https://cardano-preprod.example.test/secret-key-abc/api';
      process.env.CHAIN_API_KEY = 'k';

      resolveChainProvider();

      expect(String(stderr.mock.calls[0][0])).not.toMatch(/secret-key-abc/);
    });

    it('stays quiet when endpoint and network agree', () => {
      const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
      process.env.CARDANO_NETWORK = 'preprod';
      process.env.CHAIN_API_ENDPOINT = 'https://cardano-preprod.blockfrost-m1.dmtr.host/api/v0';
      process.env.CHAIN_API_KEY = 'k';

      resolveChainProvider();

      expect(stderr).not.toHaveBeenCalled();
    });

    it('stays quiet for an endpoint that names no network', () => {
      const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
      process.env.CARDANO_NETWORK = 'preprod';
      process.env.CHAIN_API_ENDPOINT = 'http://127.0.0.1:3000/api/v0';
      process.env.CHAIN_API_KEY = 'k';

      resolveChainProvider();

      expect(stderr).not.toHaveBeenCalled();
    });

    it('stays quiet when no endpoint is set, since the default always matches', () => {
      const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
      process.env.CARDANO_NETWORK = 'preprod';
      process.env.BLOCKFROST_API_KEY = 'k';

      resolveChainProvider();

      expect(stderr).not.toHaveBeenCalled();
    });

    it('stays quiet when CARDANO_NETWORK matches apart from stray whitespace', () => {
      const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
      process.env.CARDANO_NETWORK = 'preprod\r';
      process.env.CHAIN_API_ENDPOINT = 'https://cardano-preprod.example.test/api/v0';
      process.env.CHAIN_API_KEY = 'k';

      expect(resolveChainProvider().network).toBe('Preprod');
      expect(stderr).not.toHaveBeenCalled();
    });
  });

  describe('what getLucid actually hands to Lucid', () => {
    it('reaches Blockfrost with the old key and the old URL, unchanged', async () => {
      process.env.BLOCKFROST_API_KEY = 'old-name-key';

      await getLucid();

      expect(lastCall()).toEqual({
        url: BLOCKFROST_MAINNET,
        projectId: 'old-name-key',
        network: 'Mainnet',
      });
    });

    it('keeps the old per-network URLs for an existing preprod user', async () => {
      process.env.BLOCKFROST_API_KEY = 'old-name-key';
      process.env.CARDANO_NETWORK = 'preprod';

      await getLucid();

      expect(lastCall()).toEqual({
        url: BLOCKFROST_PREPROD,
        projectId: 'old-name-key',
        network: 'Preprod',
      });
    });

    it('reaches a custom endpoint with the new key', async () => {
      process.env.CHAIN_API_KEY = 'demeter-key';
      process.env.CHAIN_API_ENDPOINT = 'https://cardano-mainnet.blockfrost-m1.dmtr.host/api/v0/';

      await getLucid();

      expect(lastCall()).toEqual({
        url: 'https://cardano-mainnet.blockfrost-m1.dmtr.host/api/v0',
        projectId: 'demeter-key',
        network: 'Mainnet',
      });
    });

    it('pairs a custom endpoint with the network CARDANO_NETWORK names', async () => {
      process.env.CHAIN_API_KEY = 'demeter-key';
      process.env.CHAIN_API_ENDPOINT = 'https://cardano-preprod.blockfrost-m1.dmtr.host/api/v0';
      process.env.CARDANO_NETWORK = 'preprod';

      await getLucid();

      expect(lastCall().network).toBe('Preprod');
      expect(lastCall().url).toBe('https://cardano-preprod.blockfrost-m1.dmtr.host/api/v0');
    });

    it('still refuses to build without a key', async () => {
      await expect(getLucid()).rejects.toThrow(/CHAIN_API_KEY \(or BLOCKFROST_API_KEY\)/);
      expect(Lucid).not.toHaveBeenCalled();
    });

    it('names the host and the settings to check when the provider fails', async () => {
      process.env.CHAIN_API_KEY = 'secret-key';
      process.env.CHAIN_API_ENDPOINT = 'https://chain.example.test/api/v0';
      vi.mocked(Lucid).mockRejectedValueOnce(new Error('Cannot convert undefined to a BigInt'));

      const message = await getLucid().then(
        () => '',
        (error: Error) => error.message
      );

      expect(message).toContain('host "chain.example.test"');
      expect(message).toContain('Cannot convert undefined to a BigInt');
      expect(message).toContain('Check CHAIN_API_ENDPOINT, and that CHAIN_API_KEY belongs');
      expect(message).not.toContain('secret-key');
    });

    it('says Blockfrost was used when the provider fails with no endpoint set', async () => {
      process.env.CHAIN_API_KEY = 'some-other-providers-key';
      vi.mocked(Lucid).mockRejectedValueOnce(new Error('fetch failed'));

      await expect(getLucid()).rejects.toThrow(
        /host "cardano-mainnet\.blockfrost\.io".*CHAIN_API_ENDPOINT is unset/
      );
    });

    it('retries after a failed connection rather than caching it', async () => {
      process.env.CHAIN_API_KEY = 'k';
      vi.mocked(Lucid).mockRejectedValueOnce(new Error('fetch failed'));

      await expect(getLucid()).rejects.toThrow();
      await expect(getLucid()).resolves.toBeDefined();
      expect(Lucid).toHaveBeenCalledTimes(2);
    });

    it('memoises, and resetLucid clears it', async () => {
      process.env.BLOCKFROST_API_KEY = 'old-name-key';

      const first = await getLucid();
      const second = await getLucid();

      expect(second).toBe(first);
      expect(Lucid).toHaveBeenCalledTimes(1);

      resetLucid();
      await getLucid();

      expect(Lucid).toHaveBeenCalledTimes(2);
    });
  });
});
