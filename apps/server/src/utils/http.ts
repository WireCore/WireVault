import { FastifyReply } from 'fastify';
import { ErrorCodes } from 'utils/ErrorCodes';

/// An error that reaches the client as a status code and an error code.
/// Everything else becomes a 500 without details in the error handler,
/// because a stack trace is nothing that belongs on the wire.
export class HttpError extends Error {
	constructor(
		readonly status: number,
		readonly code: ErrorCodes,
		readonly detail?: string
	) {
		super(code);
	}
}

export function sendError(reply: FastifyReply, error: unknown) {
	if (error instanceof HttpError) {
		return reply
			.status(error.status)
			.send({ code: error.code, detail: error.detail });
	}
	reply.log.error(error);
	return reply.status(500).send({ code: 'INTERNAL' });
}
