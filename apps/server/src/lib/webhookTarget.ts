import { lookup } from 'node:dns/promises';
import { request } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { webhookAllowPrivate } from 'globals';

/// Where a webhook may post: `https` to a public address only (unless
/// `WEBHOOK_ALLOW_PRIVATE=1`), checked after the DNS lookup, and the request
/// connects to exactly the address that was checked. No redirects are
/// followed; the body of the answer is never read.

export const TIMEOUT_MS = 10_000;

/// Not reachable on the internet: private, loopback, link-local, CGNAT,
/// multicast, reserved and documentation ranges, and the IPv6 forms that
/// carry an IPv4 address (mapped, NAT64, 6to4, Teredo).
const blocked = new BlockList();
for (const [net, prefix] of [
	['0.0.0.0', 8],
	['10.0.0.0', 8],
	['100.64.0.0', 10],
	['127.0.0.0', 8],
	['169.254.0.0', 16],
	['172.16.0.0', 12],
	['192.0.0.0', 24],
	['192.0.2.0', 24],
	['192.88.99.0', 24],
	['192.168.0.0', 16],
	['198.18.0.0', 15],
	['198.51.100.0', 24],
	['203.0.113.0', 24],
	['224.0.0.0', 4],
	['240.0.0.0', 4],
] as const) {
	blocked.addSubnet(net, prefix, 'ipv4');
}
for (const [net, prefix] of [
	['2001::', 23],
	['2001:db8::', 32],
	['2002::', 16],
	['3fff::', 20],
] as const) {
	blocked.addSubnet(net, prefix, 'ipv6');
}
// IPv6 outside global unicast (loopback, ::, mapped, ULA, link-local,
// multicast, 64:ff9b::/96 ...) is refused as a whole.
const globalUnicast = new BlockList();
globalUnicast.addSubnet('2000::', 3, 'ipv6');

export function isPublicAddress(address: string): boolean {
	const family = isIP(address);
	if (family === 4) return !blocked.check(address, 'ipv4');
	if (family === 6) {
		return (
			globalUnicast.check(address, 'ipv6') &&
			!blocked.check(address, 'ipv6')
		);
	}
	return false;
}

/// Why a target was refused or a request failed; the code is all that is
/// stored and shown.
export class TargetError extends Error {
	constructor(readonly code: 'url' | 'dns' | 'private') {
		super(code);
	}
}

export type Target = { url: URL; address: string; family: number };

// The lookup (getaddrinfo) runs on libuv's thread pool, which fs and crypto
// share (4 threads): at most two at once, so that a name server that never
// answers cannot take all of it.
const MAX_LOOKUPS = 2;
let lookups = 0;
const queue: (() => void)[] = [];
async function resolve(host: string) {
	while (lookups >= MAX_LOOKUPS)
		await new Promise<void>((r) => queue.push(r));
	lookups++;
	try {
		return await lookup(host, { all: true });
	} finally {
		lookups--;
		queue.shift()?.();
	}
}

/// Checks `raw` and resolves its host once. Every address the name has must
/// be public, so that no answer order picks a private one.
export async function checkTarget(raw: string): Promise<Target> {
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		throw new TargetError('url');
	}
	if (url.protocol !== 'https:' || url.username || url.password) {
		throw new TargetError('url');
	}
	const host = url.hostname.replace(/^\[|\]$/g, '');
	const addresses = isIP(host)
		? [{ address: host, family: isIP(host) }]
		: await resolve(host).catch(() => {
				throw new TargetError('dns');
			});
	if (!addresses.length) throw new TargetError('dns');
	if (
		!webhookAllowPrivate() &&
		addresses.some((a) => !isPublicAddress(a.address))
	) {
		throw new TargetError('private');
	}
	return { url, ...addresses[0] };
}

/// POSTs `body` to the checked target and answers the HTTP status. The
/// connection goes to `target.address` (TLS still checks the certificate for
/// the host name); a redirect is just its status. Rejects on a network or
/// TLS error and after `TIMEOUT_MS` in total.
export function post(
	target: Target,
	headers: Record<string, string>,
	body: string
): Promise<number> {
	const { address, family } = target;
	return new Promise((resolve, reject) => {
		const req = request(
			target.url,
			{
				method: 'POST',
				headers: {
					'content-type': 'application/json',
					'content-length': Buffer.byteLength(body),
					'user-agent': 'WireVault-Webhook',
					...headers,
				},
				lookup: (_host, options, callback) =>
					options.all
						? callback(null, [{ address, family }])
						: callback(null, address, family),
				signal: AbortSignal.timeout(TIMEOUT_MS),
			},
			(response) => {
				response.destroy();
				resolve(response.statusCode ?? 0);
			}
		);
		req.on('error', reject);
		req.end(body);
	});
}

/// A short class of a failed request: `timeout`, the error code of Node
/// (`ECONNREFUSED`, `DEPTH_ZERO_SELF_SIGNED_CERT`, ...) or `network`. Never
/// the message, which may name the address.
export function errorClass(error: unknown): string {
	if (error instanceof TargetError) return error.code;
	const e = error as { name?: string; code?: unknown } | null;
	if (e?.name === 'AbortError' || e?.name === 'TimeoutError')
		return 'timeout';
	return typeof e?.code === 'string' ? e.code.slice(0, 32) : 'network';
}
