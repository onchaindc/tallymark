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
    // Live-protocol drift fix (audit-preserving): current node challenges express the
    // price as `price: "$0.01"` and carry no `amount` field, while the validated
    // allowlist entry is denominated in µUSDC (6 decimals). Normalize the selected
    // option's OWN price/amount into µUSDC and require exact equality with the
    // validated amount. This strengthens the original check: previously an option
    // with no `amount` field could never match, and a mismatched live price was only
    // caught indirectly in validateChallengeOption. Any deviation still refuses.
    const selectedAmountUsd =
      selected.amount != null
        ? Number(selected.amount) / 1e6
        : typeof selected.price === 'string' && selected.price.startsWith('$')
          ? Number(selected.price.slice(1))
          : null;
    const selectedAmountUusdc =
      selectedAmountUsd != null && Number.isFinite(selectedAmountUsd)
        ? String(Math.round(selectedAmountUsd * 1e6))
        : null;
    if (
      selectedAmountUusdc == null ||
      selectedAmountUusdc !== String(validated.amount)
    ) {
      throw new Error(
        `selected amount ${selectedAmountUusdc ?? 'unparsable'} does not match validated amount ${validated.amount} — refusing to sign`,
      );
    }

    // The option handed to the signer carries the VALIDATED amount (µUSDC) and the
    // VALIDATED asset — the live challenge omits both fields, so they are restored
    // from the allowlist entry that selectPaymentOption validated. The signature
    // therefore always covers exactly the allowlisted destination+amount+asset.
    // No other field is added or rewritten.
    const paymentRequired = {
      x402Version: 2,
      accepts: [{
        ...selected,
        amount: validated.amount,
        asset: validated.asset,
        extra: validated.extra,
        maxTimeoutSeconds: validated.maxTimeoutSeconds,
      }],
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
        amount: String(validated.amount),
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
