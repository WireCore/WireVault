import { expect, test, type Page } from '@playwright/test';

// Firefox rarely surfaces CSP reports as console events, so also collect the
// DOM `securitypolicyviolation` events.
const collectCspViolations = () => {
	(window as unknown as { __cspViolations: string[] }).__cspViolations = [];
	document.addEventListener('securitypolicyviolation', (e) =>
		(
			window as unknown as { __cspViolations: string[] }
		).__cspViolations.push(`${e.violatedDirective} ${e.blockedURI}`)
	);
};
const cspViolations = (page: Page) =>
	page.evaluate(
		() =>
			(window as unknown as { __cspViolations: string[] }).__cspViolations
	);

test('the CSP violation detector sees a blocked inline script', async ({
	page,
}) => {
	await page.addInitScript(collectCspViolations);
	await page.goto('/');
	await page.evaluate(() => {
		const el = document.createElement('script');
		el.textContent = 'window.__x = 1';
		document.head.append(el);
	});
	await expect
		.poll(() => cspViolations(page))
		.toContainEqual(expect.stringContaining('script-src'));
});

test('the core runs in a worker under the production CSP', async ({ page }) => {
	const violations: string[] = [];
	await page.addInitScript(collectCspViolations);
	page.on('console', (message) => {
		if (/content[- ]security[- ]policy/i.test(message.text()))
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
	expect(await cspViolations(page)).toEqual([]);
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
