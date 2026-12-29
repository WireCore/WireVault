<script setup lang="ts">
	import { computed, onBeforeUnmount, ref, watch } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { WandSparkles } from '@lucide/vue';
	import {
		Button,
		DatePicker,
		Field,
		FileUpload,
		Input,
		MonthPicker,
		NativeSelect,
		PasswordInput,
		Switch,
		Textarea,
	} from '@wirecore/wirelayer-vue';
	import type { FieldJs } from '@wirevault/core-wasm';
	import { cryptoApi } from '@wirevault/client/crypto/cryptoApi';
	import { useFileDrop } from '../../lib/fileDrop';
	import { readQr } from '../../lib/qr';
	import { isEditable } from './editorModel';
	import GeneratorDialog from '@wirevault/ui/GeneratorDialog.vue';
	import SshKeyField from './SshKeyField.vue';

	// `fixed`: a field of the item's template, named by the template.
	const props = defineProps<{
		modelValue: FieldJs;
		label: string;
		fixed?: boolean;
		// A note under the value.
		hint?: string;
		// The id of the "required" note while this required field is empty.
		missing?: string;
	}>();
	const emit = defineEmits<{
		'update:modelValue': [field: FieldJs];
		remove: [];
	}>();
	const i18n = useI18n();
	const { t } = i18n;
	const te = (key: string) => i18n.te(key);

	const field = computed(() => props.modelValue);
	// On the value's input: marks it invalid and names the note.
	const required = computed(() =>
		props.missing
			? { invalid: true, 'aria-describedby': props.missing }
			: {}
	);
	// Template fields have no label of their own: only added fields are renamed
	// or removed. Unknown types stay as they are.
	const custom = computed(() => !props.fixed && field.value.label !== null);
	const known = computed(() => isEditable(field.value));
	// Passkeys come from the extension: shown and removed here, never edited.
	const passkey = computed(() =>
		field.value.type === 'passkey'
			? (field.value.value as {
					rpId: string;
					userName: string;
					createdAt: string;
				})
			: null
	);
	const text = computed(() =>
		typeof field.value.value === 'string' ? field.value.value : ''
	);
	const address = computed(
		() => (field.value.value ?? {}) as Record<string, string>
	);
	const options = computed(() => field.value.options ?? []);

	const set = (patch: Partial<FieldJs>) =>
		emit('update:modelValue', { ...field.value, ...patch });
	const setValue = (value: unknown) => set({ value });
	const setAddress = (key: string, value: string) =>
		setValue({ ...address.value, [key]: value });
	// The options as typed: normalised when the box is left, so a new line
	// or a space typed on the way is not eaten.
	const optionsText = ref<string>();
	const setOptions = () => {
		if (optionsText.value === undefined) return;
		set({
			options: optionsText.value
				.split('\n')
				.map((o) => o.trim())
				.filter(Boolean),
		});
		optionsText.value = undefined;
	};
	const selectItems = computed(() =>
		options.value.map((o) => ({ value: o, label: o }))
	);
	const INPUT_TYPES: Record<string, string> = {
		email: 'email',
		phone: 'tel',
	};
	const matchItems = (['domain', 'host', 'regex', 'never'] as const).map(
		(value) => ({ value, label: t(`editor.matchModes.${value}`) })
	);

	// The address' parts and their share of a row of six columns.
	const ADDRESS_PARTS = [
		['street', 'col-span-6'],
		['postalCode', 'col-span-6 sm:col-span-2'],
		['city', 'col-span-6 sm:col-span-4'],
		['region', 'col-span-6 sm:col-span-3'],
		['country', 'col-span-6 sm:col-span-3'],
	] as const;

	// Fields whose parts carry their own labels (and the key's own tabs).
	const GROUPED = ['address', 'sshKey'];
	// The name of a template's URL field sits over the address, the match
	// mode over its select.
	const labelled = computed(
		() => field.value.type === 'url' && !custom.value
	);
	// An added field shows its name in an input: the value gets a label of
	// its own (URL and select place it themselves, a switch has its text).
	const valueLabel = computed(
		() =>
			custom.value &&
			known.value &&
			![...GROUPED, 'url', 'select', 'boolean'].includes(field.value.type)
	);

	const generating = ref(false);
	// Secrets that span lines (a single-line password input would drop the
	// line breaks): a text area, hidden until asked for.
	const MULTILINE_SECRETS = ['privateKey', 'kubeconfig'];
	const multilineSecret = computed(
		() =>
			field.value.type === 'concealed' &&
			MULTILINE_SECRETS.includes(field.value.id)
	);
	const secretShown = ref(!text.value);

	// TOTP: the core is the judge, so the preview and the error come from it.
	const totpCode = ref('');
	const totpRemaining = ref(0);
	const totpInvalid = ref(false);
	let checking = 0;
	async function refreshTotp(secret: string) {
		const mine = ++checking;
		totpCode.value = '';
		totpInvalid.value = false;
		if (!secret) return;
		try {
			const next = await cryptoApi.totpCode(
				secret,
				Math.floor(Date.now() / 1000)
			);
			if (mine !== checking) return;
			totpCode.value = next.code;
			totpRemaining.value = next.remaining;
		} catch {
			if (mine === checking) totpInvalid.value = true;
		}
	}
	watch(() => (field.value.type === 'totp' ? text.value : ''), refreshTotp, {
		immediate: true,
	});
	// One worker call per period; in between the countdown runs here.
	const totpTimer =
		field.value.type === 'totp'
			? setInterval(() => {
					if (totpCode.value && --totpRemaining.value <= 0)
						void refreshTotp(text.value);
				}, 1000)
			: undefined;
	onBeforeUnmount(() => clearInterval(totpTimer));

	const upload = ref<InstanceType<typeof FileUpload>>();
	const qrError = ref('');
	// otpauth://totp/… (the core wants the prefix in lower case) or a Base32
	// secret of at least 16 characters, not just any text of letters.
	const TOTP_URI = /^otpauth:\/\/totp\//i;
	const totpFromQr = (text: string) =>
		TOTP_URI.test(text)
			? text.replace(TOTP_URI, 'otpauth://totp/')
			: /^[A-Z2-7]{16,}=*$/i.test(text.replace(/ /g, ''))
				? text
				: null;
	const MAX_QR_BYTES = 10 * 1024 * 1024;
	async function chooseQr(files: File[]) {
		const file = files[0];
		if (!file) return;
		// Clear the selection so the same file can be chosen again.
		upload.value?.clear();
		qrError.value = '';
		try {
			const found = (await readQr(file))?.trim();
			const secret = found ? totpFromQr(found) : null;
			if (!found) qrError.value = t('editor.totpQrNone');
			// Only a TOTP secret goes into the field, never arbitrary QR text.
			else if (secret) setValue(secret);
			else qrError.value = t('editor.totpQrUnsupported');
		} catch {
			qrError.value = t('editor.totpQrNone');
		}
	}
	const qrRejected = (list: { errors: string[] }[]) => {
		const code = list[0]?.errors[0] ?? '';
		qrError.value = te(`editor.errors.${code}`)
			? t(`editor.errors.${code}`)
			: t('errors.generic');
	};
	const { dragging: qrDragging, on: qrDrop } = useFileDrop((file) =>
		file.size > MAX_QR_BYTES
			? qrRejected([{ errors: ['FILE_TOO_LARGE'] }])
			: void chooseQr([file])
	);
