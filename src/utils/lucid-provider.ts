import { Blockfrost, Lucid } from '@lucid-evolution/lucid';
import type { LucidEvolution, Network } from '@lucid-evolution/lucid';

/**
 * Chain access for the write tools, configured under provider-agnostic names.
 *
 * Blockfrost's hosted API shuts down on 31 January 2027. `Blockfrost` from
 * @lucid-evolution/lucid already takes the base URL as its first argument, and
 * several providers serve the same API — Demeter's free tier among them — so
 * nothing but a way to supply that URL stands between this server and any of
 * them. Hence `CHAIN_API_ENDPOINT` and `CHAIN_API_KEY`, which name what the
 * values are rather than who used to sell them.
 *
 * `BLOCKFROST_API_KEY` keeps working. Set neither new variable and the
 * behaviour is what it always was: the per-network Blockfrost hosts below,
 * reached with that key.
 */

let lucidInstance: LucidEvolution | null = null;

/**
 * Read an environment variable, treating blank as absent. Every variable this
 * module reads goes through here, `CARDANO_NETWORK` included.
 *
 * Blank has to mean unset so that an empty `CHAIN_API_KEY=` or
 * `CHAIN_API_ENDPOINT=`, as `.env.example` ships them, falls through to the
 * legacy key and the default host. Surrounding whitespace goes too: a CRLF
 * `.env` leaves a `\r` that would otherwise defeat the `CARDANO_NETWORK` match.
 */
function env(name: string): string | undefined {
  const trimmed = process.env[name]?.trim();
  return trimmed ? trimmed : undefined;
}

export function getLucidNetwork(): Network {
  const network = env('CARDANO_NETWORK') ?? 'mainnet';
  switch (network.toLowerCase()) {
    case 'preprod':
      return 'Preprod';
    case 'preview':
      return 'Preview';
    default:
      return 'Mainnet';
  }
}

function getBlockfrostUrl(network: Network): string {
  switch (network) {
    case 'Preprod':
      return 'https://cardano-preprod.blockfrost.io/api/v0';
    case 'Preview':
      return 'https://cardano-preview.blockfrost.io/api/v0';
    default:
      return 'https://cardano-mainnet.blockfrost.io/api/v0';
  }
}

/**
 * Which network an endpoint names, when it names one unambiguously.
 *
 * Providers put the network in the host — `cardano-preprod.blockfrost.io`, and
 * Demeter's mainnet port is `cardano-mainnet.blockfrost-m1.dmtr.host` — while a
 * self-hosted proxy may put it in the path, so the whole URL is searched for a
 * delimited token. Lookarounds rather than consumed delimiters, so that two
 * adjacent tokens are both seen.
 *
 * Null when no token appears, and null when more than one distinct token does:
 * a URL naming two networks is telling us nothing. Deliberately a guess about
 * the endpoint's name, never about the provider's identity — `blockfrost` is a
 * substring of Demeter's own host, so inferring a vendor from a URL misfires.
 */
export function detectEndpointNetwork(endpoint: string): Network | null {
  const byToken: Record<string, Network> = {
    mainnet: 'Mainnet',
    preprod: 'Preprod',
    preview: 'Preview',
  };

  const found = new Set<Network>();
  for (const match of endpoint
    .toLowerCase()
    .matchAll(/(?<![a-z0-9])(mainnet|preprod|preview)(?![a-z0-9])/g)) {
    found.add(byToken[match[1]]);
  }

  return found.size === 1 ? [...found][0] : null;
}

/**
 * The base URL to reach, and whether the environment chose it.
 *
 * Trailing slashes are dropped: a base URL is routinely pasted with one, and
 * the tool paths underneath it all start with `/`.
 */
export function resolveChainEndpoint(network: Network): { url: string; fromEnv: boolean } {
  const configured = env('CHAIN_API_ENDPOINT');
  if (!configured) {
    return { url: getBlockfrostUrl(network), fromEnv: false };
  }
  return { url: configured.replace(/\/+$/, ''), fromEnv: true };
}

