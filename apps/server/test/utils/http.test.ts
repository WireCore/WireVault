import { expect, test, vi } from 'vitest';
import { ErrorCodes } from '../../src/utils/ErrorCodes';
import { HttpError, sendError } from '../../src/utils/http';

test('a body cannot overwrite code and detail', () => {
	const send = vi.fn();
	const reply = { status: vi.fn(() => ({ send })) };
	sendError(
		reply as never,
		new HttpError(409, ErrorCodes.CONFLICT, 'd', {
			code: 'X',
			detail: 'y',
			current: 1,
		})
	);
	expect(send).toHaveBeenCalledWith({
		code: 'S-CF',
		detail: 'd',
		current: 1,
	});
});
