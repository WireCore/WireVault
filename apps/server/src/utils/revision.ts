import { ErrorCodes } from 'utils/ErrorCodes';
import { HttpError } from 'utils/http';

/// Reads `If-Match: "<revision>"`. A missing header is 428 S-PR, a malformed
/// one 400 V-IP.
export function parseIfMatch(header: string | undefined): number {
	if (header === undefined) {
		throw new HttpError(428, ErrorCodes.PRECONDITION_REQUIRED);
	}
	const match = /^"(\d{1,9})"$/.exec(header);
	if (!match) throw new HttpError(400, ErrorCodes.INVALID_PAYLOAD);
	return Number(match[1]);
}

/// 409 S-CF with the current state, unless the revision is the expected one.
export function assertRevision(
	current: number,
	expected: number,
	currentDto: unknown
): void {
	if (current !== expected) throw conflict(currentDto);
}

export const conflict = (currentDto: unknown) =>
	new HttpError(409, ErrorCodes.CONFLICT, undefined, {
		current: currentDto,
	});