/** Host only — some providers carry the key in the endpoint's path or query. */
function describeEndpoint(endpoint: string): string {
  try {
    return `host "${new URL(endpoint).host}"`;
  } catch {
    return 'value';
  }
}

/**
 * Say so when the endpoint and `CARDANO_NETWORK` disagree.
 *
 * Lucid needs the network for address and era handling whoever serves the
 * chain, so the two are configured separately and setting one without the other
 * is the commonest way to half-migrate. Named up front, it is a one-line fix;
 * found later it is a 403, or worse, mainnet addresses built against preprod
 * data.
 *
 * A warning rather than a refusal, for the same reason `normalizeIndexerUrl`
 * warns: the network is inferred from the endpoint's *name*, which a private or
 * tunnelled host may get wrong, and failing shut on a guess would defeat the
 * point of accepting arbitrary endpoints.
 */
function warnOnNetworkMismatch(endpoint: string, network: Network): void {
  const detected = detectEndpointNetwork(endpoint);
  if (!detected || detected === network) return;

  const configured = env('CARDANO_NETWORK');
  const says = configured
    ? `CARDANO_NETWORK is "${configured}"`
    : 'CARDANO_NETWORK is unset, so mainnet';

  process.stderr.write(
    `Indigo MCP: CHAIN_API_ENDPOINT ${describeEndpoint(endpoint)} looks like the ` +
      `${detected} network, but ${says}. Building transactions for ${network} anyway — ` +
      'set both to the same network, or the chain queries behind every write tool ' +
      'will run against the wrong one.\n'
  );
}

export interface ChainProvider {
  /** Base URL of the Blockfrost-compatible API, without a trailing slash. */
  url: string;
  apiKey: string;
  network: Network;
  /** Whether `CHAIN_API_ENDPOINT` supplied the URL. */
  endpointFromEnv: boolean;
}

/**
 * Resolve the provider from the environment. `CHAIN_API_KEY` wins when set,
 * `BLOCKFROST_API_KEY` is the fallback, and the error names both so that
 * whichever one somebody has already set, they are not sent looking for it.
 */
export function resolveChainProvider(): ChainProvider {
  const apiKey = env('CHAIN_API_KEY') ?? env('BLOCKFROST_API_KEY');
  if (!apiKey) {
    throw new Error(
      'CHAIN_API_KEY (or BLOCKFROST_API_KEY) is required for transactions and on-chain reads'
    );
  }

  const network = getLucidNetwork();
  const { url, fromEnv } = resolveChainEndpoint(network);

  if (fromEnv) {
    warnOnNetworkMismatch(url, network);
  }

  return {
    url,
    apiKey,
    network,
    endpointFromEnv: fromEnv,
  };
}

/**
 * Connect, fetching protocol parameters on the way. A wrong key, a dead host or
 * a key sent to the wrong provider all fail here, as whatever the parse broke
 * on (`Cannot convert undefined to a BigInt`, `fetch failed`), so the error is
 * restated with the host and the settings to check. Nothing is cached on
 * failure, so the next call retries.
 */
export async function getLucid(): Promise<LucidEvolution> {
  if (lucidInstance) return lucidInstance;

  const { url, apiKey, network, endpointFromEnv } = resolveChainProvider();

  try {
    lucidInstance = await Lucid(new Blockfrost(url, apiKey), network);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    const advice = endpointFromEnv
      ? 'Check CHAIN_API_ENDPOINT, and that CHAIN_API_KEY belongs to that provider.'
      : "CHAIN_API_ENDPOINT is unset, so Blockfrost's host was used: set it to your " +
        "provider's base URL, or check the key.";
    throw new Error(`Chain API at ${describeEndpoint(url)} failed (${reason}). ${advice}`);
  }
  return lucidInstance;
}

export function resetLucid(): void {
  lucidInstance = null;
}
