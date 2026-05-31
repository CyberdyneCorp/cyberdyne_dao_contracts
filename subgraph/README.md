# Cyberdyne DAO subgraph

Graph Protocol subgraph indexing the Cyberdyne plugins. One subgraph per deployed DAO. The committed manifest is `subgraph.template.yaml`; the build-ready `subgraph.yaml` is **generated** per network by `npm run prepare:manifest -- <network>` (see Deploy below). See also the data-architecture decision in [`../docs/DATA_ARCHITECTURE.md`](../docs/DATA_ARCHITECTURE.md).

## What it indexes

| Source | Entities |
|---|---|
| `PayrollPlugin` | `Dao`, `PayrollPlugin`, `PayrollRecipient`, `RecipientAmountChange`, `PayrollPayout`, `PayrollPayoutItem` |
| `UniswapV4Plugin` | `Swap`, `RouterMigration`, `TokenAllowlistEntry` |
| `AaveLendingPlugin` | `LendingAction` (SUPPLY/WITHDRAW/BORROW/REPAY), `AdapterMigration`, `AssetAllowlistEntry` |

Full schema in [`schema.graphql`](./schema.graphql). Event-to-entity mapping in [`../docs/EVENTS.md`](../docs/EVENTS.md).

## Deploy

### Prereqs

```bash
cd subgraph/
npm install
```

### 1. Render the manifest for a network

`subgraph.yaml` is **generated** (gitignored) from `subgraph.template.yaml` +
`config/<network>.json`. One config per chain:

| Config | Graph network | chainId |
|---|---|---|
| `config/mainnet.json` | `mainnet` | 1 |
| `config/base.json` | `base` | 8453 |
| `config/arbitrum.json` | `arbitrum-one` | 42161 |
| `config/sepolia.json` | `sepolia` | 11155111 |
| `config/base-sepolia.json` | `base-sepolia` | 84532 |

After `just deploy-cyberdyne-dao --broadcast` writes `deployments/<chainId>-<ts>.json`,
just render — plugin addresses are **auto-merged from the latest manifest** for
that chain:

```bash
npm run prepare:manifest -- base        # → subgraph.yaml for Base (auto-fills addresses)
npm run prepare:manifest -- arbitrum    # arbitrum-one
npm run prepare:manifest -- mainnet
```

Set `startBlock` in `config/<network>.json` to the DAO **install block** (the
deploy tx). If no deployment manifest exists yet you can hardcode addresses
under `"plugins"` in the config; otherwise `prepare` fails loudly rather than
shipping a half-filled manifest. (This replaces the old hand-`sed` recipe.)

### 2. Build

```bash
npm run prepare:abis     # copies ABIs from ../frontend-abi/ into ./abis/
npm run prepare:manifest -- base  # render subgraph.yaml for the target network
npm run codegen          # generates types for AssemblyScript handlers
npm run build            # runs prepare:abis + codegen + graph build → ./build/
```

### 3. Deploy

Pick one of the supported targets:

**Goldsky** (recommended):
```bash
goldsky login
npm run deploy:goldsky
```

**Hosted Graph** (legacy; check current status at thegraph.com):
```bash
export SUBGRAPH_SLUG=cyberdyne/dao
npm run deploy:hosted
```

**Subgraph Studio** (self-hosted indexer or the decentralized network):
```bash
graph auth --studio <DEPLOY_KEY>
export SUBGRAPH_NAME=cyberdyne-dao
npm run deploy:studio
```

## Sample queries

Latest 10 swaps:

```graphql
{
  swaps(first: 10, orderBy: timestamp, orderDirection: desc) {
    txHash
    tokenIn
    amountIn
    tokenOut
    amountOutActual
    timestamp
  }
}
```

Per-recipient payout history:

```graphql
{
  payrollRecipient(id: "0xDAO.0xPAYEE") {
    payee
    amount
    active
    payoutItems(orderBy: payout__period, orderDirection: desc) {
      amount
      failed
      payout { period timestamp }
    }
  }
}
```

DAO lending positions snapshot (events only — actual aToken balances must be read from AAVE directly per `docs/EVENTS.md`):

```graphql
{
  dao(id: "0xDAO") {
    aavePlugin { adapter }
    lendingActions(first: 50, orderBy: timestamp, orderDirection: desc) {
      kind asset amount amountActual interestRateMode timestamp
    }
  }
}
```

## Notes

- **One subgraph per DAO**: deploy a fresh subgraph per `DAOFactory.createDao` run. The manifest is per-deployment; per-DAO subgraphs are easier to query than a multi-DAO indexer.
- **PayrollPayoutItem** is reconstructed in the mapping by zipping `PayrollExecuted.failureMap` bits against `allActiveRecipients()` at the same block. Reproducible because Graph indexers run in a deterministic context.
- **Subgraph drift on plugin upgrades**: if you upgrade a plugin (`UPGRADE_PLUGIN_PERMISSION` vote), the ABI may change. Re-run `prepare:abis` and re-deploy the subgraph.
- **TokenVoting events** are NOT yet indexed — TokenVoting integration in `DeployCyberdyneDao.s.sol` is deferred (see P5 commit notes). When it lands, add a fourth datasource for the TokenVoting PluginRepo's instance.
