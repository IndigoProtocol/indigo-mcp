import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { fromText, toHex } from '@lucid-evolution/lucid';
import type { LucidEvolution, UTxO } from '@lucid-evolution/lucid';
import type { StableswapPoolContent } from '@indigo-labs/indigo-sdk';
import {
  createStableswapOrder,
  cancelStableswapOrder,
  findAllStableswapPools,
} from '@indigo-labs/indigo-sdk';
import { getLucid } from '../utils/lucid-provider.js';
import { buildUnsignedTx } from '../utils/tx-builder.js';
import { getSystemParams } from '../utils/sdk-config.js';
import { AssetParam } from '../utils/validators.js';

export type StableswapPool = { utxo: UTxO; datum: StableswapPoolContent };

const CollateralParam = z
  .string()
  .optional()
  .describe(
    "Collateral asset of the pool: its token name (e.g. USDA), '<policyId>.<assetNameHex>', or ADA. " +
      'Optional when the iAsset has a single stableswap pool, which is then used.'
  );

// CIP-67 puts a 4-byte asset-class label in front of a token name. USDM's
// on-chain name is `0014df10` followed by "USDM"; callers know it as USDM.
const CIP67_LABEL = /^0[0-9a-f]{6}0/;

/** The collateral asset of a pool, in the forms a caller can name it by. */
function collateralOf(datum: StableswapPoolContent): {
  unit: string;
  name: string;
  policyId?: string;
  assetNameHex?: string;
} {
  const policyId = toHex(datum.collateralAsset.currencySymbol);
  const assetNameHex = toHex(datum.collateralAsset.tokenName);
  if (policyId === '') return { unit: 'lovelace', name: 'ADA' };
  const readable = CIP67_LABEL.test(assetNameHex) ? assetNameHex.slice(8) : assetNameHex;
  return {
    unit: `${policyId}.${assetNameHex}`,
    name: Buffer.from(readable, 'hex').toString('utf8'),
    policyId,
    assetNameHex,
  };
}

function poolLabel(pool: StableswapPool): string {
  const iasset = Buffer.from(pool.datum.iasset).toString('utf8');
  return `${iasset} / ${collateralOf(pool.datum).name}`;
}

function matchesCollateral(pool: StableswapPool, wanted: string): boolean {
  const collateral = collateralOf(pool.datum);
  const value = wanted.trim().toLowerCase();
  if (value === 'ada' || value === 'lovelace') return collateral.unit === 'lovelace';
  return (
    collateral.unit === value ||
    collateral.unit.replace('.', '') === value ||
    collateral.name.toLowerCase() === value
  );
}

/**
 * Pick the stableswap pool for an iAsset from the pools found on-chain.
 *
 * A pool is identified by its (iAsset, collateral) pair, and the collateral is
 * a stablecoin, not ADA. With one pool for the iAsset the collateral can be
 * left out; with several it has to be named.
 */
export function selectStableswapPool(
  pools: StableswapPool[],
  asset: string,
  collateralAsset?: string
): StableswapPool {
  const assetHex = fromText(asset);
  const forAsset = pools.filter((pool) => toHex(pool.datum.iasset) === assetHex);

  if (forAsset.length === 0) {
    const existing = pools.length
      ? `Pools exist for: ${pools.map(poolLabel).join(', ')}.`
      : 'No stableswap pools were found on-chain.';
    throw new Error(`No stableswap pool exists for ${asset}. ${existing}`);
  }

  const available = forAsset.map((pool) => collateralOf(pool.datum).name).join(', ');

  if (collateralAsset === undefined) {
    if (forAsset.length === 1) return forAsset[0];
    throw new Error(
      `${asset} has ${forAsset.length} stableswap pools. Pass collateralAsset as one of: ${available}.`
    );
  }

  const matching = forAsset.filter((pool) => matchesCollateral(pool, collateralAsset));
  if (matching.length === 1) return matching[0];
  if (matching.length === 0) {
    throw new Error(
      `No ${asset} stableswap pool uses collateral "${collateralAsset}". Available: ${available}.`
    );
  }
  throw new Error(
    `"${collateralAsset}" matches ${matching.length} ${asset} stableswap pools. ` +
      "Pass collateralAsset as '<policyId>.<assetNameHex>' instead."
  );
}

const ratio = (r: { numerator: bigint; denominator: bigint }) => ({
  numerator: r.numerator.toString(),
  denominator: r.denominator.toString(),
});

/**
 * A pool in JSON-safe form. The datum holds bigints and byte arrays, which
 * `JSON.stringify` cannot serialise (bigint) or renders as index maps (bytes).
 */
export function describeStableswapPool(pool: StableswapPool) {
  const { datum, utxo } = pool;
  return {
    txHash: utxo.txHash,
    outputIndex: utxo.outputIndex,
    datum: {
      iasset: Buffer.from(datum.iasset).toString('utf8'),
      collateralAsset: collateralOf(datum),
      collateralToIassetRatio: ratio(datum.collateralToIassetRatio),
      mintingFeeRatio: ratio(datum.mintingFeeRatio),
      redemptionFeeRatio: ratio(datum.redemptionFeeRatio),
      mintingEnabled: datum.mintingEnabled,
      redemptionEnabled: datum.redemptionEnabled,
      feeManager: datum.feeManager ? toHex(datum.feeManager) : null,
      minMintOrderAmount: datum.minMintOrderAmount.toString(),
      minRedemptionOrderAmount: datum.minRedemptionOrderAmount.toString(),
      stableswapValHash: toHex(datum.stableswapValHash),
    },
  };
}

