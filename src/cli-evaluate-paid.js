/**
 * Controlled paid evaluation runner (fail-closed).
 *
 * Miner USDC ceiling: TALLYMARK_SPEND_CEILING_USD
 * Network fee ceiling: TALLYMARK_GAS_CEILING_USD (required; no unbounded bypass)
 *
 * Does not sign or pay unless an audited settlement callback is provided and
 * operator approval flags are set.
 */

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { createTelegraphAdapter } from './adapters/telegraph.js';
import {
  createPaymentHandler,
  inspectWalletAvailability,
  selectPaymentOption,
} from './payment/handler.js';
import {
  createGasLedger,
  assertGasBudget,
  planRailFeeBudget,
  recordFromReceipt,
} from './payment/gas.js';
import { selectBoundedPayment } from './payment/escrow.js';

const CEILING = Number(process.env.TALLYMARK_SPEND_CEILING_USD ?? '0');
const GAS_CEILING = Number(process.env.TALLYMARK_GAS_CEILING_USD ?? '');
const APPROVED = process.env.TALLYMARK_OPERATOR_APPROVED === '1';
const APPROVAL_TOKEN = process.env.TALLYMARK_APPROVAL_TOKEN ?? null;
const OUT = process.argv[2] ?? 'reports/runs/paid-eval-corporate-registry.json';
const ETH_USD = process.env.TALLYMARK_ETH_USD != null ? Number(process.env.TALLYMARK_ETH_USD) : null;
const GAS_ESTIMATE_USD =
  process.env.TALLYMARK_GAS_ESTIMATE_USD != null ? Number(process.env.TALLYMARK_GAS_ESTIMATE_USD) : null;

const PREFERRED_MINER_IDS = ['774921', '4433', '77393', '6164', '83159274', '1900999000'];
const PLAN_JSON = process.env.TALLYMARK_PLAN_JSON ?? null;
const PREFERRED_SCHEME = process.env.TALLYMARK_PREFERRED_SCHEME ?? 'escrow';
const SETTLEMENT = process.env.TALLYMARK_SETTLEMENT ?? null;

const casesDoc = JSON.parse(
  await readFile(new URL('../benchmarks/real/corporate-registry-v2.json', import.meta.url), 'utf8'),
);
const rawCases = Array.isArray(casesDoc) ? casesDoc : (casesDoc.cases ?? []);
const realCases = rawCases.filter((c) => c.kind === 'real_reference');
if (!realCases.length) {
  fail('no real_reference cases in benchmarks/real/corporate-registry-v2.json');
  process.exit(2);
}
let preferredMinerIds = PREFERRED_MINER_IDS;
if (PLAN_JSON) {
  const plan = JSON.parse(await readFile(PLAN_JSON, 'utf8'));
  const ids = plan.minerIds ?? (plan.candidateMiners ?? []).map((m) => m.id);
  if (!Array.isArray(ids) || !ids.length) {
    fail(`TALLYMARK_PLAN_JSON (${PLAN_JSON}) has no candidate miner ids`);
    process.exit(2);
  }
  preferredMinerIds = ids.map(String);
}

function fail(msg) {
  console.error(`PREFLIGHT FAIL: ${msg}`);
  process.exitCode = 2;
}

console.error('=== TALLYMARK paid evaluation preflight ===');
console.error(`Miner ceiling: $${CEILING}`);
console.error(`Gas ceiling: ${Number.isFinite(GAS_CEILING) ? '$' + GAS_CEILING : '(unset)'}`);
if (!['escrow', 'exact'].includes(PREFERRED_SCHEME)) {
  fail(`unsupported TALLYMARK_PREFERRED_SCHEME '${PREFERRED_SCHEME}' (expected escrow or exact)`);
  process.exit(2);
}
let settlementFn = null;
if (SETTLEMENT) {
  if (SETTLEMENT !== 'x402-exact-base-sepolia') {
    fail(`unsupported TALLYMARK_SETTLEMENT '${SETTLEMENT}' (expected x402-exact-base-sepolia)`);
    process.exit(2);
  }
  const { createExactBaseSepoliaSettle } = await import('./payment/settle-x402.js');
  try {
    settlementFn = createExactBaseSepoliaSettle();
  } catch (e) {
    fail(`settlement wiring failed: ${e.message}`);
    process.exit(2);
  }
  console.error('Settlement wired: audited x402 exact on eip155:84532 (scoped signing only).');
} else {
  console.error('No settlement function wired: the handler will refuse to sign (safety gate).');
}