</script>

<template>
	<div :data-testid="`field-${field.id}`" class="flex flex-col gap-1">
		<div class="flex items-end gap-2">
			<label
				v-if="custom && known"
				class="flex min-w-0 grow flex-col gap-1"
			>
				<span class="text-sm font-medium">{{
					t('editor.fieldName')
				}}</span>
				<Input
					:model-value="field.label ?? ''"
					:data-testid="`label-${field.id}`"
					@update:model-value="set({ label: $event })"
				/>
			</label>
			<span
				v-else
				class="text-sm font-medium"
				:class="{ 'sr-only': GROUPED.includes(field.type) || labelled }"
				>{{ label }}</span
			>
			<Button
				v-if="(custom && known) || passkey"
				variant="text"
				size="sm"
				:data-testid="`remove-${field.id}`"
				@click="emit('remove')"
				>{{ t('editor.removeField') }}</Button
			>
		</div>

		<!-- For the eye; the input itself is named after its field. -->
		<span
			v-if="valueLabel"
			class="mt-1 text-sm font-medium"
			aria-hidden="true"
			>{{ t('editor.fieldValue') }}</span
		>
		<template v-if="passkey">
			<span>{{ t('vault.passkeyRp') }}: {{ passkey.rpId }}</span>
			<span>{{ t('vault.passkeyUser') }}: {{ passkey.userName }}</span>
			<span
				>{{ t('vault.passkeyCreated') }}:
				{{ new Date(passkey.createdAt).toLocaleDateString() }}</span
			>
		</template>

		<p v-else-if="!known" class="text-sm">
			{{ t('editor.unsupportedField') }}
		</p>

		<div v-else-if="multilineSecret" class="flex flex-col gap-2">
			<Textarea
				v-if="secretShown"
				:model-value="text"
				:data-testid="`value-${field.id}`"
				:aria-label="label"
				v-bind="required"
				auto-resize
				class="font-mono"
				@update:model-value="setValue"
			/>
			<span v-else>••••••••</span>
			<Button
				variant="secondary"
				:data-testid="`reveal-${field.id}`"
				@click="secretShown = !secretShown"
				>{{ secretShown ? t('vault.hide') : t('vault.show') }}</Button
			>
		</div>

		<template v-else-if="field.type === 'concealed'">
			<div class="flex gap-2">
				<PasswordInput
					:model-value="text"
					:data-testid="`value-${field.id}`"
					:aria-label="label"
					v-bind="required"
					autocomplete="off"
					mono
					class="min-w-0 grow"
					@update:model-value="setValue"
				/>
				<Button
					variant="secondary"
					:leading-icon="WandSparkles"
					:data-testid="`generate-${field.id}`"
					@click="generating = true"
					>{{ t('editor.generate') }}</Button
				>
			</div>
			<GeneratorDialog v-model:open="generating" @apply="setValue" />
		</template>

		<template v-else-if="field.type === 'multiline'">
			<Textarea
				:model-value="text"
				:data-testid="`value-${field.id}`"
				:aria-label="label"
				v-bind="required"
				auto-resize
				:min-rows="hint ? 10 : 3"
				@update:model-value="setValue"
			/>
			<p v-if="hint" class="text-xs text-muted">{{ hint }}</p>
		</template>

		<template v-else-if="field.type === 'totp'">
			<div
				class="flex gap-2 rounded-lg outline-offset-2 outline-primary"
				:class="{ 'outline-2 outline-dashed': qrDragging }"
				data-testid="totp-drop"
				v-on="qrDrop"
			>
				<Input
					:model-value="text"
					:data-testid="`value-${field.id}`"
					:aria-label="label"
					:invalid="totpInvalid"
					v-bind="required"
					autocomplete="off"
					spellcheck="false"
					:placeholder="t('editor.totpPlaceholder')"
					class="min-w-0 grow"
					@update:model-value="setValue"
				/>
				<FileUpload
					ref="upload"
					variant="button"
					accept="image/*"
					data-testid="totp-qr"
					:max-file-size="MAX_QR_BYTES"
					:show-file-list="false"
					:trigger-label="t('editor.totpQr')"
					:classes="{ base: 'w-auto' }"
					@files-change="chooseQr"
					@files-reject="qrRejected"
				/>
			</div>
			<p class="text-xs text-muted">{{ t('editor.totpDrop') }}</p>
			<p v-if="qrError" role="alert">{{ qrError }}</p>
			<p v-if="totpInvalid" role="alert">
				{{ t('editor.errors.TOTP_INVALID') }}
			</p>
			<p v-else-if="totpCode" class="flex items-center gap-3">
				<span class="font-mono" data-testid="totp-preview">{{
					totpCode
				}}</span>
				<span class="text-sm">{{
					t('vault.totpRemaining', { seconds: totpRemaining })
				}}</span>
			</p>
		</template>

		<DatePicker
			v-else-if="field.type === 'date'"
			:model-value="text"
			:aria-label="label"
			v-bind="required"
			clearable
			@update:model-value="setValue(($event as string | null) ?? '')"
		/>
		<MonthPicker
			v-else-if="field.type === 'monthYear'"
			:model-value="text"
			:aria-label="label"
			v-bind="required"
			clearable
			@update:model-value="setValue(($event as string | null) ?? '')"
		/>

		<Switch
			v-else-if="field.type === 'boolean'"
			:checked="field.value === true"
			:data-testid="`value-${field.id}`"
			@update:checked="setValue"
			>{{ label }}</Switch
		>

		<template v-else-if="field.type === 'select'">
			<template v-if="custom">
				<label class="mt-1 flex flex-col gap-1">
					<span class="text-sm font-medium">{{
						t('editor.options')
					}}</span>
					<Textarea
						:model-value="optionsText ?? options.join('\n')"
						:data-testid="`options-${field.id}`"
						@update:model-value="optionsText = $event ?? ''"
						@blur="setOptions"
					/>
				</label>
				<span class="mt-1 text-sm font-medium" aria-hidden="true">{{
					t('editor.fieldValue')
				}}</span>
			</template>
			<NativeSelect
				:model-value="text"
				:items="selectItems"
				:placeholder="t('editor.noChoice')"
				:data-testid="`value-${field.id}`"
				:aria-label="label"
				v-bind="required"
				@update:model-value="setValue"
			/>
		</template>

		<div
			v-else-if="field.type === 'address'"
			class="grid grid-cols-6 gap-x-3 gap-y-3"
		>
			<Field
				v-for="[key, span] in ADDRESS_PARTS"
				:key="key"
				:label="t(`editor.address.${key}`)"
				:class="span"
			>
				<Input
					:model-value="address[key] ?? ''"
					:data-testid="`value-${field.id}-${key}`"
					v-bind="required"
					@update:model-value="setAddress(key, $event ?? '')"
				/>
			</Field>
		</div>

		<SshKeyField
			v-else-if="field.type === 'sshKey'"
			:model-value="field.value as never"
			:missing="missing"
			@update:model-value="setValue"
		/>

		<div v-else-if="field.type === 'url'" class="flex flex-wrap gap-3">
			<div class="flex min-w-48 flex-[3] flex-col gap-1">
				<span class="text-sm font-medium" aria-hidden="true">{{
					labelled ? label : t('editor.fieldValue')
				}}</span>
				<Input
					:model-value="text"
					:type="field.match === 'regex' ? 'text' : 'url'"
					:data-testid="`value-${field.id}`"
					:aria-label="label"
					v-bind="required"
					placeholder="https://"
					@update:model-value="setValue"
				/>
			</div>
			<div class="flex min-w-52 flex-[2] flex-col gap-1">
				<span class="text-sm font-medium" aria-hidden="true">{{
					t('editor.match')
				}}</span>
				<NativeSelect
					:model-value="field.match ?? 'domain'"
					:items="matchItems"
					:data-testid="`match-${field.id}`"
					:aria-label="t('editor.match')"
					@update:model-value="
						set({ match: $event as FieldJs['match'] })
					"
				/>
			</div>
		</div>

		<Input
			v-else
			:model-value="text"
			:type="INPUT_TYPES[field.type] ?? 'text'"
			:inputmode="field.type === 'number' ? 'decimal' : undefined"
			:data-testid="`value-${field.id}`"
			:aria-label="label"
			v-bind="required"
			@update:model-value="setValue"
		/>
	</div>
</template>
