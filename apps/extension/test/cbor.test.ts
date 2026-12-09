// SPIKE (phase 0): throwaway passkey experiment, rebuilt in phase 3
import { expect, test } from 'vitest';
import { encodeCbor, type CborValue } from '../utils/cbor';

const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');

test('cbor encodes the COSE EC2 key layout', () => {
	const x32 = new Uint8Array(32).fill(0xaa);
	const y32 = new Uint8Array(32).fill(0xbb);
	const m = new Map<number, number | Uint8Array>([
		[-3, y32],
		[-2, x32],
		[-1, 1],
		[3, -7],
		[1, 2],
	]);
	expect(hex(encodeCbor(m))).toBe(
		'a5010203262001215820' + hex(x32) + '225820' + hex(y32)
	);
});

test('cbor sorts text keys by length and encodes scalars', () => {
	const m = new Map<string, CborValue>([
		['authData', 'x'],
		['attStmt', new Map()],
		['fmt', 'none'],
	]);
	expect(hex(encodeCbor(m))).toBe(
		'a3' +
			'63666d74' +
			'646e6f6e65' +
			'6761747453746d74a0' +
			'6861757468446174616178'
	);
	expect(hex(encodeCbor([true, 24, -25, 256]))).toBe(
		'84f5181838181901' + '00'
	);
});
