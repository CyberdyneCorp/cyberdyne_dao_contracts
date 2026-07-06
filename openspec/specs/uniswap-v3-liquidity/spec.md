# Uniswap V3 Liquidity

## Purpose

Vote-gated management of Uniswap V3 concentrated-liquidity positions held by the DAO treasury. The `UniswapV3Plugin` never custodies funds or NFTs: every operation is expressed as an `Action[]` batch executed by the DAO itself against the NonfungiblePositionManager (NPM), built either through `preview…Actions` view helpers (governance path, avoids OSx's nested-`execute` reentrancy guard) or through permissioned wrapper functions.

## Requirements

### Requirement: Plugin initialization

The plugin SHALL initialize with a DAO reference, a non-zero NPM address, and an optional initial token allowlist; a second initialization attempt SHALL revert. (src: src/plugins/uniswap-v3/UniswapV3Plugin.sol:51)

#### Scenario: Zero position manager rejected

- **GIVEN** a fresh proxy deployment
- **WHEN** `initialize` is called with `_positionManager == address(0)`
- **THEN** the call SHALL revert with `ZeroAddress()` (src: src/plugins/uniswap-v3/UniswapV3Plugin.sol:57; test: test/plugins/uniswap-v3/UniswapV3Plugin.unit.test.ts:96)

#### Scenario: Initial allowlist enables enforcement

- **GIVEN** `initialize` is called with a non-empty `_initialAllowlist`
- **WHEN** initialization completes
- **THEN** `allowlistEnforced` SHALL be `true` and `AllowedTokenSet(token, true)` SHALL be emitted per entry (src: src/plugins/uniswap-v3/UniswapV3Plugin.sol:60-66)

### Requirement: Full LP lifecycle via preview action builders

The plugin SHALL expose public view helpers — `previewMintActions`, `previewIncreaseLiquidityActions`, `previewDecreaseLiquidityActions`, `previewCollectActions`, `previewBurnActions` — that return the exact `Action[]` a governance proposal must carry for each lifecycle step. (src: src/plugins/uniswap-v3/UniswapV3Plugin.sol:75-219)

#### Scenario: Mint action batch shape

- **WHEN** `previewMintActions(p)` is called with a valid deadline and allowed tokens
- **THEN** it SHALL return exactly 5 actions: approve `token0` for `amount0Desired`, approve `token1` for `amount1Desired`, `NPM.mint`, approve `token0` for 0, approve `token1` for 0 (src: src/plugins/uniswap-v3/UniswapV3Plugin.sol:86-111)

#### Scenario: Decrease liquidity is a single action

- **WHEN** `previewDecreaseLiquidityActions` is called with a valid deadline
- **THEN** it SHALL return a single `NPM.decreaseLiquidity` action with `amount0Min`/`amount1Min` slippage bounds passed through and no approvals (src: src/plugins/uniswap-v3/UniswapV3Plugin.sol:155-181)

#### Scenario: Expired deadline rejected

- **WHEN** `previewMintActions`, `previewIncreaseLiquidityActions`, or `previewDecreaseLiquidityActions` is called with `deadline < block.timestamp`
- **THEN** the call SHALL revert with `DeadlineExpired()` (src: src/plugins/uniswap-v3/UniswapV3Plugin.sol:78,123,162; test: test/plugins/uniswap-v3/UniswapV3Plugin.unit.test.ts:145-152)

### Requirement: Position NFTs and proceeds always settle to the DAO

Mint recipient and collect recipient SHALL be forced to the DAO address; callers cannot supply a recipient (the `MintParams` struct has no recipient field). (src: src/plugins/uniswap-v3/UniswapV3Plugin.sol:104,200; src/plugins/uniswap-v3/IUniswapV3Plugin.sol:14-25)

#### Scenario: Minted NFT owned by DAO

- **GIVEN** a mint executed on a mainnet fork against the real NPM
- **WHEN** the mint action batch executes
- **THEN** `NPM.ownerOf(tokenId)` SHALL be the DAO and the plugin's token balances SHALL be zero (test: test/plugins/uniswap-v3/UniswapV3Plugin.fork.test.ts:81-117)

#### Scenario: Collected fees go to DAO

- **WHEN** `previewCollectActions(tokenId, amount0Max, amount1Max)` builds the collect action
- **THEN** `CollectParams.recipient` SHALL be the DAO address (src: src/plugins/uniswap-v3/UniswapV3Plugin.sol:200; test: test/plugins/uniswap-v3/UniswapV3Plugin.fork.test.ts:258-304)

### Requirement: No residual approvals

Every action batch that grants an ERC20 approval SHALL reset that approval to zero within the same batch. (src: src/plugins/uniswap-v3/UniswapV3Plugin.sol:110-111,150-151)

#### Scenario: Allowance zero after mint

- **WHEN** a mint batch completes
- **THEN** the DAO's allowance to the NPM for both tokens SHALL be zero (test: test/plugins/uniswap-v3/UniswapV3Plugin.unit.test.ts:122-143)

### Requirement: Permissioned wrapper functions

`mint`, `increaseLiquidity`, `decreaseLiquidity`, `collect`, and `burn` wrappers SHALL require `MANAGE_POSITIONS_PERMISSION` on the caller, execute the same actions as their preview counterparts via `dao.execute` with a tagged, nonce-derived call ID, and emit lifecycle events (`PositionMinted`, `LiquidityIncreased`, `LiquidityDecreased`, `FeesCollected`, `PositionBurned`). (src: src/plugins/uniswap-v3/UniswapV3Plugin.sol:232-317)

#### Scenario: Unauthorized caller rejected

- **WHEN** an address without `MANAGE_POSITIONS_PERMISSION` calls any lifecycle wrapper
- **THEN** the call SHALL revert with the OSx `DaoUnauthorized` error (test: test/plugins/uniswap-v3/UniswapV3Plugin.unit.test.ts:154-158,215-218)

#### Scenario: Operation nonce strictly increases

- **WHEN** a wrapper executes
- **THEN** `_opNonce` SHALL increment and the call ID SHALL be `keccak256(tag ++ nonce)` with a per-operation tag such as `"UNI_V3_MINT:"` (src: src/plugins/uniswap-v3/UniswapV3Plugin.sol:367-372)

### Requirement: Inflow-only token allowlist

When `allowlistEnforced` is true, `mint` and `increaseLiquidity` (and their previews) SHALL revert with `TokenNotAllowed(token)` for any position token not on the allowlist. `decreaseLiquidity`, `collect`, and `burn` SHALL NOT be allowlist-gated, so existing positions remain manageable after a token is delisted. (src: src/plugins/uniswap-v3/UniswapV3Plugin.sol:79-80,126-128,363-365)

#### Scenario: Mint with unlisted token rejected

- **GIVEN** the allowlist is enforced and `token1` is not allowed
- **WHEN** a mint is attempted
- **THEN** the call SHALL revert with `TokenNotAllowed(token1)` (test: test/plugins/uniswap-v3/UniswapV3Plugin.unit.test.ts:221-234)

#### Scenario: Enforcement is one-way

- **GIVEN** `allowlistEnforced` is false
- **WHEN** `setAllowedToken(token, true)` is called (requires `MANAGE_ALLOWLIST_PERMISSION`)
- **THEN** `allowlistEnforced` SHALL become `true` and no code path SHALL ever set it back to `false` short of a plugin upgrade (src: src/plugins/uniswap-v3/UniswapV3Plugin.sol:339-341)

### Requirement: Position manager address is vote-updatable

`setPositionManager(newManager)` SHALL require `UPDATE_POSITION_MANAGER_PERMISSION`, reject the zero address with `ZeroAddress()`, and emit `PositionManagerUpdated(previous, newManager)`. (src: src/plugins/uniswap-v3/UniswapV3Plugin.sol:322-329)

#### Scenario: Update and event

- **WHEN** the DAO executes `setPositionManager(valid)`
- **THEN** `positionManager` SHALL change and `PositionManagerUpdated` SHALL be emitted with old and new addresses (test: test/plugins/uniswap-v3/UniswapV3Plugin.unit.test.ts:254-267)

### Requirement: ERC20-only pools

The plugin SHALL build all NPM actions with `value: 0`; native ETH is not a supported pool currency for V3 positions (WETH must be used). (src: src/plugins/uniswap-v3/UniswapV3Plugin.sol:354-361; docs/plugins/UNISWAP_V3.md)

#### Scenario: No ETH value on any action

- **WHEN** any preview helper builds an `Action[]`
- **THEN** every action's `value` SHALL be `0`

### Requirement: Installation permission set

`UniswapV3PluginSetup.prepareInstallation` SHALL decode `(address positionManager, address[] initialAllowlist)`, deploy a UUPS proxy, and grant exactly five permissions: `EXECUTE_PERMISSION` (plugin on DAO), and `MANAGE_POSITIONS`, `UPDATE_POSITION_MANAGER`, `MANAGE_ALLOWLIST`, `UPGRADE_PLUGIN` (DAO on plugin). `prepareUninstallation` SHALL revoke the same five. `prepareUpdate` SHALL always revert with `InvalidUpdatePath` (single build). (src: src/plugins/uniswap-v3/UniswapV3PluginSetup.sol:27-142)

#### Scenario: Install grants five permissions

- **WHEN** the PluginSetupProcessor applies the installation
- **THEN** the five grants above SHALL be applied and no others (src: src/plugins/uniswap-v3/UniswapV3PluginSetup.sol:47-85)
