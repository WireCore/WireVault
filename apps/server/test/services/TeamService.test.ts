import { base64Url } from '@better-auth/utils/base64';
import { createHash } from '@better-auth/utils/hash';
import { expect, test } from 'vitest';
import { membershipKeyOf } from '../../src/services/TeamService';

// Our team member rows must carry the key the plugin computes
// (`computeTeamMembershipKey`, better-auth 1.7.30), or its uniqueness and
// lookups miss them.
test('membershipKeyOf matches the plugin', async () => {
	for (const [teamId, userId] of [
		['team-1', 'user-1'],
		['0193c9a0-7d2e-7c4a-8f00-000000000001', 'Ab3"\\x'],
	]) {
		const digest = await createHash('SHA-256').digest(
			new TextEncoder().encode(JSON.stringify([teamId, userId]))
		);
		expect(membershipKeyOf(teamId, userId)).toBe(
			base64Url.encode(new Uint8Array(digest), { padding: false })
		);
	}
});
