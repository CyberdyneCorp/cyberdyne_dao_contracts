# Payroll

## Purpose

Automated monthly salary payouts from the DAO treasury. Governance manages the recipient roster; anyone can crank `executePayroll` on or after the configured pay day, once per calendar month. Salary transfers are mandatory (`allowFailureMap = 0` on the salary legs): a failing transfer reverts the whole page and leaves the period open to retry, so a period is never marked paid unless every salary in it actually paid (audit H-01). Only the optional keeper bounty is a failable leg.

## Requirements

### Requirement: Initialization and pay day constraints

`initialize(dao, payDayOfMonth)` SHALL reject pay days outside 1–28 with `InvalidPayDayOfMonth` (sidestepping month-length edge cases), seed `maxRecipients = 300`, and deploy a `SafeTransferHelper`. `setPayDayOfMonth` (vote-gated) SHALL enforce the same 1–28 bound. Reinitializers `initializeV2` (backfills max recipients) and `initializeV3` (backfills the transfer helper) SHALL be permissionless and idempotent. (src: src/plugins/payroll/PayrollPlugin.sol:99-134,246-251)

#### Scenario: Day 29 rejected

- **WHEN** `initialize` or `setPayDayOfMonth` receives day 0 or day 29
- **THEN** the call SHALL revert with `InvalidPayDayOfMonth(day)`

### Requirement: Vote-gated recipient roster with soft deletes

`addRecipient`, `removeRecipient`, `reactivateRecipient`, and `setAmount` SHALL require `MANAGE_PAYROLL_PERMISSION` and be frozen while a paginated payout is in flight (`PayrollMidPagination`, audit M-03). Removal SHALL soft-delete (slot preserved for indexer FK stability); a soft-deleted payee SHALL be re-enrolled only via `reactivateRecipient` (which reuses the slot and emits `RecipientAdded`, not a distinct event). Duplicate payees SHALL be rejected with `RecipientAlreadyExists`; the roster is capped by `maxRecipients` (default 300, settable 1–1000 via `setMaxRecipients`, hard ceiling `MAX_RECIPIENTS_CEILING = 1000`). A recipient's `token = address(0)` SHALL denote native ETH salary. (src: src/plugins/payroll/PayrollPlugin.sol:140-265)

#### Scenario: Re-adding a removed payee

- **GIVEN** a payee was removed (soft-deleted)
- **WHEN** `addRecipient(payee, ...)` is called again
- **THEN** it SHALL revert with `RecipientAlreadyExists(payee)`; `reactivateRecipient` SHALL restore the slot with new token/amount/description (L-02) (test: test/plugins/payroll/PayrollPlugin.unit.test.ts:1083-1114)

#### Scenario: Mid-pagination freeze

- **GIVEN** a multi-page payout has settled its first page but not finished the period
- **WHEN** `addRecipient`/`removeRecipient`/`reactivateRecipient`/`setAmount` is called
- **THEN** it SHALL revert with `PayrollMidPagination` (M-03); `setRecipientDescription`, `setPayDayOfMonth`, and `setMaxRecipients` are NOT frozen (test: test/plugins/payroll/PayrollPlugin.unit.test.ts:637-665)

### Requirement: Permissionless once-per-month crank

`executePayroll()` (single page of up to 100, reverting `PayrollExceedsSinglePage` if more remain) and `executePayrollPage(maxCount)` (cursor-driven pagination, `PageSizeZero` on 0, clamped to 100) SHALL be callable by anyone. Eligibility: the current period (`year*12 + month` from the vendored BokkyPooBah date library) must exceed `lastPayoutPeriod` (`AlreadyPaidThisPeriod` otherwise) and the day of month must be ≥ `payDayOfMonth` (`NotYetDueThisMonth` otherwise). Skipped months are never back-paid by a later crank. (src: src/plugins/payroll/PayrollPlugin.sol:386-466,541-546)

#### Scenario: Second crank same month rejected

- **GIVEN** the period was fully paid
- **WHEN** `executePayroll` is called again in the same month
- **THEN** it SHALL revert with `AlreadyPaidThisPeriod(period)` (test: test/plugins/payroll/PayrollPlugin.unit.test.ts:509-528)

#### Scenario: All-inactive tail completes the period

- **GIVEN** pagination reached a tail of only soft-deleted recipients
- **WHEN** the next page runs
- **THEN** the period SHALL complete (cursor reset, `lastPayoutPeriod` set, `PayrollPeriodCompleted` emitted) rather than revert (L-03) (test: test/plugins/payroll/PayrollPlugin.unit.test.ts:616-635)

