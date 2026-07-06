# Cost Registry

## Purpose

Recurring operating-cost disbursement for the DAO. Governance registers named cost entries (payee, fixed token amount, cadence in days); anyone can crank `processDue`-style functions to pay entries that have become due. The plugin never custodies funds — payments execute as DAO actions with mandatory-transfer semantics (`allowFailureMap = 0`), so an entry is never marked paid unless the transfer actually happened (audit H-03).

## Requirements

### Requirement: Entry registration and validation

`registerEntry(name, description, costUsdc, frequencyDays, payee)` SHALL require `MANAGE_COSTS_PERMISSION`, validate its inputs, stamp `lastPaidAt = block.timestamp` (first payment due one full period later), set the entry active, and emit `EntryRegistered`. (src: src/plugins/cost-registry/CostRegistryPlugin.sol:125-149)

#### Scenario: Input validation

- **WHEN** `registerEntry` or `updateEntry` is called
- **THEN** the call SHALL revert with `ZeroAddress` for a zero payee, `ZeroAmount` for zero cost, `CostTooLarge(costUsdc)` above `MAX_COST_USDC` (1_000_000_000_000_000 = $1B at 6 decimals), `ZeroFrequency` for zero `frequencyDays`, and `EmptyName` for an empty name (src: src/plugins/cost-registry/CostRegistryPlugin.sol:416-427; test: test/plugins/cost-registry/CostRegistryPlugin.unit.test.ts:170-181)

#### Scenario: Registry capacity

- **GIVEN** the registry already holds `_maxEntries` entries (default 300)
- **WHEN** `registerEntry` is called
- **THEN** it SHALL revert with `EntryLimitExceeded(maxEntries)`; `setMaxEntries` SHALL only accept values between the current entry count and `MAX_ENTRIES_CEILING` (1000), reverting with `MaxEntriesOutOfRange` otherwise (src: src/plugins/cost-registry/CostRegistryPlugin.sol:133,213-220; test: test/plugins/cost-registry/CostRegistryPlugin.unit.test.ts:304-316)

#### Scenario: Duplicate entries allowed

- **WHEN** two entries with the same `(payee, name)` are registered
- **THEN** both SHALL be accepted — deduplication is intentionally not enforced (CR-I-02) (src: src/plugins/cost-registry/ICostRegistryPlugin.sol:84-89; test: test/plugins/cost-registry/CostRegistryPlugin.unit.test.ts:597-606)

### Requirement: Entry update and removal

`updateEntry` SHALL preserve `lastPaidAt` (updating an entry does not reset its payment schedule) and `removeEntry` SHALL soft-delete by setting `active = false`; both SHALL require `MANAGE_COSTS_PERMISSION` and revert with `EntryNotFound(id)` for out-of-bounds or inactive entries. (src: src/plugins/cost-registry/CostRegistryPlugin.sol:152-181)

#### Scenario: Update keeps schedule

- **GIVEN** an entry last paid at time T
- **WHEN** the DAO updates its amount or payee
- **THEN** `lastPaidAt` SHALL remain T (src: src/plugins/cost-registry/CostRegistryPlugin.sol:168)

### Requirement: Permissionless due-payment cranks

The plugin SHALL expose three permissionless cranks: `processDue(offset, limit)` (explicit window), `processAllDue()` (whole registry, reverting with `RegistryExceedsSinglePage(MAX_PER_PAGE)` if the registry exceeds one page of 100), and `processDueFromCursor(limit)` (round-robin cursor that advances by `limit` and wraps to 0 at the end). An entry is due when `block.timestamp >= lastPaidAt + frequencyDays * 1 days` and it is active. (src: src/plugins/cost-registry/CostRegistryPlugin.sol:231-269,296)

#### Scenario: Page size limits

- **WHEN** any crank is called with `limit == 0`
- **THEN** it SHALL revert with `PageSizeZero`; limits above `MAX_PER_PAGE` (100) SHALL be clamped, and an `offset` past the end SHALL be a no-op (src: src/plugins/cost-registry/CostRegistryPlugin.sol:272-278)

#### Scenario: Cursor advances and wraps

- **GIVEN** a registry larger than one page
- **WHEN** `processDueFromCursor(limit)` is called repeatedly
- **THEN** the cursor SHALL advance by `limit` each call and reset to 0 after covering the last entry (test: test/plugins/cost-registry/CostRegistryPlugin.unit.test.ts:563-586)

### Requirement: Mandatory-transfer payment semantics

For each due entry the crank SHALL build two DAO actions — approve the `SafeTransferHelper` and `helper.safeTransfer(token, payee, cost)` — and execute the whole batch with `allowFailureMap = 0`. `lastPaidAt` SHALL be written before execution (effects-before-interactions); any failed transfer SHALL revert the entire batch, rolling back every `lastPaidAt` update, so no entry is ever marked paid for a payment that did not happen (audit H-03). `CostPaid` per entry and `CostsProcessed(offset, count, failureMap)` SHALL be emitted only after full success. (src: src/plugins/cost-registry/CostRegistryPlugin.sol:271-345)

