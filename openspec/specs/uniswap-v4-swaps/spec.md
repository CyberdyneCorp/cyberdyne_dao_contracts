# Uniswap V4 Swaps

## Purpose

Vote-gated treasury swaps through the Uniswap Universal Router. The `UniswapV4Plugin` swap path builds an atomic approve → Permit2 → `router.execute` → approval-reset batch that the DAO executes itself, so the plugin never custodies funds. Native ETH (`address(0)`) is a first-class input and output currency. Unlike the LP path, swaps have no `preview…Actions` helper — the wrapper is the only entry point and enforces slippage by balance delta.

## Requirements

### Requirement: Plugin initialization

The plugin SHALL initialize with the DAO, non-zero Universal Router, Permit2, and PoolManager addresses, an optional V4 PositionManager (MAY be zero at init), and an optional initial token allowlist. (src: src/plugins/uniswap-v4/UniswapV4Plugin.sol:79-109)

#### Scenario: Zero core endpoints rejected

- **WHEN** `initialize` is called with a zero router, Permit2, or PoolManager
- **THEN** it SHALL revert with `ZeroAddress`; a zero `v4PositionManager` SHALL be accepted (src: src/plugins/uniswap-v4/UniswapV4Plugin.sol:92-95; test: test/plugins/uniswap-v4/UniswapV4Plugin.unit.test.ts:185-213)

### Requirement: Permissioned swap execution

`swap(commands, inputs, deadline, tokenIn, amountIn, tokenOut, minAmountOut)` SHALL require `TRIGGER_SWAP_PERMISSION`, reject expired deadlines with `DeadlineExpired`, enforce the token allowlist on both `tokenIn` and `tokenOut` when enabled, execute the action batch via `dao.execute` with `allowFailureMap = 0`, and emit `SwapExecuted(tokenIn, amountIn, tokenOut, received)`. (src: src/plugins/uniswap-v4/UniswapV4Plugin.sol:119-156)

#### Scenario: Unauthorized caller rejected

- **WHEN** an address without `TRIGGER_SWAP_PERMISSION` calls `swap`
- **THEN** the call SHALL revert (test: test/plugins/uniswap-v4/UniswapV4Plugin.unit.test.ts:358-372)

#### Scenario: Call ID derives from pre-increment nonce

- **WHEN** a swap executes
- **THEN** the executor call ID SHALL be `keccak256("UNI_V4_SWAP:" ++ swapNonce)` computed before `swapNonce` increments, so successive swaps have distinct IDs (src: src/plugins/uniswap-v4/UniswapV4Plugin.sol:142-145; test: test/plugins/uniswap-v4/UniswapV4Plugin.unit.test.ts:573-647)

### Requirement: ERC20 swap action batch with approval resets

For an ERC20 `tokenIn`, the swap batch SHALL contain exactly 5 actions: `ERC20.approve(permit2, amountIn)`, `Permit2.approve(tokenIn, router, amountIn, deadline)`, `router.execute(commands, inputs, deadline)`, `Permit2.approve(tokenIn, router, 0, 0)`, `ERC20.approve(permit2, 0)` — both approval layers reset to zero in the same batch (audit M-01). (src: src/plugins/uniswap-v4/UniswapV4Plugin.sol:191-239)

#### Scenario: Zero residual allowance even on partial consumption

- **GIVEN** the router consumes only part of the approved amount
- **WHEN** the batch completes
- **THEN** both the ERC20→Permit2 and Permit2→router allowances SHALL be zero (test: test/plugins/uniswap-v4/UniswapV4Plugin.unit.test.ts:464-472; test/plugins/uniswap-v4/UniswapV4Plugin.fork.test.ts:264-287)

### Requirement: Native ETH as first-class swap currency

When `tokenIn == address(0)`, the batch SHALL be a single `router.execute` action carrying `value = amountIn` (no approvals). When `tokenOut == address(0)`, slippage SHALL be measured against the DAO's ether balance. (src: src/plugins/uniswap-v4/UniswapV4Plugin.sol:176-189,357-360)

