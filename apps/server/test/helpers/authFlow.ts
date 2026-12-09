import { createHmac } from 'node:crypto';

/// RFC 6238: HMAC-SHA1, 6 digits, 30 s, secret from the otpauth URI (base32).
export function totp(uri: string, offsetSteps = 0): string {
	const base32 = new URL(uri).searchParams.get('secret')!;
	const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
	let bits = '';
	for (const c of base32.toUpperCase().replace(/=+$/, '')) {
		bits += alphabet.indexOf(c).toString(2).padStart(5, '0');
	}
	const key = Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)));
	const counter = Buffer.alloc(8);
	counter.writeBigUInt64BE(
		BigInt(Math.floor(Date.now() / 30_000) + offsetSteps)
	);
	const mac = createHmac('sha1', key).update(counter).digest();
	const o = mac[19] & 0xf;
	const code = (mac.readUInt32BE(o) & 0x7fffffff) % 1_000_000;
	return String(code).padStart(6, '0');
}

/// `name=value` pairs of the Set-Cookie headers, merged into a cookie header.
export function cookies(
	response: { headers: Record<string, unknown> },
	old = ''
) {
	const jar = new Map(
		old
			.split('; ')
			.filter(Boolean)
			.map((c) => c.split(/=(.*)/s).slice(0, 2) as [string, string])
	);
	for (const line of [response.headers['set-cookie']].flat()) {
		if (!line) continue;
		const [pair] = (line as string).split(';');
		const [name, value] = pair.split(/=(.*)/s);
		if (value === '') jar.delete(name);
		else jar.set(name, value);
	}
	return [...jar].map(([n, v]) => `${n}=${v}`).join('; ');
}
