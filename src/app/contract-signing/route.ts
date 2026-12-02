import { randomBytes } from 'node:crypto';
import { cookies } from 'next/headers';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { contractSigningHtml } from '@/lib/contract-signing-view';
import { requestContractIdentityCode, verifyContractIdentity, readInvitedContract, signInvitedContract } from '@/lib/contract-workspace';
import { contractSigningRuntime } from '@/lib/contract-signing-runtime';
import { contractSecret, contractDigest, contractRecipient } from '@/lib/contract-workspace-policy';
export const dynamic = 'force-dynamic';
const cookieName = 'fai_contract_recipient';
const headers = { 'Cache-Control': 'private, no-store, max-age=0', 'Pragma': 'no-cache', 'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Permissions-Policy': 'camera=(), microphone=(), geolocation=()' };
const requestSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('CODE'), token: contractSecret, email: contractRecipient }).strict(),
  z.object({ action: z.literal('VERIFY'), token: contractSecret, code: z.string().max(20) }).strict(),
  z.object({ action: z.literal('READ') }).strict(),
  z.object({ action: z.literal('SIGN'), documentId: z.string().uuid(), contentHash: contractDigest,
    name: z.string().trim().min(2).max(160), consent: z.literal(true) }).strict(),
]);
export async function GET(request: Request) {
  if (new URL(request.url).search) return new Response('Invito non disponibile', { status: 404, headers });
  const nonce = randomBytes(18).toString('base64');
  return new Response(contractSigningHtml(nonce), { headers: { ...headers, 'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': "default-src 'none'; script-src 'nonce-" + nonce + "'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'" } });
}
export async function POST(request: Request) {
  try {
    if (request.headers.get('origin') !== new URL(process.env.APP_ORIGIN ?? '').origin
      || request.headers.get('content-type')?.split(';')[0] !== 'application/json'
      || ['cross-site', 'same-site'].includes(request.headers.get('sec-fetch-site') ?? '')) throw new Error('DENIED');
    const text = await request.text(); if (text.length > 4096) throw new Error('DENIED');
    const input = requestSchema.parse(JSON.parse(text)), store = await cookies();
    if (input.action === 'CODE') {
      const result = await requestContractIdentityCode(prisma, input, contractSigningRuntime());
      if (result.outcome === 'UNKNOWN') throw new Error('UNKNOWN');
      return Response.json({ accepted: true }, { headers });
    }
    if (input.action === 'VERIFY') {
      const verified = await verifyContractIdentity(prisma, input), view = await readInvitedContract(prisma, verified.grant);
      store.set(cookieName, verified.grant, { httpOnly: true, secure: new URL(request.url).protocol === 'https:', sameSite: 'strict', path: '/contract-signing', maxAge: 15 * 60 });
      return Response.json(view, { headers });
    }
    const grant = store.get(cookieName)?.value ?? '';
    if (input.action === 'READ') return Response.json(await readInvitedContract(prisma, grant), { headers });
    const result = await signInvitedContract(prisma, grant, input, contractSigningRuntime());
    store.set(cookieName, '', { httpOnly: true, sameSite: 'strict', path: '/contract-signing', maxAge: 0 });
    return Response.json(result, { headers });
  } catch {
    // No provider error, recipient, secret, code or document payload is logged.
    return Response.json({ error: 'Invito non disponibile. Verifica scadenza, destinatario e stato con il referente.' }, { status: 404, headers });
  }
}
