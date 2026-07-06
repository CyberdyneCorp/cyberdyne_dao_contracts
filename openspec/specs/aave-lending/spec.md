# AAVE Lending

## Purpose

Vote-gated AAVE v3 lending for the DAO treasury: supply, withdraw, borrow, and repay, each with a `preview…Actions` view helper for the governance path. Calldata is built by a swappable adapter (`AaveV3Adapter` today; a stub `AaveV4Adapter` reserves the v4 upgrade path) so the pool version can change by vote without redeploying the plugin. All positions belong to the DAO: `onBehalfOf`/`to` is always the DAO, and the plugin never custodies assets. An optional `BorrowHealthCondition` gates borrowing by projected health factor.

## Requirements

### Requirement: Preview action builders per operation

The plugin SHALL expose `previewSupplyActions` (2 actions: exact-amount approve to pool + `supply` with `onBehalfOf = DAO`), `previewWithdrawActions` (1 action: `withdraw` with `to = DAO`), `previewBorrowActions` (1 action: `borrow` with `onBehalfOf = DAO`), and `previewRepayActions` (3 actions: approve + `repay` + trailing `approve(pool, 0)` dust reset). Each SHALL enforce the asset allowlist when enabled. (src: src/plugins/aave/AaveLendingPlugin.sol:67-141; test: test/plugins/PreviewActions.unit.test.ts:174-238)

#### Scenario: Repay batch resets allowance

- **WHEN** `previewRepayActions(asset, amount, mode)` is called
- **THEN** the third action SHALL approve the pool for 0 so partial repayments leave no residual allowance (src: src/plugins/aave/AaveLendingPlugin.sol:121-141)

### Requirement: Permissioned lending wrappers

`supply`, `withdraw`, `borrow`, and `repay` SHALL require `TRIGGER_LENDING_PERMISSION`, execute their preview's actions via `dao.execute` with tagged nonce-derived call IDs (`AAVE_SUPPLY:`, `AAVE_WITHDRAW:`, `AAVE_BORROW:`, `AAVE_REPAY:`), and emit `Supplied`, `Withdrawn(asset, amount, received)`, `Borrowed`, `Repaid(asset, amount, mode, paid)`. `received`/`paid` SHALL be computed as DAO balance deltas so partial fills and `type(uint256).max` amounts report actual figures. (src: src/plugins/aave/AaveLendingPlugin.sol:146-192)

#### Scenario: Debt and aTokens keyed to the DAO

- **WHEN** any lending operation executes
- **THEN** aTokens and debt tokens SHALL be issued to the DAO — never to the plugin or adapter (test: test/plugins/aave/AaveLendingPlugin.unit.test.ts:234-316; fork: test/plugins/aave/AaveLendingPlugin.fork.test.ts:147-220)

#### Scenario: interestRateMode is passed through unchecked

- **WHEN** `borrow` or `repay` receives an `interestRateMode` (1 = stable, 2 = variable)
- **THEN** the plugin SHALL forward it without validation — mode review is deferred to proposal review (src: src/plugins/aave/AaveLendingPlugin.sol:171-179; docs/plugins/AAVE.md)

### Requirement: Swappable version adapter

The adapter SHALL be a pure calldata builder (`poolAddress`, `encodeSupply/Withdraw/Borrow/Repay`) — it never forwards calls, because AAVE keys custody off `msg.sender` (the DAO). `setAdapter(newAdapter)` SHALL require `UPDATE_ADAPTER_PERMISSION`, reject the zero address, and emit `AdapterUpdated`; swapping adapters leaves existing positions readable on the old pool. `AaveV4Adapter` is a declared stub whose every function reverts `NotImplemented` — currently unimplemented by design. (src: src/plugins/aave/adapters/IAaveAdapter.sol:27-61; src/plugins/aave/AaveLendingPlugin.sol:202-209; src/plugins/aave/adapters/AaveV4Adapter.sol:15-57)

#### Scenario: Adapter migration preserves legacy positions

