# Governance Execution

## Purpose

How privileged plugin operations are executed through TokenVoting on Aragon OSx. OSx's `DAO.execute` is `nonReentrant`, so a proposal cannot call a plugin wrapper that itself calls `dao.execute` (nested execute reverts). The repo's answer is the `preview…Actions` pattern: fund-moving plugins expose view helpers returning the exact `Action[]` the wrapper would submit, and proposals carry that raw batch instead. Direct wrappers remain for permissioned callers outside the proposal path; permissionless cranks (payroll, cost registry) bypass proposals entirely. (See docs/TRD.md §9a.)

## Requirements

### Requirement: Preview and wrapper build identical actions by construction

Every fund-moving plugin SHALL derive its wrapper's `Action[]` from the same code path as its preview: UniswapV3 and AAVE wrappers call their public `preview…Actions` directly; UniswapV4 `modifyLiquidities`/`previewModifyLiquiditiesActions` and Payroll `executeForcePayPeriod`/`previewForcePayPeriodActions` share a private builder. There is no test asserting byte-equality of wrapper vs preview output — identity is structural only. (src: src/plugins/uniswap-v3/UniswapV3Plugin.sol:233; src/plugins/aave/AaveLendingPlugin.sol:150; src/plugins/uniswap-v4/UniswapV4Plugin.sol:317,413; src/plugins/payroll/PayrollPlugin.sol:310,325)

#### Scenario: Preview shape is regression-tested

- **WHEN** the preview test suite runs
- **THEN** it SHALL assert action counts, targets, selectors, and encoded params for every preview helper (V3 mint = 5, AAVE supply = 2, repay = 3, V4 LP = 4n+1, etc.) (test: test/plugins/PreviewActions.unit.test.ts:86-322)

#### Scenario: Preview batch executes through a real vote

- **GIVEN** a proposal carrying `previewSupplyActions` output on a mainnet fork
- **WHEN** the proposal passes and executes
- **THEN** the DAO SHALL spend USDC and receive aUSDC with zero plugin custody (test: test/e2e/CustomDaoBootstrap.fork.test.ts:568-639)

### Requirement: Permission topology after install

After bootstrap, every plugin admin/domain permission (`MANAGE_*`, `TRIGGER_*`, `UPDATE_*`, `UPGRADE_PLUGIN`) SHALL be held only by the DAO — every admin operation requires a passing vote — and each plugin SHALL hold `EXECUTE_PERMISSION` on the DAO, granted unconditioned. The full matrix is drift-tested end-to-end. (src: test/e2e/CustomDaoBootstrap.fork.test.ts:368-454)

#### Scenario: Permission IDs are namespaced per plugin

- **WHEN** permissions are defined
- **THEN** each plugin declares its own `keccak256`-named IDs: Payroll (`MANAGE_PAYROLL`, `UPDATE_BOUNTY`), CostRegistry (`MANAGE_COSTS`, `UPDATE_PAYMENT_TOKEN`), AAVE (`TRIGGER_LENDING`, `UPDATE_ADAPTER`, `MANAGE_ALLOWLIST`), UniswapV4 (`TRIGGER_SWAP`, `UPDATE_ROUTER`, `MANAGE_ALLOWLIST`, `MANAGE_POSITIONS`), UniswapV3 (`MANAGE_POSITIONS`, `UPDATE_POSITION_MANAGER`, `MANAGE_ALLOWLIST`) — there is no shared base contract; allowlist and permission plumbing is duplicated per plugin by design (src: src/plugins/*/[A-Z]*Plugin.sol permission constants)

### Requirement: Permissionless cranks bypass governance

Payroll (`executePayroll`, `executePayrollPage`) and CostRegistry (`processDue`, `processAllDue`, `processDueFromCursor`) cranks SHALL carry no `auth` modifier — anyone may call them, since cranks are invoked directly and never nest inside a proposal's `dao.execute`. (src: src/plugins/payroll/PayrollPlugin.sol:386-398; src/plugins/cost-registry/CostRegistryPlugin.sol:231-269; docs/TRD.md)

#### Scenario: Keeper cranks payroll

- **WHEN** an arbitrary address calls `executePayroll()` on/after the pay day
- **THEN** the payout SHALL execute with the DAO as fund source (test: test/e2e/CustomDaoBootstrap.fork.test.ts:456-487)

### Requirement: Mandatory-transfer helper for ERC20 payouts

`SafeTransferHelper` SHALL be the single shared contract under `src/common/`: a stateless, permissionless `safeTransfer(token, to, amount)` that runs `safeTransferFrom(msg.sender, to, amount)` via OZ SafeERC20. Payroll and CostRegistry route ERC20 payouts through the approve + `safeTransfer` two-action pattern because the OSx executor ignores call return data — a false-returning ERC20 would otherwise be booked as paid (audits M-04/M-06). Each plugin deploys its own helper instance at initialization. (src: src/common/SafeTransferHelper.sol:40-42)

#### Scenario: False-returning token reverts the batch

- **GIVEN** a token that returns `false` on transfer
- **WHEN** a payout routes through the helper
- **THEN** the batch SHALL revert instead of recording a phantom payment

### Requirement: Tagged operation call IDs

Every wrapper-executed batch SHALL use a unique executor call ID derived from a per-operation tag and a strictly-monotonic nonce or period (e.g. `UNI_V3_MINT:`, `UNI_V4_SWAP:`, `AAVE_SUPPLY:`, `PAYROLL:<period>:<start>`, `COSTS:<offset>:<ts>`), enabling off-chain correlation of `Executed` events. (src: src/plugins/uniswap-v3/UniswapV3Plugin.sol:367-372; src/plugins/uniswap-v4/UniswapV4Plugin.sol:142-145,319-322; src/plugins/aave/AaveLendingPlugin.sol:247-252; src/plugins/payroll/PayrollPlugin.sol:524-528; src/plugins/cost-registry/CostRegistryPlugin.sol:333)

#### Scenario: Nonces never repeat

- **WHEN** two operations of the same kind execute
- **THEN** their call IDs SHALL differ (test: test/plugins/uniswap-v4/UniswapV4Plugin.unit.test.ts:573-647)

### Requirement: Health-factor condition wiring is manual

`BorrowHealthCondition` SHALL NOT be attached by any setup contract (all install grants pass `condition: address(0)`). Direct-borrow gating requires a manual `dao.grantWithCondition(aavePlugin, operator, TRIGGER_LENDING_PERMISSION_ID, condition)`; governance borrows must opt in by appending `assertHealthFactor(dao)` to the proposal batch. No bootstrap or e2e test covers the conditioned direct-borrow path. (src: scripts/DeployBorrowHealthCondition.s.sol:18-32; src/plugins/aave/conditions/BorrowHealthCondition.sol:53-69)

#### Scenario: Floor retune via vote

- **WHEN** the DAO (as `governor`) executes `setMinHealthFactor(newFloor >= 1e18)`
- **THEN** the floor SHALL update and emit `MinHealthFactorUpdated` (test: test/e2e/CustomDaoBootstrap.fork.test.ts:794-853)
