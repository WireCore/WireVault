// SPIKE (phase 0): throwaway passkey experiment, rebuilt in phase 3
export type CborValue =
	| number
	| boolean
	| string
	| Uint8Array
	| CborValue[]
	| Map<number | string, CborValue>;

function head(major: number, n: number): number[] {
	if (n < 24) return [(major << 5) | n];
	if (n < 256) return [(major << 5) | 24, n];
	if (n < 65536) return [(major << 5) | 25, n >> 8, n & 0xff];
	// shortcut: no 32-bit lengths, nothing in the spike is that large
	throw new Error('CBOR value too large');
}

function concat(parts: Uint8Array[]): Uint8Array {
	const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
	let o = 0;
	for (const p of parts) {
		out.set(p, o);
		o += p.length;
	}
	return out;
}

/** Deterministic CBOR: shortest heads, map keys sorted by encoded length, then bytes. */
export function encodeCbor(value: CborValue): Uint8Array {
	if (typeof value === 'boolean') return Uint8Array.of(value ? 0xf5 : 0xf4);
	if (typeof value === 'number') {
		return Uint8Array.from(
			value >= 0 ? head(0, value) : head(1, -1 - value)
		);
	}
	if (typeof value === 'string') {
		const b = new TextEncoder().encode(value);
		return concat([Uint8Array.from(head(3, b.length)), b]);
	}
	if (value instanceof Uint8Array) {
		return concat([Uint8Array.from(head(2, value.length)), value]);
	}
	if (Array.isArray(value)) {
		return concat([
			Uint8Array.from(head(4, value.length)),
			...value.map(encodeCbor),
		]);
	}
	const entries = [...value].map(
		([k, v]) => [encodeCbor(k), encodeCbor(v)] as const
	);
	entries.sort(([a], [b]) => a.length - b.length || compareBytes(a, b));
	return concat([
		Uint8Array.from(head(5, entries.length)),
		...entries.flat(),
	]);
}

function compareBytes(a: Uint8Array, b: Uint8Array): number {
	for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] - b[i];
	return 0;
}