/**
 * Find the stableswap pool for an iAsset.
 *
 * Pools do not sit at the stableswap validator: that address holds the
 * *orders*. A pool is a UTxO at the CDP script that carries the CDP token and
 * a stableswap pool datum, which is where the SDK's finder looks.
 */
async function findPool(
  lucid: LucidEvolution,
  asset: string,
  collateralAsset?: string
): Promise<StableswapPool> {
  const params = await getSystemParams();
  const pools = await findAllStableswapPools(lucid, params);
  return selectStableswapPool(pools, asset, collateralAsset);
}

export function registerStableswapTools(server: McpServer): void {
  server.tool(
    'get_stableswap_pool',
    'Find the stableswap pool for an iAsset and return its state: collateral asset, exchange ratio, fees, whether minting and redemption are enabled, and minimum order amounts',
    {
      asset: AssetParam.describe('iAsset name, e.g. iUSD'),
      collateralAsset: CollateralParam,
    },
    async ({ asset, collateralAsset }) => {
      try {
        const lucid = await getLucid();
        const pool = await findPool(lucid, asset, collateralAsset);

        return {
          content: [
            { type: 'text' as const, text: JSON.stringify(describeStableswapPool(pool), null, 2) },
          ],
        };
      } catch (error) {
        return {
          content: [
            {
              type: 'text' as const,
              text: `Error fetching stableswap pool: ${error instanceof Error ? error.message : String(error)}`,
            },
          ],
          isError: true,
        };
      }
    }
  );

  server.tool(
    'create_stableswap_order',
    'Submit a stableswap order: swap the pool collateral for iAsset (minting=true) or iAsset for the pool collateral (minting=false). Returns an unsigned transaction (CBOR hex) for client-side signing. See get_stableswap_pool for the collateral asset and minimum order amounts.',
    {
      address: z.string().describe('User Cardano bech32 address'),
      asset: AssetParam.describe('iAsset name, e.g. iUSD'),
      amount: z
        .string()
        .describe(
          'Amount to swap in the smallest unit of the asset being paid in: the collateral when minting, the iAsset when redeeming'
        ),
      minting: z
        .boolean()
        .describe(
          'true = collateral → iAsset (mint direction); false = iAsset → collateral (redeem direction)'
        ),
      collateralAsset: CollateralParam,
    },
    async ({ address, asset, amount, minting, collateralAsset }) => {
      try {
        const result = await buildUnsignedTx(
          address,
          async (lucid) => {
            const params = await getSystemParams();
            const pool = await findPool(lucid, asset, collateralAsset);

            if (minting && !pool.datum.mintingEnabled) {
              throw new Error(`Minting is currently disabled for the ${poolLabel(pool)} pool`);
            }
            if (!minting && !pool.datum.redemptionEnabled) {
              throw new Error(`Redemption is currently disabled for the ${poolLabel(pool)} pool`);
            }

            return createStableswapOrder(
              asset,
              pool.datum.collateralAsset,
              BigInt(amount),
              minting,
              pool.datum,
              params,
              lucid
            );
          },
          {
            type: 'create_stableswap_order',
            description: `${minting ? 'Mint' : 'Redeem'} ${asset} stableswap order for ${amount} units`,
            inputs: {
              address,
              asset,
              amount,
              minting: String(minting),
              ...(collateralAsset ? { collateralAsset } : {}),
            },
          }
        );

        return {
          content: [{ type: 'text' as const, text: JSON.stringify(result, null, 2) }],
        };
      } catch (error) {
        return {
          content: [
            {
              type: 'text' as const,
              text: `Error building create_stableswap_order transaction: ${error instanceof Error ? error.message : String(error)}`,
            },
          ],
          isError: true,
        };
      }
    }
  );

  server.tool(
    'cancel_stableswap_order',
    'Cancel an outstanding stableswap order and reclaim funds. Returns an unsigned transaction (CBOR hex) for client-side signing.',
    {
      address: z.string().describe('User Cardano bech32 address'),
      orderTxHash: z.string().describe('Transaction hash of the stableswap order UTxO'),
      orderOutputIndex: z.number().describe('Output index of the stableswap order UTxO'),
    },
    async ({ address, orderTxHash, orderOutputIndex }) => {
      try {
        const result = await buildUnsignedTx(
          address,
          async (lucid) => {
            const params = await getSystemParams();
            const stableswapOrderOref = { txHash: orderTxHash, outputIndex: orderOutputIndex };
            return cancelStableswapOrder(stableswapOrderOref, params, lucid);
          },
          {
            type: 'cancel_stableswap_order',
            description: `Cancel stableswap order ${orderTxHash}#${orderOutputIndex}`,
            inputs: {
              address,
              orderTxHash,
              orderOutputIndex: String(orderOutputIndex),
            },
          }
        );

        return {
          content: [{ type: 'text' as const, text: JSON.stringify(result, null, 2) }],
        };
      } catch (error) {
        return {
          content: [
            {
              type: 'text' as const,
              text: `Error building cancel_stableswap_order transaction: ${error instanceof Error ? error.message : String(error)}`,
            },
          ],
          isError: true,
        };
      }
    }
  );
}