- **GIVEN** the DAO supplied on pool A via adapter A
- **WHEN** governance executes `setAdapter(adapterB)`
- **THEN** new operations SHALL target pool B while the pool-A position remains intact (test: test/plugins/aave/AaveLendingPlugin.unit.test.ts:354-378)

#### Scenario: V3 calldata exactness

- **WHEN** `AaveV3Adapter` encodes an operation
- **THEN** the calldata SHALL match the deployed AAVE v3 Pool signatures with `referralCode = 0` (src: src/plugins/aave/adapters/AaveV3Adapter.sol:34-91; test: test/plugins/aave/AaveLendingPlugin.unit.test.ts:409-427)

### Requirement: Sticky asset allowlist

The allowlist SHALL activate when seeded at init or on the first `setAllowedAsset(asset, true)` (requires `MANAGE_ALLOWLIST_PERMISSION`), gate all four operations with `AssetNotAllowed(asset)`, and never deactivate once enforced (a `disableAllowlist` is deferred to v1.1). (src: src/plugins/aave/AaveLendingPlugin.sol:215-224,238-242)

#### Scenario: Disallowed asset blocked on every operation

- **GIVEN** enforcement is on and WETH is not allowed
- **WHEN** any of the four operations targets WETH
- **THEN** it SHALL revert with `AssetNotAllowed(WETH)` (test: test/plugins/aave/AaveLendingPlugin.unit.test.ts:203-232)

### Requirement: Borrow health-factor condition

`BorrowHealthCondition` SHALL gate direct borrows via OSx `grantWithCondition`: `isGranted` returns `true` for non-borrow calldata and otherwise requires `projectedHealthFactorAfterBorrow(who, asset, amount) >= minHealthFactor`. The floor SHALL be at least 1e18, retunable only by the immutable `governor` via `setMinHealthFactor`. `assertHealthFactor(account)` SHALL serve the governance path as an appendable batch guard, reverting with `HealthFactorBelowFloor` when the current health factor is under the floor. The projection assumes the collateral mix is unchanged by the borrow, and oracle failures propagate (fail-closed). (src: src/plugins/aave/conditions/BorrowHealthCondition.sol:106-191)

#### Scenario: Over-leveraging borrow denied

- **GIVEN** a borrow whose projected health factor falls below the floor
- **WHEN** the condition evaluates the grant
- **THEN** `isGranted` SHALL return `false` (test: test/plugins/aave/BorrowHealthCondition.unit.test.ts:142-185)

#### Scenario: Governance guard is opt-in per proposal

- **GIVEN** a hand-built borrow proposal that omits the `assertHealthFactor` action
- **WHEN** the proposal executes
- **THEN** no health-factor floor is enforced on that path — only the conditioned direct path is always-on (documented limitation) (src: docs/plugins/AAVE.md)

### Requirement: Installation permission set

`AaveLendingPluginSetup.prepareInstallation` SHALL decode `(address aaveAdapter, address[] initialAllowlist)`, deploy a UUPS proxy, and grant exactly five permissions: `EXECUTE_PERMISSION` (plugin on DAO), and `TRIGGER_LENDING`, `UPDATE_ADAPTER`, `MANAGE_ALLOWLIST`, `UPGRADE_PLUGIN` (DAO on plugin), all unconditioned. `prepareUninstallation` SHALL revoke the same five; `prepareUpdate` SHALL always revert with `InvalidUpdatePath`. (src: src/plugins/aave/AaveLendingPluginSetup.sol:26-136; test: test/plugins/PluginSetup.unit.test.ts:72-101)

#### Scenario: Install grants five permissions

- **WHEN** the PluginSetupProcessor applies the installation
- **THEN** the five grants above SHALL be applied and no others

### Requirement: No custody invariants

The plugin and adapter SHALL hold no asset or ETH balances, pool allowances SHALL always net to zero after operations, and `opNonce` SHALL be strictly monotonic. (src: test/invariants/Aave.invariant.t.sol:101-130)

#### Scenario: Invariant suite

- **WHEN** the Foundry handler exercises randomized lending sequences
- **THEN** all custody, allowance, and nonce properties SHALL hold
