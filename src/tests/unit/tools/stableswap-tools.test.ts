import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { vi, describe, it, expect, beforeEach } from 'vitest';

// Keep the SDK (and its libsodium/WASM dependencies) out of a unit test.
vi.mock('@indigo-labs/indigo-sdk', () => ({
  findAllStableswapPools: vi.fn(),
  createStableswapOrder: vi.fn(() => Promise.resolve('tx-builder')),
  cancelStableswapOrder: vi.fn(() => Promise.resolve('tx-builder')),
}));

vi.mock('../../../utils/lucid-provider.js', () => ({
  getLucid: vi.fn(() => Promise.resolve({ lucid: true })),
}));

vi.mock('../../../utils/sdk-config.js', () => ({
  getSystemParams: vi.fn(() => Promise.resolve({ params: true })),
}));

// Run the tool's build closure the way the real buildUnsignedTx does.
vi.mock('../../../utils/tx-builder.js', () => ({
  buildUnsignedTx: vi.fn(
    async (
      _address: string,
      buildFn: (lucid: unknown, ctx: object) => Promise<unknown>,
      summary: Record<string, unknown>
    ) => {
      await buildFn({ lucid: true }, {});
      return { unsignedTx: 'cbor', txHash: 'hash', fee: '0', summary };
    }
  ),
}));

import * as sdk from '@indigo-labs/indigo-sdk';
import {
  describeStableswapPool,
  registerStableswapTools,
  selectStableswapPool,
  type StableswapPool,
} from '../../../tools/stableswap-tools.js';

const bytes = (hex: string) => Uint8Array.from(Buffer.from(hex, 'hex'));
const text = (s: string) => new TextEncoder().encode(s);

// The four iUSD pools live on mainnet in November 2026. USDM's on-chain name
// carries the CIP-67 label `0014df10`; USDA has minting switched off.
const USDA_POLICY = 'fe7c786ab321f41c654ef6c1af7b3250a613c24e4213e0425a7ae456';
const USDM_POLICY = 'c48cbb3d5e57ed56e276bc45f99ab39abe94e6cd7ac39fb402da47ad';
const USDM_NAME_HEX = '0014df105553444d';

function pool(
  iasset: string,
  policy: string,
  tokenName: Uint8Array,
  txHash: string,
  overrides: Partial<StableswapPool['datum']> = {}
): StableswapPool {
  return {
    utxo: { txHash, outputIndex: 0, address: 'addr', assets: {} },
    datum: {
      iasset: text(iasset),
      collateralAsset: { currencySymbol: bytes(policy), tokenName },
      collateralToIassetRatio: { numerator: 1n, denominator: 1n },
      mintingFeeRatio: { numerator: 1n, denominator: 1000n },
      redemptionFeeRatio: { numerator: 5n, denominator: 1000n },
      mintingEnabled: true,
      redemptionEnabled: true,
      feeManager: null,
      minMintOrderAmount: 10000n,
      minRedemptionOrderAmount: 10000n,
      stableswapValHash: bytes('c0'.repeat(28)),
      ...overrides,
    },
  } as unknown as StableswapPool;
}

const usda = pool('iUSD', USDA_POLICY, text('USDA'), 'usda-pool', { mintingEnabled: false });
const usdm = pool('iUSD', USDM_POLICY, bytes(USDM_NAME_HEX), 'usdm-pool');
const usdcx = pool('iUSD', '1f'.repeat(28), text('USDCx'), 'usdcx-pool');
const mainnetPools = [usda, usdm, usdcx];

describe('selectStableswapPool', () => {
  it('uses the only pool of an iAsset when no collateral is named', () => {
    expect(selectStableswapPool([usda], 'iUSD')).toBe(usda);
  });

  it('asks for the collateral when the iAsset has several pools', () => {
    expect(() => selectStableswapPool(mainnetPools, 'iUSD')).toThrow(
      'iUSD has 3 stableswap pools. Pass collateralAsset as one of: USDA, USDM, USDCx.'
    );
  });

  it('matches the collateral by token name, ignoring case', () => {
    expect(selectStableswapPool(mainnetPools, 'iUSD', 'USDA')).toBe(usda);
    expect(selectStableswapPool(mainnetPools, 'iUSD', 'usdcx')).toBe(usdcx);
  });

  it('matches a CIP-67 labelled token by its readable name', () => {
    expect(selectStableswapPool(mainnetPools, 'iUSD', 'USDM')).toBe(usdm);
  });

  it('matches the collateral by unit, with or without the dot', () => {
    expect(selectStableswapPool(mainnetPools, 'iUSD', `${USDM_POLICY}.${USDM_NAME_HEX}`)).toBe(
      usdm
    );
    expect(selectStableswapPool(mainnetPools, 'iUSD', `${USDM_POLICY}${USDM_NAME_HEX}`)).toBe(usdm);
  });

  it('does not fall back to ADA: stableswap collateral is a stablecoin', () => {
    expect(() => selectStableswapPool(mainnetPools, 'iUSD', 'ADA')).toThrow(
      'No iUSD stableswap pool uses collateral "ADA". Available: USDA, USDM, USDCx.'
    );
  });

  it('says which pools exist when the iAsset has none', () => {
    expect(() => selectStableswapPool(mainnetPools, 'iBTC')).toThrow(
      'No stableswap pool exists for iBTC. Pools exist for: iUSD / USDA, iUSD / USDM, iUSD / USDCx.'
    );
  });

  it('says so when no pool exists at all', () => {
    expect(() => selectStableswapPool([], 'iUSD')).toThrow(
      'No stableswap pool exists for iUSD. No stableswap pools were found on-chain.'
    );
  });

  it('refuses a name shared by two pools and asks for the unit', () => {
    const lookalike = pool('iUSD', 'ab'.repeat(28), text('USDA'), 'other-usda-pool');
    expect(() => selectStableswapPool([usda, lookalike], 'iUSD', 'USDA')).toThrow(
      /matches 2 iUSD stableswap pools/
    );
  });
});