#### Scenario: ETH-in swap has no approval actions

- **WHEN** a swap with `tokenIn = address(0)` executes
- **THEN** no approve or Permit2 action SHALL be built and the router call SHALL carry the ETH value (test: test/plugins/uniswap-v4/UniswapV4Plugin.unit.test.ts:498-520)

### Requirement: Slippage enforced by balance delta

The plugin SHALL snapshot the DAO's `tokenOut` balance before execution and revert with `SlippageExceeded(received, minAmountOut)` if the post-swap delta is below `minAmountOut`, rolling back the entire batch. (src: src/plugins/uniswap-v4/UniswapV4Plugin.sol:136,152-153)

#### Scenario: Short output reverts everything

- **GIVEN** a swap whose output lands below `minAmountOut`
- **WHEN** the wrapper checks the balance delta
- **THEN** the call SHALL revert with `SlippageExceeded` and DAO balances SHALL be unchanged (test: test/plugins/uniswap-v4/UniswapV4Plugin.fork.test.ts:234-262)

### Requirement: Sticky token allowlist

The allowlist SHALL activate when seeded at initialization or on the first `setAllowedToken(token, true)` (requires `MANAGE_ALLOWLIST_PERMISSION`), gate both swap sides with `TokenNotAllowed(token)`, treat native `address(0)` as a token that must be explicitly allowed, and never deactivate once enforced. (src: src/plugins/uniswap-v4/UniswapV4Plugin.sol:130-133,253-262; docs/plugins/UNISWAP_V4.md)

#### Scenario: Removing the last token does not disable enforcement

- **GIVEN** enforcement is active
- **WHEN** every token is set to `allowed = false`
- **THEN** `allowlistEnforced` SHALL remain `true` (test: test/plugins/uniswap-v4/UniswapV4Plugin.unit.test.ts:253-266)

### Requirement: Vote-updatable endpoints

`setUniversalRouter` and `setV4PositionManager` SHALL both require `UPDATE_ROUTER_PERMISSION` (the PositionManager setter deliberately reuses the router permission), reject the zero address, and emit `UniversalRouterUpdated` / `V4PositionManagerUpdated`. (src: src/plugins/uniswap-v4/UniswapV4Plugin.sol:243-275)

#### Scenario: Endpoint update

- **WHEN** the DAO executes `setUniversalRouter(newRouter)`
- **THEN** the router SHALL update and the event SHALL carry old and new addresses (test: test/plugins/uniswap-v4/UniswapV4Plugin.unit.test.ts:216-239)

### Requirement: Installation permission set

`UniswapV4PluginSetup.prepareInstallation` SHALL decode `(router, permit2, poolManager, v4PositionManager, initialAllowlist)`, deploy a UUPS proxy, and grant exactly six permissions: `EXECUTE_PERMISSION` (plugin on DAO), and `TRIGGER_SWAP`, `UPDATE_ROUTER`, `MANAGE_ALLOWLIST`, `UPGRADE_PLUGIN`, `MANAGE_POSITIONS` (DAO on plugin). `prepareUninstallation` SHALL revoke the same six; `prepareUpdate` SHALL always revert with `InvalidUpdatePath`. (src: src/plugins/uniswap-v4/UniswapV4PluginSetup.sol:35-165)

#### Scenario: Install grants six permissions

- **WHEN** the PluginSetupProcessor applies the installation
- **THEN** the six grants above SHALL be applied and no others (src: src/plugins/uniswap-v4/UniswapV4PluginSetup.sol:50-103)

### Requirement: No custody invariants

The plugin SHALL never hold `tokenIn`, `tokenOut`, or ETH balances, SHALL leave zero residual Permit2 allowance after any operation, and `swapNonce` SHALL be strictly monotonic. (src: test/invariants/UniswapV4.invariant.t.sol:222-253)

#### Scenario: Invariant suite

- **WHEN** the Foundry invariant handler exercises randomized swaps
- **THEN** all custody, allowance, and nonce properties SHALL hold
