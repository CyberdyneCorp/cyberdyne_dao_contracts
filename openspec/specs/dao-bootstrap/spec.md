# DAO Bootstrap

## Purpose

Deployment ceremony that brings up the whole DAO on top of the audited Aragon OSx v1.4.0 core: publish the five Cyberdyne plugin repos, then create the DAO and install TokenVoting plus all five plugins in a single `DAOFactory.createDao` transaction, and persist the deployment record. Implemented as the Foundry script `scripts/DeployCyberdyneDao.s.sol`, mirrored by the e2e fork test.

## Requirements

### Requirement: OSx version pinning

The bootstrap SHALL target Aragon OSx v1.4.0 (`DAOFactory.protocolVersion() == [1, 4, 0]`); no OSx contract is forked or modified. (src: docs/TRD.md; test: test/e2e/CustomDaoBootstrap.fork.test.ts:360-366)

#### Scenario: Version asserted on fork

- **WHEN** the e2e bootstrap runs against a mainnet fork
- **THEN** it SHALL assert the DAOFactory protocol version is exactly [1, 4, 0]

### Requirement: Phase 1 — publish plugin repos

The script SHALL publish five PluginRepos via `PluginRepoFactory.createPluginRepoWithFirstVersion` — payroll, uniswap-v4, aave, cost-registry, uniswap-v3 — each with non-empty (`ipfs://`) release and build metadata, using timestamp-suffixed subdomains for uniqueness, and SHALL deploy the `AaveV3Adapter` bound to the chain's AAVE v3 pool. (src: scripts/DeployCyberdyneDao.s.sol:87-137,343)

#### Scenario: Empty metadata rejected upstream

- **WHEN** a repo version is published with `0x` metadata
- **THEN** OSx SHALL revert with `EmptyReleaseMetadata` (test: test/e2e/CustomDaoBootstrap.fork.test.ts:206-208)

### Requirement: Phase 2 — single-transaction DAO creation

`DAOFactory.createDao` SHALL install, in order: TokenVoting (only when a TokenVoting repo resolves for the chain), then payroll, uniswap-v4, aave, cost-registry, uniswap-v3, all Cyberdyne plugins pinned at `Tag{release: 1, build: 1}`. Defaults (env-overridable): pay day 15 (`PAY_DAY`), TokenVoting build 3 (`TOKEN_VOTING_BUILD`), cost token = chain USDC (`COST_USDC`), empty allowlists for the Uniswap/AAVE plugins. (src: scripts/DeployCyberdyneDao.s.sol:154-249)

#### Scenario: Governance-less install on unwired chains

- **GIVEN** `OsxAddresses.tokenVotingRepo` returns `address(0)` for the chain (all chains except mainnet)
- **WHEN** the script runs
- **THEN** the DAO SHALL be created with the 5 plugins and NO governance plugin — a documented known-incomplete state requiring per-chain TokenVoting verification before mainnet (src: scripts/lib/OsxAddresses.sol:119-129; scripts/DeployCyberdyneDao.s.sol:30-36)

### Requirement: TokenVoting settings and token

Default TokenVoting install parameters SHALL be: support threshold 500000 (50%), min participation 100000 (10%), min duration 1 hour, min proposer voting power 1e18, Standard voting mode — each overridable via `VOTE_SUPPORT` / `VOTE_PARTICIPATION` / `VOTE_DURATION` / `VOTE_MODE` — with a fresh GovernanceERC20 ("Cyberdyne Governance" / "CYBR") minting 1,000,000 ether to the deployer. (src: scripts/DeployCyberdyneDao.s.sol:263-295; scripts/lib/TokenVotingParams.sol:60-78)

#### Scenario: Install data encoding

- **WHEN** TokenVoting install data is built
- **THEN** it SHALL be `abi.encode(VotingSettings, TokenSettings, MintSettings)` per the TokenVoting build 3 ABI (src: scripts/lib/TokenVotingParams.sol:60-62)

### Requirement: Phase 3 — deployment record

The script SHALL write installed instance addresses, repos, setups, and the adapter to `deployments/<chainId>-<timestamp>.json` via `vm.writeJson`; this file is the hand-off consumed by the subgraph manifest generator. (src: scripts/DeployCyberdyneDao.s.sol:347-386)

#### Scenario: Subgraph consumes the latest deployment

- **WHEN** `subgraph/scripts/prepare.js` runs for a network
- **THEN** it SHALL merge plugin addresses from the most recent `deployments/<chainId>-*.json` (src: subgraph/scripts/prepare.js:34-54)

### Requirement: Chain support matrix

`OsxAddresses` SHALL wire OSx core addresses for mainnet (1), Base (8453), Sepolia (11155111), and Base Sepolia (84532) only; external-protocol addresses (USDC, AAVE pool, Uniswap endpoints) exist for mainnet and Base only, reverting `UnsupportedChain` elsewhere. ChainId 31337 SHALL canonicalize to mainnet (anvil fork). (src: scripts/lib/OsxAddresses.sol:20-99)

#### Scenario: Testnet AAVE deploy blocked

- **WHEN** the AAVE plugin or BorrowHealthCondition deploy script targets Sepolia
- **THEN** `OsxAddresses.aaveV3Pool` SHALL revert with `UnsupportedChain`

### Requirement: Fork-based development and test networks

Hardhat SHALL define per-fork networks (`mainnetFork` :8545 chainId 1, `baseFork` :8546, `sepoliaFork` :8547, `baseSepoliaFork` :8548, `localFork` 31337) that attach to externally-started anvil forks (`anvil` is used instead of `hardhat node` because it accepts `--chain-id`); fork tests self-gate via `onlyOn`/`skipOn` helpers and CI pins block numbers via `PIN_MAINNET`/`PIN_BASE`. (src: hardhat.config.ts:44-96; test/helpers/fork-guard.ts:11-39)

#### Scenario: Test suite self-targets by fork

- **WHEN** tests run on a given `--network`
- **THEN** suites registered with `onlyOn([...])` for other networks SHALL not execute
