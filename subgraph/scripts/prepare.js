#!/usr/bin/env node
/**
 * Render subgraph.yaml from subgraph.template.yaml + config/<network>.json.
 *
 *   node scripts/prepare.js <network>        # base | arbitrum | mainnet | sepolia | base-sepolia
 *
 * Plugin addresses are auto-merged from the latest deployments/<chainId>-*.json
 * manifest (produced by the deploy script) when present, so you rarely hand-edit
 * addresses — deploy the DAO, then `npm run prepare -- <network>`. Config values
 * (network name, chainId, startBlock, and any addresses) are the fallback.
 *
 * Replaces the old hand-`sed` recipe. Fails loudly on missing addresses or
 * leftover placeholders so a half-filled manifest never ships.
 */
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const REPO = path.join(ROOT, "..");

const net = process.argv[2];
if (!net) {
  console.error("usage: node scripts/prepare.js <network>  (base | arbitrum | mainnet | sepolia | base-sepolia)");
  process.exit(1);
}

const cfgPath = path.join(ROOT, "config", `${net}.json`);
if (!fs.existsSync(cfgPath)) {
  console.error(`No config for "${net}". Available: ${fs.readdirSync(path.join(ROOT, "config")).map((f) => f.replace(".json", "")).join(", ")}`);
  process.exit(1);
}
const cfg = JSON.parse(fs.readFileSync(cfgPath, "utf8"));

// Auto-merge plugin addresses from the most recent deployment manifest for this chain.
const addrs = {payroll: "", uniswap: "", uniswapV3: "", aave: "", costRegistry: "", ...(cfg.plugins || {})};
try {
  const dir = path.join(REPO, "deployments");
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.startsWith(`${cfg.chainId}-`) && f.endsWith(".json"))
    .map((f) => path.join(dir, f))
    .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
  if (files.length) {
    const d = JSON.parse(fs.readFileSync(files[0], "utf8"));
    addrs.payroll = d.payroll || addrs.payroll;
    addrs.uniswap = d.uniswapV4 || addrs.uniswap; // manifest key is uniswapV4
    addrs.uniswapV3 = d.uniswapV3 || addrs.uniswapV3;
    addrs.aave = d.aave || addrs.aave;
    addrs.costRegistry = d.costRegistry || addrs.costRegistry;
    console.log(`· merged plugin addresses from deployments/${path.basename(files[0])}`);
  }
} catch {
  /* no deployments dir — rely on config */
}

const sb = String(cfg.startBlock ?? 0);
const subs = {
  NETWORK: cfg.network,
  PAYROLL_ADDRESS: addrs.payroll,
  PAYROLL_START_BLOCK: sb,
  UNISWAP_ADDRESS: addrs.uniswap,
  UNISWAP_START_BLOCK: sb,
  UNISWAP_V3_ADDRESS: addrs.uniswapV3,
  UNISWAP_V3_START_BLOCK: sb,
  AAVE_ADDRESS: addrs.aave,
  AAVE_START_BLOCK: sb,
  COST_REGISTRY_ADDRESS: addrs.costRegistry,
  COST_REGISTRY_START_BLOCK: sb,
};

const missing = Object.entries(subs).filter(([, v]) => v == null || v === "").map(([k]) => k);
if (missing.length) {
  console.error(`Missing values: ${missing.join(", ")}`);
  console.error(`Deploy the DAO on ${net} (writes deployments/${cfg.chainId}-*.json) or set "plugins" in subgraph/config/${net}.json.`);
  process.exit(1);
}

const ZERO = "0x0000000000000000000000000000000000000000";
for (const [k, v] of Object.entries(addrs)) {
  if (v.toLowerCase?.() === ZERO) console.warn(`⚠ ${k} is the zero address — the subgraph will index nothing for it.`);
}

let tpl = fs.readFileSync(path.join(ROOT, "subgraph.template.yaml"), "utf8");
for (const [k, v] of Object.entries(subs)) tpl = tpl.split(`{{${k}}}`).join(v);

const leftover = tpl.match(/{{[^}]+}}/g);
if (leftover) {
  console.error(`Unsubstituted placeholders remain: ${[...new Set(leftover)].join(", ")}`);
  process.exit(1);
}

fs.writeFileSync(path.join(ROOT, "subgraph.yaml"), tpl);
console.log(`✓ wrote subgraph.yaml for ${cfg.network} (chainId ${cfg.chainId}, startBlock ${sb})`);