if (!APPROVED) {
  fail('TALLYMARK_OPERATOR_APPROVED=1 is required');
  process.exit(2);
}
if (!(CEILING > 0)) {
  fail('TALLYMARK_SPEND_CEILING_USD must be a positive number');
  process.exit(2);
}
if (!Number.isFinite(GAS_CEILING) || GAS_CEILING < 0) {
  fail('TALLYMARK_GAS_CEILING_USD is required (hard network-fee limit; no unbounded bypass)');
  process.exit(2);
}

const wallet = inspectWalletAvailability();
if (!wallet.hasKey) {
  const report = {
    status: 'blocked_preflight',
    reason: 'No funded test wallet credentials available',
    minerCeilingUsd: CEILING,
    gasCeilingUsd: GAS_CEILING,
    paidRequestsExecuted: false,
  };
  await mkdir(dirname(OUT), { recursive: true });
  await writeFile(OUT, JSON.stringify(report, null, 2), 'utf8');
  console.error(JSON.stringify(report, null, 2));
  process.exit(2);
}

const probeAdapter = createTelegraphAdapter();
const sample = realCases[0];
const challengeProbe = await probeAdapter.probePaymentChallenge(
  'CORPORATE_REGISTRY_LOOKUP_GENERAL',
  sample.params,
);
if (challengeProbe.status !== 402) {
  fail(`Expected 402 challenge, got ${challengeProbe.status}`);
  process.exit(2);
}

const selected = selectPaymentOption(challengeProbe.challenge, PREFERRED_SCHEME);
if (!selected.ok) {
  fail(selected.reason);
  process.exit(2);
}
const bounded = selectBoundedPayment([selected.selected]);
if (!bounded.ok) {
  fail(bounded.reason || 'no bounded payment rail');
  process.exit(2);
}

let nextGasEstimate = 0;
let depositGasUsd = 0;
if (bounded.scheme === 'escrow') {
  if (process.env.TALLYMARK_ESCROW_BALANCE_USD == null) {
    fail('Escrow rail selected but TALLYMARK_ESCROW_BALANCE_USD is unset — verify deposit before run');
    process.exit(2);
  }
  const bal = Number(process.env.TALLYMARK_ESCROW_BALANCE_USD);
  if (!(bal >= CEILING)) {
    fail(`Escrow balance $${bal} < miner ceiling $${CEILING}`);
    process.exit(2);
  }
} else if (bounded.scheme === 'exact') {
  if (!Number.isFinite(GAS_ESTIMATE_USD) || GAS_ESTIMATE_USD < 0) {
    fail('exact rail requires TALLYMARK_GAS_ESTIMATE_USD (finite pre-execution per-request gas estimate in USD)');
    process.exit(2);
  }
  if (ETH_USD == null || !Number.isFinite(ETH_USD)) {
    fail('exact rail requires TALLYMARK_ETH_USD — receipts must reconcile against the gas ceiling');
    process.exit(2);
  }
}

try {
  const feePlan = planRailFeeBudget({
    scheme: bounded.scheme,
    nextEstimateUsd: bounded.scheme === 'exact' ? GAS_ESTIMATE_USD : 0,
    ethUsd: ETH_USD,
    escrowDepositGasUsd:
      process.env.TALLYMARK_ESCROW_DEPOSIT_GAS_USD != null
        ? Number(process.env.TALLYMARK_ESCROW_DEPOSIT_GAS_USD)
        : null,
  });
  nextGasEstimate = feePlan.nextEstimateUsd;
  depositGasUsd = feePlan.depositGasUsd;
} catch (e) {
  fail(e.message);
  process.exit(2);
}

const gasLedger = createGasLedger();
if (depositGasUsd > 0) {
  gasLedger.record({
    kind: 'escrow_deposit',
    gasUsd: depositGasUsd,
    note: 'declared via TALLYMARK_ESCROW_DEPOSIT_GAS_USD',
  });
}
assertGasBudget({
  spentGasUsd: gasLedger.combinedUsd(),
  ceilingGasUsd: GAS_CEILING,
  nextEstimateUsd: nextGasEstimate,
});

