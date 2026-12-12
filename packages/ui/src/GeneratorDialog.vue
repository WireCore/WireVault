<script setup lang="ts">
	import { ref, watch } from 'vue';
	import { useI18n } from 'vue-i18n';
	import {
		Button,
		Checkbox,
		Dialog,
		DialogContent,
		Input,
	} from '@wirecore/wirelayer-vue';
	import type { GeneratedJs } from '@wirevault/core-wasm';
	import { cryptoApi } from '@wirevault/client/crypto/cryptoApi';
	import { PASSWORD_DEFAULTS } from './generatorDefaults';

	const open = defineModel<boolean>('open', { required: true });
	const emit = defineEmits<{ apply: [value: string] }>();
	const { t } = useI18n();

	const mode = ref<'password' | 'passphrase'>('password');
	const length = ref(String(PASSWORD_DEFAULTS.length));
	const lower = ref(PASSWORD_DEFAULTS.lower);
	const upper = ref(PASSWORD_DEFAULTS.upper);
	const digits = ref(PASSWORD_DEFAULTS.digits);
	const symbols = ref(PASSWORD_DEFAULTS.symbols);
	const avoidAmbiguous = ref(PASSWORD_DEFAULTS.avoidAmbiguous);
	const words = ref('5');
	const separator = ref('-');
	const capitalize = ref(false);
	const includeNumber = ref(false);

	const result = ref<GeneratedJs | null>(null);
	const failed = ref(false);
	let sequence = 0;

	async function generate() {
		const mine = ++sequence;
		try {
			const next =
				mode.value === 'password'
					? await cryptoApi.generatePassword({
							length: Number(length.value),
							lower: lower.value,
							upper: upper.value,
							digits: digits.value,
							symbols: symbols.value,
							avoidAmbiguous: avoidAmbiguous.value,
						})
					: await cryptoApi.generatePassphrase({
							words: Number(words.value),
							separator: separator.value,
							capitalize: capitalize.value,
							includeNumber: includeNumber.value,
						});
			if (mine !== sequence) return;
			result.value = next;
			failed.value = false;
		} catch {
			if (mine !== sequence) return;
			// Options out of range (GENERATOR_OPTIONS): nothing to apply.
			result.value = null;
			failed.value = true;
		}
	}

	watch(
		[
			open,
			mode,
			length,
			lower,
			upper,
			digits,
			symbols,
			avoidAmbiguous,
			words,
			separator,
			capitalize,
			includeNumber,
		],
		() => {
			if (open.value) void generate();
			else result.value = null;
		},
		{ immediate: true }
	);

	function apply() {
		if (!result.value) return;
		emit('apply', result.value.value);
		open.value = false;
	}
</script>

<template>
	<Dialog v-model:open="open">
		<DialogContent :title="t('editor.generator.title')">
			<div class="flex flex-col gap-3">
				<div class="flex gap-2">
					<Button
						:variant="mode === 'password' ? 'primary' : 'secondary'"
						:aria-pressed="mode === 'password'"
						@click="mode = 'password'"
						>{{ t('editor.generator.password') }}</Button
					>
					<Button
						:variant="
							mode === 'passphrase' ? 'primary' : 'secondary'
						"
						:aria-pressed="mode === 'passphrase'"
						@click="mode = 'passphrase'"
						>{{ t('editor.generator.passphrase') }}</Button
					>
				</div>

				<template v-if="mode === 'password'">
					<label class="flex flex-col gap-1 text-sm">
						{{ t('editor.generator.length') }}
						<Input
							v-model="length"
							type="number"
							min="4"
							max="128"
							data-testid="gen-length"
						/>
					</label>
					<Checkbox v-model:checked="lower">{{
						t('editor.generator.lower')
					}}</Checkbox>
					<Checkbox v-model:checked="upper">{{
						t('editor.generator.upper')
					}}</Checkbox>
					<Checkbox v-model:checked="digits">{{
						t('editor.generator.digits')
					}}</Checkbox>
					<Checkbox v-model:checked="symbols">{{
						t('editor.generator.symbols')
					}}</Checkbox>
					<Checkbox v-model:checked="avoidAmbiguous">{{
						t('editor.generator.avoidAmbiguous')
					}}</Checkbox>
				</template>
				<template v-else>
					<label class="flex flex-col gap-1 text-sm">
						{{ t('editor.generator.words') }}
						<Input
							v-model="words"
							type="number"
							min="3"
							max="20"
							data-testid="gen-words"
						/>
					</label>
					<label class="flex flex-col gap-1 text-sm">
						{{ t('editor.generator.separator') }}
						<Input
							v-model="separator"
							maxlength="3"
							data-testid="gen-separator"
						/>
					</label>
					<Checkbox v-model:checked="capitalize">{{
						t('editor.generator.capitalize')
					}}</Checkbox>
					<Checkbox v-model:checked="includeNumber">{{
						t('editor.generator.includeNumber')
					}}</Checkbox>
				</template>

				<p v-if="failed" role="alert">
					{{ t('editor.generator.invalid') }}
				</p>
				<template v-else-if="result">
					<code class="font-mono break-all" data-testid="gen-value">{{
						result.value
					}}</code>
					<span class="text-sm" data-testid="gen-entropy">{{
						t('editor.generator.entropy', {
							bits: Math.round(result.entropyBits),
						})
					}}</span>
				</template>
			</div>
			<template #footer>
				<Button variant="secondary" @click="generate">{{
					t('editor.generator.again')
				}}</Button>
				<Button
					data-testid="gen-apply"
					:disabled="!result"
					@click="apply"
					>{{ t('editor.generator.apply') }}</Button
				>
			</template>
		</DialogContent>
	</Dialog>
</template>
