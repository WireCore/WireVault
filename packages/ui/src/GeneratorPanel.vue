<script setup lang="ts">
	import { computed, ref, watch } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { ShieldCheck } from '@lucide/vue';
	import {
		Checkbox,
		Input,
		RadioGroup,
		RadioGroupItem,
		SegmentedControl,
		SegmentedControlItem,
		Slider,
	} from '@wirecore/wirelayer-vue';
	import { cryptoApi } from '@wirevault/client/crypto/cryptoApi';
	import { useSessionStore } from '@wirevault/client/stores/session';
	import { PASSWORD_DEFAULTS } from './generatorDefaults';

	// The generated value with its options, for the dialog of a password
	// field and the generator page; `usernames` adds the user name mode.
	const props = defineProps<{ usernames?: boolean }>();
	const result = defineModel<{ value: string; entropyBits?: number } | null>(
		'result',
		{ required: true }
	);
	const { t } = useI18n();

	const mode = ref<'password' | 'passphrase' | 'username'>('password');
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
	const KINDS = ['word', 'plus', 'catchAll'] as const;
	const kind = ref<(typeof KINDS)[number]>('word');
	const email = ref((props.usernames && useSessionStore().user?.email) || '');
	const domain = ref('');

	const failed = ref(false);
	// What a user name still needs, as a hint.
	const missing = computed(() =>
		mode.value !== 'username'
			? ''
			: kind.value === 'plus' && !/^[^@\s]+@[^@\s]+$/.test(email.value)
				? 'needsEmail'
				: kind.value === 'catchAll' && !/^[^@\s]+$/.test(domain.value)
					? 'needsDomain'
					: ''
	);
	let sequence = 0;

	const random = async (length: number, lower: boolean) =>
		(
			await cryptoApi.generatePassword({
				length,
				lower,
				upper: false,
				digits: true,
				symbols: false,
				avoidAmbiguous: false,
			})
		).value;
	async function username() {
		if (kind.value === 'plus') {
			const [name, host] = email.value.split('@');
			return `${name}+${await random(8, true)}@${host}`;
		}
		if (kind.value === 'catchAll')
			return `${await random(8, true)}@${domain.value}`;
		// One word of a passphrase (the core makes no shorter ones).
		const phrase = await cryptoApi.generatePassphrase({
			words: 3,
			separator: ' ',
			capitalize: capitalize.value,
			includeNumber: false,
		});
		return (
			phrase.value.split(' ')[0] +
			(includeNumber.value ? await random(4, false) : '')
		);
	}

	async function generate() {
		const mine = ++sequence;
		if (missing.value) {
			result.value = null;
			return;
		}
		try {
			const next =
				mode.value === 'username'
					? { value: await username() }
					: mode.value === 'password'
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
	defineExpose({ generate });

	watch(
		[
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
			kind,
			email,
			domain,
		],
		generate,
		{ immediate: true }
	);
</script>

<template>
	<div class="flex flex-col gap-4">
		<SegmentedControl
			v-model="mode"
			required
			:label="t('editor.generator.title')"
			class="w-full"
		>
			<SegmentedControlItem
				value="password"
				class="flex-1 justify-center max-sm:px-2"
				>{{ t('editor.generator.password') }}</SegmentedControlItem
			>
			<SegmentedControlItem
				value="passphrase"
				class="flex-1 justify-center max-sm:px-2"
				>{{ t('editor.generator.passphrase') }}</SegmentedControlItem
			>
			<SegmentedControlItem
				v-if="usernames"
				value="username"
				class="flex-1 justify-center max-sm:px-2"
				>{{ t('editor.generator.username') }}</SegmentedControlItem
			>
		</SegmentedControl>

		<div class="flex flex-col gap-2 rounded-lg bg-bg-2 p-4 min-h-20">
			<p v-if="missing" class="text-sm text-muted">
				{{ t(`editor.generator.${missing}`) }}
			</p>
			<p v-else-if="failed" role="alert" class="text-sm">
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
							/[\p{L}\p{N}]/u.test(char) ? undefined : 'text-info'
						"
						>{{ char }}</span
					></code
				>
				<span
					v-if="result.entropyBits"
					class="flex items-center gap-1.5 text-xs text-success"
					data-testid="gen-entropy"
					><ShieldCheck class="size-3.5" aria-hidden="true" />{{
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
				<Checkbox v-model:checked="avoidAmbiguous" class="col-span-2">{{
					t('editor.generator.avoidAmbiguous')
				}}</Checkbox>
			</div>
		</template>
		<template v-else-if="mode === 'passphrase'">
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
		<template v-else>
			<RadioGroup v-model="kind" :label="t('editor.generator.kind')">
				<RadioGroupItem
					v-for="k in KINDS"
					:key="k"
					:value="k"
					:data-testid="`gen-kind-${k}`"
					>{{ t(`editor.generator.kinds.${k}`) }}</RadioGroupItem
				>
			</RadioGroup>
			<label v-if="kind === 'plus'" class="flex flex-col gap-1 text-sm">
				{{ t('editor.generator.email') }}
				<Input v-model="email" type="email" data-testid="gen-email" />
			</label>
			<label
				v-else-if="kind === 'catchAll'"
				class="flex flex-col gap-1 text-sm"
			>
				{{ t('editor.generator.domain') }}
				<Input
					v-model="domain"
					placeholder="example.com"
					data-testid="gen-domain"
				/>
			</label>
			<div v-else class="grid grid-cols-2 gap-x-4 gap-y-3">
				<Checkbox v-model:checked="capitalize">{{
					t('editor.generator.capitalize')
				}}</Checkbox>
				<Checkbox v-model:checked="includeNumber">{{
					t('editor.generator.includeNumber')
				}}</Checkbox>
			</div>
		</template>
	</div>
</template>
