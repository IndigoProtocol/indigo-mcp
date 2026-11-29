import type { LucidEvolution, OutRef, UTxO } from '@lucid-evolution/lucid';
import { fromText, paymentCredentialOf, toHex } from '@lucid-evolution/lucid';
import type { SystemParams, CollateralAssetOutput, RobDatum } from '@indigo-labs/indigo-sdk';
import {
  getInlineDatumOrThrow,
  parseRobDatumOrThrow,
  findInterestOracle,
} from '@indigo-labs/indigo-sdk';
import type { AssetClass } from '@indigo-labs/cardano-offchain-common';
import { adaAssetClass, assetClassToUnit } from '@indigo-labs/cardano-offchain-common';
import { getIndexerClient } from './indexer-client.js';

/**
 * v3 on-chain finder helpers.
 *
 * In Indigo v3 the price and interest oracle references no longer live on the
 * iAsset datum — they sit on the per-collateral-asset datum, and prices may be
 * served by Pyth (see `utils/pyth.ts`). The protocol's transaction builders also take {@link OutRef}s
 * rather than full UTxOs. These helpers mirror the canonical query patterns used
 * by the indigo-sdk-v3 acceptance tests.
 */

/** The ADA collateral asset class, the default collateral for legacy tools. */
export const ADA_COLLATERAL: AssetClass = adaAssetClass;

export function toOutRef(utxo: UTxO): OutRef {
  return { txHash: utxo.txHash, outputIndex: utxo.outputIndex };
}

/**
 * Resolve the interest oracle OutRef for a collateral asset. The interest oracle
 * NFT is referenced by the collateral-asset datum.
 */
export async function findInterestOracleOref(
  lucid: LucidEvolution,
  collateralAsset: CollateralAssetOutput
): Promise<OutRef> {
  return findInterestOracle(lucid, collateralAsset.datum.interestOracleNft);
}

/**
 * Resolve the price oracle OutRef for a collateral asset.
 * - `OracleNft`: returns the oracle UTxO's OutRef.
 * - `Delisted`: throws — the asset cannot be used as collateral.
 * - Pyth (`DeferredValidation`): returns `undefined` — the price comes from a
 *   signed Pyth message instead. Use {@link resolvePriceSource} from
 *   `utils/pyth.ts`, which handles both cases.
 */
export async function findPriceOracleOref(
  lucid: LucidEvolution,
  collateralAsset: CollateralAssetOutput
): Promise<OutRef | undefined> {
  const priceInfo = collateralAsset.datum.priceInfo;
  if ('OracleNft' in priceInfo) {
    const utxo = await lucid.utxoByUnit(assetClassToUnit(priceInfo.OracleNft));
    return toOutRef(utxo);
  }
  if ('Delisted' in priceInfo) {
    throw new Error('Collateral asset is delisted; cannot perform this operation');
  }
  // DeferredValidation → Pyth-priced asset.
  return undefined;
}

/**
 * Find all open ROB position UTxOs for a given iAsset, paired with their parsed
 * datums.
 *
 * The positions cannot be found by scanning one address. A ROB position sits at
 * the ROB script with the *owner's* staking credential, so the positions are
 * spread over as many addresses as there are owners, and they carry no auth
 * token to query by. Scanning the enterprise script address finds only the few
 * positions opened without a staking credential.
 *
 * So the indexer's order book says where to look, and the chain says what is
 * there: every listed UTxO is fetched from the provider (which drops spent
 * outputs) and kept only if it sits at the ROB script and its datum parses as a
 * ROB position for this iAsset. A stale or wrong indexer entry is skipped, never
 * passed to the transaction builder.
 */
export async function findAllRobs(
  lucid: LucidEvolution,
  params: SystemParams,
  assetName: string
): Promise<[UTxO, RobDatum][]> {
  const response = await getIndexerClient().get('/v3/order-book');
  if (!Array.isArray(response.data)) {
    throw new Error('Unexpected order-book response from the indexer');
  }
  const entries = response.data as Array<{
    iasset?: unknown;
    outputHash?: unknown;
    outputIndex?: unknown;
  }>;

  const orefs: OutRef[] = [];
  for (const entry of entries) {
    if (
      entry.iasset === assetName &&
      typeof entry.outputHash === 'string' &&
      typeof entry.outputIndex === 'number'
    ) {
      orefs.push({ txHash: entry.outputHash, outputIndex: entry.outputIndex });
    }
  }
  if (orefs.length === 0) return [];

  const utxos = await lucid.utxosByOutRef(orefs);
  const wantHex = fromText(assetName);
  const result: [UTxO, RobDatum][] = [];
  for (const utxo of utxos) {
    try {
      if (paymentCredentialOf(utxo.address).hash !== params.validatorHashes.robHash) continue;
      const datum = parseRobDatumOrThrow(getInlineDatumOrThrow(utxo));
      if (toHex(datum.iasset) === wantHex) {
        result.push([utxo, datum]);
      }
    } catch {
      // Skip anything the indexer listed that is not a ROB position on-chain.
    }
  }
  return result;
}