### Requirement: Mandatory salary transfers

Salary legs SHALL run with their `allowFailureMap` bits cleared: ERC20 salaries route through the `SafeTransferHelper` two-action pattern (approve + `safeTransfer`) so false-returning tokens revert (M-04); native ETH salaries are single value-transfer actions. Cursor and period state are written before the external call (effects-before-interactions); a failed salary reverts the page and rolls all of it back, leaving the period retryable (H-01). `PayrollExecuted(period, count, failureMap)` SHALL be emitted per settled page. (src: src/plugins/payroll/PayrollPlugin.sol:472-578)

#### Scenario: One failing salary reverts the page

- **GIVEN** the treasury cannot cover one salary in the page
- **WHEN** the crank settles the page
- **THEN** the entire batch SHALL revert, no recipient SHALL be paid, and the period SHALL remain open (test: test/plugins/payroll/PayrollPlugin.unit.test.ts:667-694,761-805)

### Requirement: Capped, failable keeper bounty

`setKeeperBounty(token, perCrank, maxPerPeriod)` SHALL require `UPDATE_BOUNTY_PERMISSION` and reject `maxPerPeriod < perCrank` when enabled (`InvalidBountyConfig`, L-04); `perCrank = 0` disables. The bounty SHALL be paid to `msg.sender` only on a full page (100 recipients) or the final page of a period (L-01), clipped to the per-period cap, and SHALL be the only action whose `allowFailureMap` bit is set — a failing bounty never blocks salaries, and `KeeperBountyPaid` is emitted only when the bounty leg actually succeeded (H-02). (src: src/plugins/payroll/PayrollPlugin.sol:272-289,483-535,605-615)

#### Scenario: Partial page earns no bounty

- **GIVEN** a page smaller than 100 that does not finish the period
- **WHEN** it settles
- **THEN** the bounty amount SHALL be 0 (test: test/plugins/payroll/PayrollPlugin.unit.test.ts:875-899)

### Requirement: Vote-gated skipped-month recovery

`previewForcePayPeriodActions(period)` (view) and `executeForcePayPeriod(period)` (requires `MANAGE_PAYROLL_PERMISSION`) SHALL settle a missed past period as a single fully-mandatory batch, rejecting: current/future periods (`ForcePeriodNotPast`), periods at or before `lastPayoutPeriod` or already force-paid (`ForcePeriodAlreadySettled`), periods older than `MAX_FORCE_BACK_MONTHS = 12` (`ForcePeriodTooOld`), and rosters over one page (`PayrollExceedsSinglePage`). `forcePaidPeriod[period]` SHALL be set before execution and `ForcePeriodPaid(period)` emitted (M-02). (src: src/plugins/payroll/PayrollPlugin.sol:307-376)

#### Scenario: Double force-pay rejected

- **WHEN** `executeForcePayPeriod` is called for an already force-paid period
- **THEN** it SHALL revert with `ForcePeriodAlreadySettled(period)` (test: test/plugins/payroll/PayrollPlugin.unit.test.ts:1046-1081)

### Requirement: Installation permission set

`PayrollPluginSetup.prepareInstallation` SHALL decode `(uint8 payDayOfMonth)`, deploy a UUPS proxy, and grant exactly four permissions: `EXECUTE_PERMISSION` (plugin on DAO), and `MANAGE_PAYROLL`, `UPGRADE_PLUGIN`, `UPDATE_BOUNTY` (DAO on plugin). `prepareUninstallation` SHALL revoke the same four; `prepareUpdate` SHALL always revert with `InvalidUpdatePath`. (src: src/plugins/payroll/PayrollPluginSetup.sol:29-122; test: test/plugins/PluginSetup.unit.test.ts:103-120)

#### Scenario: Install grants four permissions

- **WHEN** the PluginSetupProcessor applies the installation
- **THEN** the four grants above SHALL be applied and no others

### Requirement: No custody invariants

The plugin SHALL hold no ERC20 or ETH balances, `lastPayoutPeriod` SHALL be monotonic, `recipientCount <= MAX_RECIPIENTS()`, and `payoutCursor <= recipientCount`. (src: test/invariants/Payroll.invariant.t.sol:157-190)

#### Scenario: Invariant suite

- **WHEN** the Foundry handler exercises randomized roster mutations and cranks
- **THEN** all custody, monotonicity, and bound properties SHALL hold
