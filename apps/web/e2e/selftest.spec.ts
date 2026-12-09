import { expect, test } from '@playwright/test';

test('the core runs in a worker under the production CSP', async ({ page }) => {
	const violations: string[] = [];
	page.on('console', (message) => {
		if (/content security policy/i.test(message.text()))
			violations.push(message.text());
	});
	await page.goto('/');
	await expect(page.getByTestId('selftest-status')).toHaveText('ok', {
		timeout: 30_000,
	});
	const result = JSON.parse(
		await page.getByTestId('selftest-json').innerText()
	) as { kdfMs: number };
	expect(result.kdfMs).toBeLessThan(10_000);
	expect(violations).toEqual([]);
	test.info().annotations.push({
		type: 'timings',
		description: JSON.stringify(result),
	});
});

test('breach check shows unavailable when the server has it switched off', async ({
	page,
}) => {
	await page.goto('/');
	await page.getByTestId('breach-input').fill('password');
	await page.getByRole('button', { name: 'Check' }).click();
	await expect(page.getByTestId('breach-result')).toHaveText(
		'check unavailable'
	);
});
