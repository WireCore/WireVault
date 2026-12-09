<script setup lang="ts">
	import { ref } from 'vue';
	import { Card } from '@wirecore/wirelayer-vue';
	import type { SshKey } from '@wirevault/core-wasm';
	import type { SelftestResult } from './selftest';
	import type { WorkerRequest } from './crypto.worker';

	const worker = new Worker(new URL('./crypto.worker.ts', import.meta.url), {
		type: 'module',
	});

	let nextId = 0;
	type Body<T> = T extends unknown ? Omit<T, 'id'> : never;
	type Request = Body<WorkerRequest>;

	function call<T>(request: Request): Promise<T> {
		const id = nextId++;
		return new Promise((resolve, reject) => {
			const listener = (
				event: MessageEvent<{
					id: number;
					result?: unknown;
					error?: string;
				}>
			) => {
				if (event.data.id !== id) return;
				worker.removeEventListener('message', listener);
				if (event.data.error) reject(new Error(event.data.error));
				else resolve(event.data.result as T);
			};
			worker.addEventListener('message', listener);
			worker.postMessage({ id, ...request });
		});
	}

	const status = ref('running');
	const kdfMs = ref('');
	const json = ref('');
	call<SelftestResult>({ type: 'selftest' })
		.then((result) => {
			status.value = result.ok ? 'ok' : 'failed';
			kdfMs.value = result.kdfMs.toFixed(0);
			json.value = JSON.stringify(result);
		})
		.catch((error: Error) => {
			status.value = 'failed';
			json.value = JSON.stringify({ ok: false, error: error.message });
		});

	const sshText = ref('');
	const sshResult = ref('');
	async function importSsh() {
		try {
			const key = await call<SshKey>({
				type: 'ssh',
				data: sshText.value,
			});
			sshResult.value = `${key.algorithm} ${key.fingerprintSha256}`;
		} catch (error) {
			sshResult.value = (error as Error).message;
		}
	}

	const password = ref('');
	const breachResult = ref('');
	async function checkPassword() {
		try {
			const { prefix, suffix } = await call<{
				prefix: string;
				suffix: string;
			}>({ type: 'breachQuery', password: password.value });
			const response = await fetch('/api/v1/breach/range/' + prefix);
			// Never "not found" unless the server really answered.
			if (!response.ok) {
				breachResult.value = 'check unavailable';
				return;
			}
			const count = await call<number>({
				type: 'breachCount',
				body: await response.text(),
				suffix,
			});
			breachResult.value =
				count > 0 ? `found ${count} times` : 'not found';
		} catch {
			breachResult.value = 'check unavailable';
		}
	}
</script>

<template>
	<main class="mx-auto max-w-2xl p-6">
		<Card title="WireVault core self-test" subtitle="Runs in a web worker">
			<p>
				Status:
				<strong data-testid="selftest-status">{{ status }}</strong>
			</p>
			<p>
				Argon2id (64 MiB, t=3, p=1):
				<span data-testid="kdf-ms">{{ kdfMs }}</span> ms
			</p>
			<pre data-testid="selftest-json" class="whitespace-pre-wrap">{{
				json
			}}</pre>

			<h3 class="mt-4">Paste SSH key</h3>
			<textarea
				v-model="sshText"
				aria-label="Paste SSH key"
				data-testid="ssh-input"
				class="w-full border"
				rows="4"
			></textarea>
			<button type="button" class="border px-2" @click="importSsh">
				Import
			</button>
			<p data-testid="ssh-result">{{ sshResult }}</p>

			<h3 class="mt-4">Check password</h3>
			<input
				v-model="password"
				type="password"
				autocomplete="off"
				aria-label="Check password"
				data-testid="breach-input"
				class="border"
			/>
			<button type="button" class="border px-2" @click="checkPassword">
				Check
			</button>
			<p data-testid="breach-result">{{ breachResult }}</p>
		</Card>
	</main>
</template>
