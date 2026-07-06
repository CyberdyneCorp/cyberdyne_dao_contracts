# Event Indexing

## Purpose

The subgraph that indexes the five Cyberdyne plugins for UI history views, plus the events contract between contracts, docs (docs/EVENTS.md), and mappings. One Graph manifest is generated per chain from `subgraph.template.yaml` + `config/<network>.json`, with plugin addresses auto-merged from the latest deployment record. OSx/TokenVoting events (proposals, `Executed`, deposits) are explicitly deferred and not indexed.

## Requirements

### Requirement: Five plugin data sources

The subgraph manifest SHALL define exactly five data sources — PayrollPlugin, UniswapV4Plugin, AaveLendingPlugin, UniswapV3Plugin, CostRegistryPlugin — at `specVersion 1.0.0` / `apiVersion 0.0.7`, with `{{NETWORK}}` / `{{<PLUGIN>_ADDRESS}}` / `{{<PLUGIN>_START_BLOCK}}` placeholders. (src: subgraph/subgraph.template.yaml:19-204)

#### Scenario: Fully-handled plugins

- **WHEN** events fire on CostRegistry (7 events), UniswapV4 (5), AAVE (6), or UniswapV3 (7)
- **THEN** every declared event SHALL have a mapping handler writing its schema entities (src: subgraph/subgraph.template.yaml:84-204; subgraph/src/*.ts)

#### Scenario: Payroll events partially indexed

- **WHEN** PayrollPlugin emits `RecipientDescriptionSet`, `PayrollPeriodCompleted`, or `ForcePeriodPaid`
- **THEN** the subgraph SHALL NOT index them — these events have no handler despite being documented in docs/EVENTS.md, and the manifest's `RecipientAdded` signature drops the `description` param so descriptions are never stored (known gaps) (src: subgraph/subgraph.template.yaml:43-58; subgraph/src/payroll.ts:54-68)

### Requirement: Schema entities

The schema SHALL model: a `Dao` root; per-plugin singletons; payroll roster + payout history (`PayrollRecipient`, `RecipientAmountChange`, `PayrollPayout`, `PayrollPayoutItem`, `KeeperBountyPayment`); V4 swaps and LP ops (`Swap`, `V4LpOp`, migrations, allowlist entries); AAVE `LendingAction` (with `amountActual` for withdraw/repay) and `AdapterMigration`; V3 positions (`V3Position`, `V3Collect`, migrations); and cost registry (`CostEntry`, `CostPayment`, `CostCrankRun`, `PaymentTokenMigration`). `PayrollExecuted.failureMap` SHALL be zipped against `allActiveRecipients()` to produce per-recipient payout items. (src: subgraph/schema.graphql:5-357; subgraph/src/payroll.ts:109-146)

#### Scenario: Payout item expansion

- **WHEN** `PayrollExecuted(period, count, failureMap)` is handled
- **THEN** one `PayrollPayoutItem` SHALL be written per active recipient with its paid/failed bit

### Requirement: Per-chain manifest generation

`scripts/prepare.js` SHALL render `subgraph.yaml` from the template plus `config/<network>.json` (mainnet, base, arbitrum, sepolia, base-sepolia, each with pinned start blocks and empty `plugins: {}`), auto-merging plugin addresses from the newest `deployments/<chainId>-*.json`, and SHALL fail loudly on missing values or leftover placeholders (warning on zero addresses). ABIs are copied from `frontend-abi/`, unwrapped to bare arrays. (src: subgraph/scripts/prepare.js:34-90; subgraph/scripts/copy-abis.js:26-45)

#### Scenario: No deployment record

- **GIVEN** no `deployments/<chainId>-*.json` exists for the target chain
- **WHEN** `prepare.js` runs
- **THEN** it SHALL exit with an error (configs are non-functional standalone by design)

### Requirement: Deploy targets

The subgraph package SHALL provide `deploy:goldsky`, `deploy:hosted`, and `deploy:studio` scripts plus matchstick tests, with `build` chaining ABI prep, manifest prep, codegen, and `graph build`. (src: subgraph/package.json:7-16)

#### Scenario: Goldsky deploy

- **WHEN** `npm run deploy:goldsky` is invoked with a version
- **THEN** it SHALL deploy `cyberdyne-dao/<version>` from the `build/` output

### Requirement: OSx and market-data indexing are out of scope

TokenVoting/DAO events (`ProposalCreated`, `VoteCast`, `Executed`, deposits) SHALL NOT be indexed by this subgraph (documented deferral); Uniswap pool market stats in the frontend come from external per-chain Uniswap subgraphs configured via `PUBLIC_UNISWAP_V3/V4_SUBGRAPH_URL[_<chainId>]`, separate from the DAO subgraph endpoint `PUBLIC_SUBGRAPH_URL`. (src: subgraph/README.md:136; frontend/src/lib/uniswapPoolStats.ts:29-37; frontend/src/lib/subgraph.ts:14-48)

#### Scenario: Frontend degrades without subgraph

- **GIVEN** `PUBLIC_SUBGRAPH_URL` is unset
- **WHEN** the frontend loads history views
- **THEN** `subgraphEnabled()` SHALL gate the queries off and fall back to RPC (`eth_getLogs`) paths where implemented
