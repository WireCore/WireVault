<script setup lang="ts">
	import { ref, watch } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { RefreshCw, ShieldCheck } from '@lucide/vue';
	import {
		Button,
		Checkbox,
		Dialog,
		DialogContent,
		Input,
		SegmentedControl,
		SegmentedControlItem,
		Slider,
	} from '@wirecore/wirelayer-vue';
	import type { GeneratedJs } from '@wirevault/core-wasm';
	import { cryptoApi } from '@wirevault/client/crypto/cryptoApi';
	import { PASSWORD_DEFAULTS } from './generatorDefaults';

	const open = defineModel<boolean>('open', { required: true });
	const emit = defineEmits<{ apply: [value: string] }>();
	const { t } = useI18n();

	const mode = ref<'password' | 'passphrase'>('password');
	const length = ref(PASSWORD_DEFAULTS.length ?? 20);
	const lower = ref(PASSWORD_DEFAULTS.lower);
	const upper = ref(PASSWORD_DEFAULTS.upper);
	const digits = ref(PASSWORD_DEFAULTS.digits);
	const symbols = ref(PASSWORD_DEFAULTS.symbols);
	const avoidAmbiguous = ref(PASSWORD_DEFAULTS.avoidAmbiguous);
	const words = ref(5);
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
							length: length.value,
							lower: lower.value,
							upper: upper.value,
							digits: digits.value,
							symbols: symbols.value,
							avoidAmbiguous: avoidAmbiguous.value,
						})
					: await cryptoApi.generatePassphrase({
							words: words.value,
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
			<div class="flex flex-col gap-4">
				<SegmentedControl
					v-model="mode"
					required
					:label="t('editor.generator.title')"
					class="w-full"
				>
					<SegmentedControlItem
						value="password"
						class="flex-1 justify-center"
						>{{
							t('editor.generator.password')
						}}</SegmentedControlItem
					>
					<SegmentedControlItem
						value="passphrase"
						class="flex-1 justify-center"
						>{{
							t('editor.generator.passphrase')
						}}</SegmentedControlItem
					>
				</SegmentedControl>

				<div
					class="flex flex-col gap-2 rounded-lg bg-bg-2 p-4 min-h-20"
				>
					<p v-if="failed" role="alert" class="text-sm">
						{{ t('editor.generator.invalid') }}
					</p>
					<template v-else-if="result">
						<!-- Symbols stand out, so look-alikes are told apart. -->
						<code
							class="font-mono text-xl break-all"
							data-testid="gen-value"
							><span
								v-for="(char, at) in [...result.value]"
								:key="at"
								:class="
									/[\p{L}\p{N}]/u.test(char)
										? undefined
										: 'text-info'
								"
								>{{ char }}</span
							></code
						>
						<span
							class="flex items-center gap-1.5 text-xs text-success"
							data-testid="gen-entropy"
							><ShieldCheck
								class="size-3.5"
								aria-hidden="true"
							/>{{
								t('editor.generator.entropy', {
									bits: Math.round(result.entropyBits),
								})
							}}</span
						>
					</template>
				</div>

				<template v-if="mode === 'password'">
					<Slider
						:model-value="[length]"
						:min="4"
						:max="128"
						:label="t('editor.generator.length')"
						show-value
						data-testid="gen-length"
						@update:model-value="length = $event[0] ?? length"
					/>
					<div class="grid grid-cols-2 gap-x-4 gap-y-3">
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
						<Checkbox
							v-model:checked="avoidAmbiguous"
							class="col-span-2"
							>{{
								t('editor.generator.avoidAmbiguous')
							}}</Checkbox
						>
					</div>
				</template>
				<template v-else>
					<Slider
						:model-value="[words]"
						:min="3"
						:max="20"
						:label="t('editor.generator.words')"
						show-value
						data-testid="gen-words"
						@update:model-value="words = $event[0] ?? words"
					/>
					<label class="flex flex-col gap-1 text-sm">
						{{ t('editor.generator.separator') }}
						<Input
							v-model="separator"
							maxlength="3"
							data-testid="gen-separator"
						/>
					</label>
					<div class="grid grid-cols-2 gap-x-4 gap-y-3">
						<Checkbox v-model:checked="capitalize">{{
							t('editor.generator.capitalize')
						}}</Checkbox>
						<Checkbox v-model:checked="includeNumber">{{
							t('editor.generator.includeNumber')
						}}</Checkbox>
					</div>
				</template>
			</div>
			<template #footer>
				<Button
					variant="text"
					:leading-icon="RefreshCw"
					@click="generate"
					>{{ t('editor.generator.again') }}</Button
				>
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
