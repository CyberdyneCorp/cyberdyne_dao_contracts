# Uniswap V4 Liquidity

## Purpose

Vote-gated Uniswap V4 LP lifecycle (mint / increase / decrease / collect / burn) as a `modifyLiquidities` pass-through on the v4-periphery PositionManager. The `UniswapV4Plugin` builds per-currency approval batches around a single `PositionManager.modifyLiquidities(unlockData, deadline)` call, guards MINT recipients so position NFTs can only be owned by the DAO, and treats native ETH (`address(0)`) as a first-class input and output currency. The governance path uses `previewModifyLiquiditiesActions`; the wrapper adds output-side slippage checks the preview cannot express.

## Requirements

### Requirement: LP wrapper validation

`modifyLiquidities(unlockData, deadline, inputCurrencies, maxIn, outputCurrencies, minOut)` SHALL require `MANAGE_POSITIONS_PERMISSION` and reject: expired deadlines (`DeadlineExpired`), mismatched array lengths on either side (`LengthMismatch`), an unset PositionManager (`PositionManagerUnset`), disallowed input or output currencies (`TokenNotAllowed`), and `unlockData` shorter than 64 bytes (`UnlockDataTooShort`). (src: src/plugins/uniswap-v4/UniswapV4Plugin.sol:297-332,431)

#### Scenario: PositionManager not configured

- **GIVEN** the plugin was initialized with `v4PositionManager = address(0)`
- **WHEN** `modifyLiquidities` or its preview is called
- **THEN** the call SHALL revert with `PositionManagerUnset` (test: test/plugins/uniswap-v4/UniswapV4Plugin.unit.test.ts:687-702)

### Requirement: MINT positions must be owned by the DAO

The plugin SHALL decode the `unlockData` action stream and, for every `MINT_POSITION` (opcode 0x02) action, revert with `MintRecipientMustBeDao(owner, dao)` when the encoded owner is not the DAO. Non-MINT opcodes SHALL be skipped. (src: src/plugins/uniswap-v4/UniswapV4Plugin.sol:428-450)

#### Scenario: Foreign recipient rejected on a real fork

- **GIVEN** a V4 mint batch whose encoded owner is not the DAO
- **WHEN** the wrapper or preview validates the batch
- **THEN** it SHALL revert with `MintRecipientMustBeDao` (test: test/plugins/uniswap-v4/UniswapV4Plugin.fork.test.ts:469-507; unit: test/plugins/uniswap-v4/UniswapV4Plugin.unit.test.ts:785-841)

### Requirement: Per-currency approval batch with resets

For each ERC20 input currency the batch SHALL contain 4 actions (ERC20 approve `maxIn[i]` to Permit2, Permit2 approve to the PositionManager, then both reset to zero after the modify call) around a single `PositionManager.modifyLiquidities(unlockData, deadline)` action — batch size is exactly `4 * erc20InputCount + 1`. (src: src/plugins/uniswap-v4/UniswapV4Plugin.sol:461-518)

#### Scenario: Zero residual allowance after mint

- **WHEN** a mint batch completes
- **THEN** both approval layers for every input currency SHALL be zero (test: test/plugins/uniswap-v4/UniswapV4Plugin.unit.test.ts:843-866)

### Requirement: Native ETH LP inputs and outputs

A native-ETH input (`address(0)`) SHALL contribute no approval actions; its `maxIn` amounts are summed and attached as `value` on the modify call. Native-ETH outputs SHALL be slippage-checked against the DAO's ether balance. (src: src/plugins/uniswap-v4/UniswapV4Plugin.sol:372-379,478,497,357-360)

#### Scenario: Mixed ETH + ERC20 inputs

- **WHEN** a batch has one native and one ERC20 input
- **THEN** only the ERC20 SHALL get the 4-action approval wrap and the ETH amount SHALL ride as call value (test: test/plugins/uniswap-v4/UniswapV4Plugin.unit.test.ts:915-941)

### Requirement: Output slippage enforcement (wrapper only)

The wrapper SHALL snapshot each output currency's DAO balance before execution and revert with `OutputShortfall(currency, received, minOut)` on any shortfall. `previewModifyLiquiditiesActions` SHALL validate deadline, lengths, PositionManager, input allowlist, and MINT recipients, but SHALL NOT include output allowlist or output slippage checks — a governance proposal built from the preview must append its own guard if output protection is required. (src: src/plugins/uniswap-v4/UniswapV4Plugin.sol:347-414; src/plugins/uniswap-v4/IUniswapV4Plugin.sol:99-105)

#### Scenario: Shortfall reverts the batch

- **GIVEN** a decrease/collect whose output lands below `minOut`
- **WHEN** the wrapper enforces outputs
- **THEN** the whole batch SHALL revert with `OutputShortfall` (test: test/plugins/uniswap-v4/UniswapV4Plugin.unit.test.ts:879-893)

### Requirement: LP operation nonce

Each LP execution SHALL derive its executor call ID from `keccak256("UNI_V4_LP:" ++ lpNonce)` using the pre-increment nonce, increment `lpNonce` (independent from `swapNonce`), and emit `LiquidityModified(lpNonce)` — note the emitted value is the post-increment nonce, one higher than the value used in the call ID. (src: src/plugins/uniswap-v4/UniswapV4Plugin.sol:319-331)

#### Scenario: Full lifecycle nonces

- **WHEN** mint → increase → decrease → collect → burn execute in sequence
- **THEN** `LiquidityModified` SHALL emit 1 through 5 while call IDs derive from 0 through 4 (test: test/plugins/uniswap-v4/UniswapV4Plugin.unit.test.ts:1007-1161)

### Requirement: Allowlist covers all LP currencies

When enforced, the allowlist SHALL gate every input currency (wrapper and preview) and every output currency (wrapper only) with `TokenNotAllowed`. (src: src/plugins/uniswap-v4/UniswapV4Plugin.sol:309,334-345,407-411)

#### Scenario: Disallowed output blocks wrapper

- **GIVEN** enforcement is on and an output currency is not allowed
- **WHEN** `modifyLiquidities` is called
- **THEN** it SHALL revert with `TokenNotAllowed` (test: test/plugins/uniswap-v4/UniswapV4Plugin.unit.test.ts:726-744)

### Requirement: No custody invariants

The plugin SHALL hold no ERC20 or ETH balances after any LP operation and `lpNonce` SHALL be strictly monotonic. (src: test/invariants/UniswapV4.invariant.t.sol:222-263)

#### Scenario: Real V4 position lifecycle on mainnet fork

- **WHEN** a real USDC/WETH V4 position is minted, decreased, collected, and burned
- **THEN** the position NFT and all proceeds SHALL belong to the DAO with zero plugin custody and zero residual allowance (test: test/plugins/uniswap-v4/UniswapV4Plugin.fork.test.ts:365-652)
