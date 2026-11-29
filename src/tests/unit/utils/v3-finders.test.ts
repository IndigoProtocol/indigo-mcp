import { vi, describe, it, expect, beforeEach } from 'vitest';
import type { LucidEvolution, OutRef } from '@lucid-evolution/lucid';
import type { SystemParams } from '@indigo-labs/indigo-sdk';

const indexerGet = vi.hoisted(() => vi.fn());

vi.mock('../../../utils/indexer-client.js', () => ({
  getIndexerClient: () => ({ get: indexerGet }),
}));

// Keep the SDK (and its libsodium/WASM dependencies) out of a unit test. The
// stand-in datum is JSON: `{"iasset":"iUSD"}` parses to a ROB datum for iUSD.
vi.mock('@indigo-labs/indigo-sdk', () => ({
  findInterestOracle: vi.fn(),
  getInlineDatumOrThrow: (utxo: { datum?: string | null }) => {
    if (!utxo.datum) throw new Error('no inline datum');
    return utxo.datum;
  },
  parseRobDatumOrThrow: (datum: string) => {
    const parsed = JSON.parse(datum) as { iasset: string };
    return { iasset: new TextEncoder().encode(parsed.iasset) };
  },
}));

vi.mock('@indigo-labs/cardano-offchain-common', () => ({
  adaAssetClass: {},
  assetClassToUnit: vi.fn(),
}));

import { findAllRobs } from '../../../utils/v3-finders.js';

const ROB_HASH = 'd5c1360584a962b43f6acd8a511e23d28896deb9c45a218db3bc857c';
// The ROB script on its own, and the same script with an owner's staking
// credential — where most live positions actually sit.
const ROB_ENTERPRISE = 'addr1w82uzds9sj5k9dpldtxc55g7y0fg39k7h8z95gvdkw7g2lq2jd78t';
const ROB_STAKED =
  'addr1z82uzds9sj5k9dpldtxc55g7y0fg39k7h8z95gvdkw7g2lzczz3kqut2a3xckqxaf5g2qfr44drcu3twgmk4lrchqg5sanecct';
const OTHER_SCRIPT = 'addr1wyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg5rsc9l';

const params = { validatorHashes: { robHash: ROB_HASH } } as unknown as SystemParams;

const entry = (iasset: string, outputHash: string, outputIndex = 0) => ({
  iasset,
  outputHash,
  outputIndex,
});

const utxo = (txHash: string, address: string, datum: string | null, outputIndex = 0) => ({
  txHash,
  outputIndex,
  address,
  assets: {},
  datum,
});

const rob = (iasset: string) => JSON.stringify({ iasset });

function lucidReturning(utxos: ReturnType<typeof utxo>[]) {
  const utxosByOutRef = vi.fn((orefs: OutRef[]) =>
    Promise.resolve(
      utxos.filter((u) =>
        orefs.some((o) => o.txHash === u.txHash && o.outputIndex === u.outputIndex)
      )
    )
  );
  return { lucid: { utxosByOutRef } as unknown as LucidEvolution, utxosByOutRef };
}

describe('findAllRobs', () => {
  beforeEach(() => {
    indexerGet.mockReset();
  });

  it('finds positions at the staked ROB addresses, not only the enterprise one', async () => {
    indexerGet.mockResolvedValue({
      data: [entry('iUSD', 'aa'), entry('iUSD', 'bb'), entry('iBTC', 'cc')],
    });
    const { lucid, utxosByOutRef } = lucidReturning([
      utxo('aa', ROB_ENTERPRISE, rob('iUSD')),
      utxo('bb', ROB_STAKED, rob('iUSD')),
      utxo('cc', ROB_STAKED, rob('iBTC')),
    ]);

    const result = await findAllRobs(lucid, params, 'iUSD');

    expect(indexerGet).toHaveBeenCalledWith('/v3/order-book');
    // Only the requested iAsset's entries are fetched from the provider.
    expect(utxosByOutRef).toHaveBeenCalledWith([
      { txHash: 'aa', outputIndex: 0 },
      { txHash: 'bb', outputIndex: 0 },
    ]);
    expect(result.map(([u]) => u.txHash)).toEqual(['aa', 'bb']);
  });

  it('drops an entry the provider no longer returns (already spent)', async () => {
    indexerGet.mockResolvedValue({ data: [entry('iUSD', 'aa'), entry('iUSD', 'spent')] });
    const { lucid } = lucidReturning([utxo('aa', ROB_STAKED, rob('iUSD'))]);

    const result = await findAllRobs(lucid, params, 'iUSD');

    expect(result.map(([u]) => u.txHash)).toEqual(['aa']);
  });

  it('does not trust the indexer about what a UTxO is', async () => {
    indexerGet.mockResolvedValue({
      data: [
        entry('iUSD', 'good'),
        entry('iUSD', 'not-rob-script'),
        entry('iUSD', 'other-iasset'),
        entry('iUSD', 'no-datum'),
        entry('iUSD', 'bad-datum'),
      ],
    });
    const { lucid } = lucidReturning([
      utxo('good', ROB_STAKED, rob('iUSD')),
      utxo('not-rob-script', OTHER_SCRIPT, rob('iUSD')),
      utxo('other-iasset', ROB_STAKED, rob('iBTC')),
      utxo('no-datum', ROB_STAKED, null),
      utxo('bad-datum', ROB_STAKED, 'not json'),
    ]);

    const result = await findAllRobs(lucid, params, 'iUSD');

    expect(result.map(([u]) => u.txHash)).toEqual(['good']);
  });

  it('returns nothing, without querying the provider, when the iAsset has no entries', async () => {
    indexerGet.mockResolvedValue({ data: [entry('iBTC', 'cc')] });
    const { lucid, utxosByOutRef } = lucidReturning([]);

    expect(await findAllRobs(lucid, params, 'iUSD')).toEqual([]);
    expect(utxosByOutRef).not.toHaveBeenCalled();
  });

  it('ignores malformed indexer entries', async () => {
    indexerGet.mockResolvedValue({
      data: [{ iasset: 'iUSD' }, { iasset: 'iUSD', outputHash: 'aa', outputIndex: '0' }],
    });
    const { lucid, utxosByOutRef } = lucidReturning([]);

    expect(await findAllRobs(lucid, params, 'iUSD')).toEqual([]);
    expect(utxosByOutRef).not.toHaveBeenCalled();
  });

  it('fails loudly when the indexer response is not a list', async () => {
    indexerGet.mockResolvedValue({ data: { error: 'maintenance' } });
    const { lucid } = lucidReturning([]);

    await expect(findAllRobs(lucid, params, 'iUSD')).rejects.toThrow(
      'Unexpected order-book response from the indexer'
    );
  });
});