#### Scenario: Underfunded treasury reverts the batch

- **GIVEN** the DAO cannot cover all due payments in the page
- **WHEN** a crank runs
- **THEN** the whole batch SHALL revert and every entry SHALL remain due (test: test/plugins/cost-registry/CostRegistryPlugin.unit.test.ts:453-472)

#### Scenario: False-returning token cannot be booked as paid

- **GIVEN** a payment token that returns `false` instead of reverting
- **WHEN** a transfer fails
- **THEN** the SafeERC20 helper SHALL revert the batch (CR-M-01) (src: src/common/SafeTransferHelper.sol:40-42; test: test/plugins/cost-registry/CostRegistryPlugin.unit.test.ts:511-526)

#### Scenario: No due entries

- **WHEN** a crank finds zero due entries in its window
- **THEN** it SHALL return without calling `dao.execute` and emit nothing (src: src/plugins/cost-registry/CostRegistryPlugin.sol:319)

### Requirement: Payment token migration

`setPaymentToken(newToken)` SHALL require `UPDATE_PAYMENT_TOKEN_PERMISSION`, reject the zero address, and revert with `PaymentTokenDecimalsMismatch(oldDecimals, newDecimals)` when the new token's decimals differ from the current token's (CR-M-02) — entry amounts are raw token units and are not rescaled. (src: src/plugins/cost-registry/CostRegistryPlugin.sol:194-206)

#### Scenario: Decimals mismatch rejected

- **GIVEN** the current token has 6 decimals
- **WHEN** the DAO tries to migrate to an 18-decimals token
- **THEN** the call SHALL revert with `PaymentTokenDecimalsMismatch(6, 18)`; a same-decimals migration SHALL succeed (test: test/plugins/cost-registry/CostRegistryPlugin.unit.test.ts:528-544)

### Requirement: Read surface

The plugin SHALL expose `paymentToken()`, `transferHelper()`, `dueCursor()`, `entryCount()`, `MAX_ENTRIES()`, `getEntry(id)`, paginated `getEntries(offset, limit)` (limit clamped to 100, empty page past end), `isDue(id)` (false for inactive), and `nextPaymentAt(id)`; id-based views SHALL revert with `EntryNotFound(id)` for out-of-bounds ids. (src: src/plugins/cost-registry/CostRegistryPlugin.sol:350-412)

#### Scenario: Pagination clamps

- **WHEN** `getEntries(offset, limit)` is called with `limit > 100`
- **THEN** the page SHALL be clamped to 100 entries and `total` SHALL report the full registry size (src: src/plugins/cost-registry/CostRegistryPlugin.sol:381-397)

### Requirement: Reinitializers are idempotent and permissionless

`initializeV2` (backfills `_maxEntries = 300` when zero) and `initializeV3` (deploys the `SafeTransferHelper` when unset) SHALL be callable by anyone exactly once each and SHALL be no-ops when the state they backfill is already set (CR-I-01). (src: src/plugins/cost-registry/CostRegistryPlugin.sol:104-120; test: test/plugins/cost-registry/CostRegistryPlugin.unit.test.ts:588-595)

#### Scenario: Fresh install needs no reinit

- **GIVEN** a fresh install via the setup contract
- **WHEN** `initialize(dao, token)` runs
- **THEN** `_maxEntries` SHALL be 300 and the transfer helper SHALL already be deployed (src: src/plugins/cost-registry/CostRegistryPlugin.sol:80-86)

### Requirement: Installation permission set

`CostRegistryPluginSetup.prepareInstallation` SHALL decode `(address paymentToken)`, deploy a UUPS proxy, and grant exactly four permissions: `EXECUTE_PERMISSION` (plugin on DAO), and `MANAGE_COSTS`, `UPGRADE_PLUGIN`, `UPDATE_PAYMENT_TOKEN` (DAO on plugin). `prepareUninstallation` SHALL revoke the same four. `prepareUpdate` SHALL always revert with `InvalidUpdatePath` (single build). (src: src/plugins/cost-registry/CostRegistryPluginSetup.sol:32-125; test: test/plugins/PluginSetup.unit.test.ts:122-144)

#### Scenario: Install grants four permissions

- **WHEN** the PluginSetupProcessor applies the installation
- **THEN** the four grants above SHALL be applied and no others (src: src/plugins/cost-registry/CostRegistryPluginSetup.sol:41-77)

### Requirement: No custody invariants

The plugin SHALL hold no payment-token balance and no ETH (it has no `receive`/`fallback`), `entryCount` SHALL never exceed `MAX_ENTRIES()`, and no entry's `lastPaidAt` SHALL ever be in the future. (src: test/invariants/CostRegistry.invariant.t.sol:106-130)

#### Scenario: Invariant suite

- **WHEN** the Foundry invariant suite runs randomized crank/mutation sequences
- **THEN** all four properties above SHALL hold
