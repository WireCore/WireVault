import { FastifyReply } from 'fastify';
import { ErrorCodes } from 'utils/ErrorCodes';

/// An error that reaches the client as a status code and an error code.
/// Everything else becomes a 500 without details in the error handler,
/// because a stack trace is nothing that belongs on the wire.
export class HttpError extends Error {
	constructor(
		readonly status: number,
		readonly code: ErrorCodes,
		readonly detail?: string,
		/// Extra fields for the response body, e.g. `{ current }` on 409 S-CF.
		readonly body?: object
	) {
		super(code);
	}
}

export function sendError(reply: FastifyReply, error: unknown) {
	if (error instanceof HttpError) {
		return reply
			.status(error.status)
			.send({ ...error.body, code: error.code, detail: error.detail });
	}
	reply.log.error(error);
	return reply.status(500).send({ code: 'INTERNAL' });
}

/// Decodes standard base64 to exactly `bytes` bytes, or throws 400 V-IP.
export function fromBase64(
	value: string,
	field: string,
	bytes: number
): Uint8Array<ArrayBuffer> {
	const decoded = Buffer.from(value, 'base64');
	// Buffer.from discards what is not base64; a value that does not round-trip
	// was not base64.
	if (decoded.toString('base64') !== value || decoded.length !== bytes) {
		throw new HttpError(
			400,
			ErrorCodes.INVALID_PAYLOAD,
			`${field} must be ${bytes} bytes of base64`
		);
	}
	// Prisma wants a Uint8Array on its own ArrayBuffer, not a pooled Buffer.
	return new Uint8Array(decoded);
}

export const toBase64 = (bytes: Uint8Array) =>
	Buffer.from(bytes).toString('base64');