const paymentHandler = createPaymentHandler({
  remainingBudgetUsd: CEILING,
  settle: settlementFn,
  preferredScheme: PREFERRED_SCHEME,
});
const adapter = createTelegraphAdapter({
  allowPaid: true,
  operatorApproved: true,
  spendCeilingUsd: CEILING,
  approvalToken: APPROVAL_TOKEN,
});

const results = [];
let spent = 0;
let stopped = null;

for (const minerId of preferredMinerIds) {
  for (const c of realCases) {
    const remaining = CEILING - spent;
    if (remaining < 0.01 - 1e-9) {
      stopped = { reason: 'aggregate miner ceiling reached', spent, remaining };
      break;
    }
    try {
      assertGasBudget({
        spentGasUsd: gasLedger.combinedUsd(),
        ceilingGasUsd: GAS_CEILING,
        nextEstimateUsd: nextGasEstimate,
      });
    } catch (e) {
      stopped = { reason: e.message, spentGasUsd: gasLedger.combinedUsd() };
      break;
    }
    try {
      const out = await adapter.ask({
        intent: 'CORPORATE_REGISTRY_LOOKUP_GENERAL',
        params: c.params,
        minerId,
        paymentHandler: async (challenge) => {
          const sel = selectPaymentOption(challenge, PREFERRED_SCHEME);
          if (!sel.ok) throw new Error(sel.reason);
          if (sel.priceUsd > remaining + 1e-9) {
            throw new Error(`price ${sel.priceUsd} > remaining ${remaining}`);
          }
          return paymentHandler(challenge);
        },
      });
      spent += out.costUsd;
      if (out.receipt?.evmReceipt && ETH_USD != null) {
        const rec = recordFromReceipt(out.receipt.evmReceipt, { ethUsd: ETH_USD });
        if (rec.ok) gasLedger.record({ kind: 'per_request', ...rec, minerId, caseId: c.id });
        else {
          stopped = { reason: `gas receipt accounting failed: ${rec.reason}`, spent };
          results.push({ status: 'failed', minerId, caseId: c.id, error: stopped.reason });
          break;
        }
      } else if (bounded.scheme === 'exact') {
        gasLedger.record({
          kind: 'per_request_estimate',
          gasUsd: nextGasEstimate,
          minerId,
          caseId: c.id,
        });
      }
      results.push({
        status: 'success',
        minerId,
        caseId: c.id,
        costUsd: out.costUsd,
        responseHash: out.responseHash,
        receipt: out.receipt,
        rawResponse: out.rawResponse,
      });
    } catch (err) {
      results.push({ status: 'failed', minerId, caseId: c.id, error: err.message });
      if (/ceiling|budget|challenge rejected|cannot sign|settle\(\)|Network fee|refus/i.test(err.message)) {
        stopped = { reason: err.message, spent, spentGasUsd: gasLedger.totalUsd() };
        break;
      }
    }
  }
  if (stopped) break;
}

const successful = results.filter((r) => r.status === 'success');
const report = {
  status: successful.length ? 'partial_or_complete' : 'blocked_or_failed',
  paidRequestsExecuted: successful.length > 0,
  casesSource: 'benchmarks/real/corporate-registry-v2.json',
  realCaseCount: realCases.length,
  minerIdSource: PLAN_JSON ? PLAN_JSON : 'PREFERRED_MINER_IDS',
  spentUsd: spent,
  ceilingUsd: CEILING,
  gasCeilingUsd: GAS_CEILING,
  spentGasUsd: gasLedger.totalUsd(),
  escrowDepositGasUsd: gasLedger.depositUsd(),
  combinedGasUsd: gasLedger.combinedUsd(),
  gasLedger: gasLedger.entries(),
  remainingUsd: CEILING - spent,
  stopped,
  walletSource: wallet.source,
  selectedPaymentOption: selected.validated,
  boundedRail: bounded,
  results,
  note:
    successful.length === 0
      ? 'No paid responses. Settlement still requires audited settle(); safety gate preserved.'
      : 'Success ≠ reliability.',
};

await mkdir(dirname(OUT), { recursive: true });
await writeFile(OUT, JSON.stringify(report, null, 2), 'utf8');
console.error(JSON.stringify({ status: report.status, spentUsd: spent, spentGasUsd: report.spentGasUsd, successes: successful.length, stopped }, null, 2));
if (successful.length === 0) process.exitCode = 2;