describe('describeStableswapPool', () => {
  it('produces JSON-safe output from a datum of bigints and byte arrays', () => {
    const described = JSON.parse(JSON.stringify(describeStableswapPool(usdm)));

    expect(described).toMatchObject({
      txHash: 'usdm-pool',
      outputIndex: 0,
      datum: {
        iasset: 'iUSD',
        collateralAsset: {
          unit: `${USDM_POLICY}.${USDM_NAME_HEX}`,
          name: 'USDM',
          policyId: USDM_POLICY,
          assetNameHex: USDM_NAME_HEX,
        },
        collateralToIassetRatio: { numerator: '1', denominator: '1' },
        mintingFeeRatio: { numerator: '1', denominator: '1000' },
        mintingEnabled: true,
        redemptionEnabled: true,
        feeManager: null,
        minMintOrderAmount: '10000',
        minRedemptionOrderAmount: '10000',
      },
    });
  });
});

describe('stableswap tools', () => {
  let tools: Map<string, (args: Record<string, unknown>) => Promise<any>>;
  const findAll = vi.mocked(sdk.findAllStableswapPools as (...args: unknown[]) => unknown);
  const createOrder = vi.mocked(sdk.createStableswapOrder as (...args: unknown[]) => unknown);

  beforeEach(() => {
    vi.clearAllMocks();
    findAll.mockResolvedValue(mainnetPools);
    tools = new Map();
    const server = {
      tool: (name: string, _desc: string, _schema: unknown, handler: never) => {
        tools.set(name, handler);
      },
    } as unknown as McpServer;
    registerStableswapTools(server);
  });

  it('get_stableswap_pool looks pools up through the SDK finder', async () => {
    const result = await tools.get('get_stableswap_pool')!({
      asset: 'iUSD',
      collateralAsset: 'USDA',
    });

    expect(findAll).toHaveBeenCalledWith({ lucid: true }, { params: true });
    expect(result.isError).toBeUndefined();
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed.txHash).toBe('usda-pool');
    expect(parsed.datum.collateralAsset.name).toBe('USDA');
    expect(parsed.datum.mintingEnabled).toBe(false);
  });

  it('get_stableswap_pool reports the available collaterals instead of guessing', async () => {
    const result = await tools.get('get_stableswap_pool')!({ asset: 'iUSD' });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('Pass collateralAsset as one of: USDA, USDM, USDCx.');
  });

  it('create_stableswap_order passes the pool collateral and datum to the SDK', async () => {
    const result = await tools.get('create_stableswap_order')!({
      address: 'addr1test',
      asset: 'iUSD',
      amount: '5000000',
      minting: true,
      collateralAsset: 'USDM',
    });

    expect(result.isError).toBeUndefined();
    expect(createOrder).toHaveBeenCalledWith(
      'iUSD',
      usdm.datum.collateralAsset,
      5000000n,
      true,
      usdm.datum,
      { params: true },
      { lucid: true }
    );
  });

  it('create_stableswap_order refuses to mint against a pool with minting disabled', async () => {
    const result = await tools.get('create_stableswap_order')!({
      address: 'addr1test',
      asset: 'iUSD',
      amount: '5000000',
      minting: true,
      collateralAsset: 'USDA',
    });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain(
      'Minting is currently disabled for the iUSD / USDA pool'
    );
    expect(createOrder).not.toHaveBeenCalled();
  });

  it('create_stableswap_order still redeems against that pool', async () => {
    const result = await tools.get('create_stableswap_order')!({
      address: 'addr1test',
      asset: 'iUSD',
      amount: '5000000',
      minting: false,
      collateralAsset: 'USDA',
    });

    expect(result.isError).toBeUndefined();
    expect(createOrder).toHaveBeenCalledWith(
      'iUSD',
      usda.datum.collateralAsset,
      5000000n,
      false,
      usda.datum,
      { params: true },
      { lucid: true }
    );
  });
});
