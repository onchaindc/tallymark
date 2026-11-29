import test from 'node:test';
import assert from 'node:assert/strict';
import { selectPaymentOption, createPaymentHandler, ALLOWED_PAYMENT_OPTIONS } from '../../src/payment/handler.js';

const ALLOWED_EXACT = ALLOWED_PAYMENT_OPTIONS.find(
  (a) => a.scheme === 'exact' && a.network === 'eip155:84532',
);
const ALLOWED_ESCROW = ALLOWED_PAYMENT_OPTIONS.find((a) => a.scheme === 'escrow');

function challengeWith(...options) {
  return { accepts: options.map((o) => ({ ...o })) };
}

test('selectPaymentOption prefers escrow by default and exact when requested', () => {
  const challenge = challengeWith(ALLOWED_ESCROW, ALLOWED_EXACT);
  assert.equal(selectPaymentOption(challenge).validated.scheme, 'escrow');
  assert.equal(
    selectPaymentOption(challenge, 'escrow').validated.scheme,
    'escrow',
  );
  const exactPick = selectPaymentOption(challenge, 'exact');
  assert.equal(exactPick.validated.scheme, 'exact');
  assert.equal(exactPick.validated.network, 'eip155:84532');
});

test('settle scope refusals: escrow validated, missing option, deviating selection', async () => {
  process.env.TELEGRAPH_PRIVATE_KEY =
    '0x1111111111111111111111111111111111111111111111111111111111111111';
  try {
    const { createExactBaseSepoliaSettle } = await import('../../src/payment/settle-x402.js');
    const settle = createExactBaseSepoliaSettle();

    await assert.rejects(
      () => settle({ selected: ALLOWED_ESCROW, validated: ALLOWED_ESCROW, priceUsd: 0.01 }),
      /refusing to sign/,
    );
    await assert.rejects(
      () => settle({ selected: null, validated: ALLOWED_EXACT, priceUsd: 0.01 }),
      /refusing to sign/,
    );
    await assert.rejects(
      () =>
        settle({
          selected: { ...ALLOWED_EXACT, payTo: '0x0000000000000000000000000000000000000001' },
          validated: ALLOWED_EXACT,
          priceUsd: 0.01,
        }),
        /destination deviates/,
    );
    await assert.rejects(
      () =>
        settle({
          selected: { ...ALLOWED_EXACT, amount: '20000' },
          validated: ALLOWED_EXACT,
          priceUsd: 0.02,
        }),
        /amount .* does not match/,
    );
  } finally {
    delete process.env.TELEGRAPH_PRIVATE_KEY;
  }
});

test('handler passes the validated allowlist entry to settle', async () => {
  process.env.TELEGRAPH_PRIVATE_KEY =
    '0x1111111111111111111111111111111111111111111111111111111111111111';
  try {
    const seen = [];
    const handler = createPaymentHandler({
      settle: async (args) => {
        seen.push(args);
        return { receipt: { scheme: 'exact', network: 'eip155:84532', amount: '10000', payTo: ALLOWED_EXACT.payTo, proof: 'test' } };
      },
      preferredScheme: 'exact',
    });
    const challenge = challengeWith(ALLOWED_ESCROW, ALLOWED_EXACT);
    const result = await handler(challenge);
    assert.equal(result.receipt.scheme, 'exact');
    assert.equal(seen.length, 1);
    assert.equal(seen[0].validated.scheme, 'exact');
    assert.equal(seen[0].validated.payTo, ALLOWED_EXACT.payTo);
    assert.equal(seen[0].priceUsd, 0.01);
  } finally {
    delete process.env.TELEGRAPH_PRIVATE_KEY;
  }
});
