# ADR: Indexing & Data Architecture

**Status:** Accepted · **Date:** 2026-05-31

How the DAO's apps get on-chain data: what we index ourselves, what we consume
from third parties, where it's hosted, what it costs, and when (if ever) to run
our own indexing backend / nodes.

---

## Context

Two distinct data needs, often conflated:

1. **DAO-specific activity** — the DAO's own plugin events (payroll runs, LP
   ops, lending actions, cost payments). Small, bounded to our contracts.
2. **Protocol-wide market data** — Uniswap pool TVL/volume/fees/APR, price
   history, per-tick liquidity. Huge; spans every pool on a chain.

We already have, respectively:

| | Source | Scope | Owner |
|---|---|---|---|
| DAO activity | `subgraph/` (our subgraph) | Only our plugin contracts | **Us** |
| Market data | Uniswap's public subgraphs via The Graph gateway (per-chain) | Entire Uniswap protocol | Uniswap / community indexers |

> **Note:** `app.uniswap.org` does **not** use The Graph — it runs a private
> backend (`interface.gateway.uniswap.org`). The open subgraphs are the
> reusable alternative; their production gateway is closed to us.

## Decision

A **three-tier** model, adopting the cheapest tier that meets the need and
escalating only when scale forces it.

### Tier 1 — Consume The Graph decentralized network (CURRENT)

- **Market data:** query Uniswap's public V3/V4 subgraphs through
  `gateway.thegraph.com` with a funded API key. The frontend supports
  **per-chain subgraph URLs** (`PUBLIC_UNISWAP_<V>_SUBGRAPH_URL[_<chainId>]`),
  since each chain has its own subgraph.
- **DAO activity:** deploy **our** subgraph (`subgraph/`) per chain the DAO
  lives on (see "Deploying our subgraph").
- Infra to run: **none.**
- Risk: third-party indexer availability. We have hit dead deployments
  ("no allocations") and flaky ones ("bad indexers"). **Mitigation:** pick
  subgraphs with healthy active allocations (query The Graph's network subgraph
  to verify), and degrade gracefully when a query fails (the UI already treats a
  null result as "no data" rather than erroring).

### Tier 2 — Purpose-built indexer scoped to the DAO (WHEN PRODUCTIONIZING)

If/when we want our "own backend like Uniswap's", build a **lean** indexer that
tracks only the pools/tokens the DAO touches (a watchlist) — **not** all of
Uniswap. Tooling: **Ponder, Subsquid, or a custom subgraph.** Gives full schema
control and removes the third-party dependency, while indexing megabytes, not
terabytes.

- Infra: a small service + a **standard/archive RPC** (a paid provider is fine —
  see "Nodes").

### Tier 3 — Self-host graph-node + full Uniswap subgraphs (AVOID UNLESS NEEDED)

Only justified if protocol-wide analytics become a core product and we must
eliminate third-party reliance entirely.

- Infra: `graph-node` + Postgres + IPFS + an **archive RPC per chain**.
- Cost reality: indexing mainnet V3 from 2021 alone is hundreds of GB and weeks
  of initial sync — ×each chain. This is a dedicated ops commitment.

## Where we deploy *our* subgraph, and what it costs

Our subgraph is tiny (a handful of contracts from the DAO's install block) and
query volume is low (an inspector/treasury UI), so it lands in free/cheap tiers
everywhere:

| Target | What it is | Cost for our usage |
|---|---|---|
| **Goldsky** (repo default) | Managed subgraph hosting | Free tier easily covers us; scales with volume |
| **The Graph — Subgraph Studio** | Dev/testing endpoint | Free, rate-limited (good for staging) |
| **The Graph — decentralized network** | Production, decentralized | ~a few $ one-time gas to publish on Arbitrum One (+ optional curation signal); queries: free monthly tier (~100k), then ~$4 / 100k queries¹ |
| **Alchemy Subgraphs** | Managed hosting | Free tier available |
| **Self-hosted graph-node** | Our infra | Software free; ~a VPS + an archive/standard RPC |

¹ Verify current numbers at thegraph.com/studio — pricing changes.

**Recommendation:** Goldsky (or Studio dev endpoint) for now — effectively $0 at
our volume; revisit the decentralized network if we want censorship-resistant,
no-vendor hosting.

## Do we need an Ethereum / Base / Arbitrum node?

**You need *archive RPC access* per chain — not necessarily a node you run.**
graph-node (and Ponder/Subsquid) replay historical state, which requires an
*archive* endpoint.

- **Tiers 1–2:** no self-run nodes. Tier 1 uses The Graph's gateway; Tier 2
  points at a **paid archive provider** (Alchemy / QuickNode / Ankr).
- **Tier 3:** still typically a paid archive provider; **self-running** archive
  nodes (mainnet ~2–3 TB+, Base & Arbitrum large and fast-growing) is the most
  expensive option, justified only when provider query bills exceed hardware +
  ops cost.

## Deploying our subgraph (per chain)

`subgraph.yaml` is generated from `subgraph.template.yaml` + `config/<network>.json`:

```bash
cd subgraph
npm install
npm run prepare:manifest -- base        # auto-fills plugin addresses from deployments/8453-*.json
npm run build
npm run deploy:goldsky         # or deploy:studio
```

Supported networks: `mainnet`, `base`, `arbitrum` (`arbitrum-one`), `sepolia`,
`base-sepolia`. Set each config's `startBlock` to the DAO install block. See
[`../subgraph/README.md`](../subgraph/README.md).

## Consequences

- ✅ No infra to run today; per-chain market data + DAO subgraph are wired.
- ✅ Clear, costed escalation path; no premature graph-node/node spend.
- ⚠️ Tier 1 depends on third-party indexer health — monitor and keep fallbacks.
- ➡️ Revisit Tier 2 when query volume, custom analytics, or vendor-independence
  justify a purpose-built indexer (scoped to the DAO's pools, not all of Uniswap).
