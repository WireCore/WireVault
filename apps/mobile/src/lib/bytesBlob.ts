/// A `Blob` held as bytes in memory, for what the client's Sends do with
/// `Blob` (`stores/sends.ts`, `lib/attachmentApi.ts`): React Native's Blob
/// takes no bytes ("Creating blobs from 'ArrayBuffer' … are not supported")
/// and has no `stream()`. Expo's `fetch` sends it as a body (it takes any
/// object with `arrayBuffer` and `type`). The parts are kept as given and
/// joined only when read.
export class BytesBlob {
	readonly type: string;
	readonly size: number;
	readonly #parts: Uint8Array[];

	constructor(parts: unknown[] = [], options: { type?: string } = {}) {
		const utf8 = new TextEncoder();
		this.#parts = parts.map((part) => {
			if (typeof part === 'string') return utf8.encode(part);
			if (part instanceof BytesBlob) return part.#joined();
			if (part instanceof ArrayBuffer) return new Uint8Array(part);
			if (ArrayBuffer.isView(part))
				return new Uint8Array(
					part.buffer,
					part.byteOffset,
					part.byteLength
				);
			throw new TypeError('BytesBlob takes text and bytes only');
		});
		this.size = this.#parts.reduce((sum, p) => sum + p.length, 0);
		this.type = options.type ?? '';
	}

	#joined() {
		const all = new Uint8Array(this.size);
		let at = 0;
		for (const p of this.#parts) {
			all.set(p, at);
			at += p.length;
		}
		return all;
	}

	async arrayBuffer() {
		return this.#joined().buffer;
	}

	async bytes() {
		return this.#joined();
	}

	async text() {
		return new TextDecoder().decode(this.#joined());
	}

	slice(start?: number, end?: number, type?: string) {
		return new BytesBlob([this.#joined().slice(start, end)], { type });
	}

	/// The parts one by one, as a browser's Blob streams.
	stream() {
		const parts = [...this.#parts];
		return new ReadableStream<Uint8Array>({
			pull(controller) {
				const next = parts.shift();
				if (next) controller.enqueue(next);
				else controller.close();
			},
		});
	}
}

/// True where `Blob` cannot be built from bytes (Hermes).
export function blobTakesNoBytes() {
	try {
		return typeof new Blob([new Uint8Array(1)]).stream !== 'function';
	} catch {
		return true;
	}
}
