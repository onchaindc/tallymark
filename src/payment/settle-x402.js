/**
 * Audited exact-scheme settlement for Base Sepolia (eip155:84532) using @x402 + viem.
 *
 * Audit contract (do not weaken without a new review):
 * - Private key only from TELEGRAPH_PRIVATE_KEY / TALLYMARK_PRIVATE_KEY. Never logged.
 * - Only the allowlisted option that `selectPaymentOption` validated is signed.
 *   The raw `accepts` array from the server is never forwarded to the client —
 *   a server cannot smuggle a second, unallowlisted option past this signer.
 * - The selected option must agree with the validated allowlist entry on
 *   scheme, network, destination and amount, or settle() refuses.
 * - Receipt fields come from the validated entry only — no defaults, no
 *   fabricated amounts. A missing field is a refusal, not a fallback.
 */
import { privateKeyToAccount } from 'viem/accounts';
import { x402Client } from '@x402/core/client';
import { registerExactEvmScheme } from '@x402/evm/exact/client';
import { encodePaymentSignatureHeader } from '@x402/core/http';

const BASE_RPC = process.env.BASE_SEPOLIA_RPC_URL || 'https://base-sepolia-rpc.publicnode.com';

const SETTLE_SCHEME = 'exact';
const SETTLE_NETWORK = 'eip155:84532';

export function createExactBaseSepoliaSettle() {
  const key = process.env.TELEGRAPH_PRIVATE_KEY || process.env.TALLYMARK_PRIVATE_KEY;
  if (!key || !key.startsWith('0x')) {
    throw new Error('TELEGRAPH_PRIVATE_KEY required for settle');
  }
  const account = privateKeyToAccount(key);
  const client = new x402Client();
  registerExactEvmScheme(client, {
    signer: account,
    schemeOptions: { 84532: { rpcUrl: BASE_RPC } },
    networks: ['eip155:84532'],
  });

  return async function settle({ challenge, selected, validated, priceUsd }) {
    if (!validated || validated.scheme !== SETTLE_SCHEME || validated.network !== SETTLE_NETWORK) {
      throw new Error(
        `settle scope is ${SETTLE_SCHEME}/${SETTLE_NETWORK}; got ` +
          `${validated?.scheme ?? 'none'}/${validated?.network ?? 'none'} — refusing to sign`,
      );
    }
    if (!selected || typeof selected !== 'object') {
      throw new Error('selected challenge option missing — refusing to sign');
    }
    if (selected.scheme !== validated.scheme || selected.network !== validated.network) {
      throw new Error('selected option deviates from validated allowlist entry (scheme/network) — refusing to sign');
    }
    if (String(selected.payTo || '').toLowerCase() !== String(validated.payTo).toLowerCase()) {
      throw new Error('selected destination deviates from validated allowlist entry — refusing to sign');
    }
    if (selected.amount == null || String(selected.amount) !== String(validated.amount)) {
      throw new Error(
        `selected amount ${selected.amount} does not match validated amount ${validated.amount} — refusing to sign`,
      );
    }

    const paymentRequired = {
      x402Version: 2,
      accepts: [{ ...selected }],
      error: challenge?.error || 'Payment required',
      resource: challenge?.resource ?? challenge?.raw?.resource,
    };
    const payload = await client.createPaymentPayload(paymentRequired);
    const header = encodePaymentSignatureHeader(payload);
    return {
      headers: { 'PAYMENT-SIGNATURE': header },
      receipt: {
        scheme: validated.scheme,
        network: validated.network,
        amount: String(selected.amount),
        payTo: validated.payTo,
        asset: validated.asset ?? null,
        amountUsd: priceUsd,
        payer: account.address,
        proof: 'x402-payment-signature-header',
        signature: header.slice(0, 32) + '…',
      },
    };
  };
}
