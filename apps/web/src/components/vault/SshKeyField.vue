<script setup lang="ts">
	import { computed, inject, onUnmounted, ref, useId } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { Download } from '@lucide/vue';
	import {
		Alert,
		Button,
		Field,
		FileUpload,
		Input,
		NativeSelect,
		PasswordInput,
		SegmentedControl,
		SegmentedControlItem,
		Spinner,
		Textarea,
	} from '@wirecore/wirelayer-vue';
	import type { SshKey } from '@wirevault/core-wasm';
	import { cryptoApi } from '@wirevault/client/crypto/cryptoApi';
	import FieldView from '@wirevault/ui/FieldView.vue';
	import { PENDING_INPUT } from './editorModel';
	import SshCertificateStatus from './SshCertificateStatus.vue';

	type Value = {
		privateKey: string | null;
		publicKey: string;
		fingerprint: string;
		keyType: string;
		comment: string;
		// An OpenSSH certificate of the key; absent when there is none.
		certificate?: string;
	};
	const model = defineModel<Value>({ required: true });
	// The id of the "required" note while this required field is empty.
	const props = defineProps<{ missing?: string }>();
	const i18n = useI18n();
	const { t } = i18n;

	const KINDS = [
		'ed25519',
		'rsa3072',
		'rsa4096',
		'ecdsa256',
		'ecdsa384',
		'ecdsa521',
	];
	const kinds = KINDS.map((value) => ({ value, label: value }));

	const uid = useId();
	// Import or generate: one at a time, as in the board.
	const mode = ref<'import' | 'generate'>('import');
	const pasted = ref('');
	const passphrase = ref('');
	const needsPassphrase = ref(false);
	const kind = ref('ed25519');
	const comment = ref('');
	const busy = ref(false);
	const error = ref('');
	// Only a key converted from another format (PuTTY, PKCS#8 …) gets a notice.
	const converted = ref('');

	const upload = ref<InstanceType<typeof FileUpload>>();
	// A key text that came from a file is dropped when the import fails.
	const fromFile = ref(false);
	const MAX_KEY_BYTES = 1024 * 1024;

	const hasKey = computed(() => model.value.fingerprint !== '');

	// A certificate belongs to its key: a new or replaced key drops it.
	const certificate = computed({
		get: () => model.value.certificate ?? '',
		set: (text: string) => {
			const key = { ...model.value };
			delete key.certificate;
			if (text.trim()) key.certificate = text;
			model.value = key;
		},
	});

	const fail = (e: unknown) => {
		const code = e instanceof Error ? e.message : '';
		error.value = i18n.te(`editor.errors.${code}`)
			? t(`editor.errors.${code}`)
			: t('errors.generic');
	};

	function take(key: SshKey) {
		model.value = {
			privateKey: key.privateOpenssh ?? null,
			publicKey: key.publicOpenssh,
			fingerprint: key.fingerprintSha256,
			keyType: key.algorithm,
			comment: key.comment,
		};
	}

	async function run(work: () => Promise<SshKey>, notice: boolean) {
		busy.value = true;
		error.value = '';
		try {
			const key = await work();
			take(key);
			converted.value =
				notice && key.sourceFormat !== 'openSsh'
					? key.sourceFormat
					: '';
			needsPassphrase.value = false;
			fromFile.value = false;
			pasted.value = '';
			passphrase.value = '';
			return true;
		} catch (e) {
			if (
				e instanceof Error &&
				['SSH_PASSPHRASE_REQUIRED', 'SSH_WRONG_PASSPHRASE'].includes(
					e.message
				)
			) {
				needsPassphrase.value = true;
				if (e.message === 'SSH_WRONG_PASSPHRASE') fail(e);
			} else {
				fail(e);
				if (fromFile.value) pasted.value = '';
				fromFile.value = false;
			}
			return false;
		} finally {
			busy.value = false;
		}
	}

	let importing: Promise<boolean> = Promise.resolve(true);
	const importText = () =>
		(importing = run(
			() =>
				cryptoApi.importSshKey(
					new TextEncoder().encode(pasted.value),
					needsPassphrase.value ? passphrase.value : undefined
				),
			true
		));

	// A pasted key is taken over right away: the text arrives after the event.
	const onPaste = () =>
		setTimeout(() => {
			if (pasted.value.trim() && !busy.value) void importText();
		});
	// Saving takes a key along that is still only text; it never drops it.
	const pending = inject(PENDING_INPUT, undefined);
	async function takePending() {
		await importing;
		return (
			hasKey.value ||
			mode.value !== 'import' ||
			!pasted.value.trim() ||
			importText()
		);
	}
	pending?.add(takePending);
	onUnmounted(() => pending?.delete(takePending));

	async function chooseFile(files: File[]) {
		const file = files[0];
		if (!file) return;
		// Clear the selection so the same file can be chosen again.
		upload.value?.clear();
		error.value = '';
		pasted.value = await file.text();
		fromFile.value = true;
		await importText();
	}

	const rejected = (list: { errors: string[] }[]) => {
		const code = list[0]?.errors[0] ?? '';
		error.value = i18n.te(`editor.errors.${code}`)
			? t(`editor.errors.${code}`)
			: t('errors.generic');
	};

	const generate = () =>
		run(() => cryptoApi.generateSshKey(kind.value, comment.value), false);

	const clear = () => {
		model.value = {
			privateKey: null,
			publicKey: '',
			fingerprint: '',
			keyType: '',
			comment: '',
		};
		converted.value = '';
	};
</script>

<template>
	<div class="flex flex-col gap-4">
		<div v-if="hasKey" class="flex flex-col gap-3">
			<!-- The certificate has its own input below. -->
			<div class="overflow-hidden rounded-lg border border-line">
				<FieldView
					:field="{
						id: 'ssh',
						type: 'sshKey',
						role: null,
						label: null,
						value: { ...model, certificate: undefined },
					}"
					:label="t('editor.fieldTypes.sshKey')"
				/>
			</div>
			<p v-if="!model.privateKey" class="text-sm">
				{{ t('editor.sshPublicOnly') }}
			</p>
			<Alert v-if="converted" status="info" data-testid="ssh-converted">{{
				t('editor.sshConverted', { format: converted })
			}}</Alert>
			<div class="flex flex-col gap-1">
				<label class="text-sm font-medium">{{
					t('editor.sshCertificate')
				}}</label>
				<Textarea
					v-model="certificate"
					data-testid="ssh-certificate-input"
					:aria-label="t('editor.sshCertificate')"
					placeholder="ssh-ed25519-cert-v01@openssh.com AAAA…"
					autocomplete="off"
					spellcheck="false"
					mono
				/>
			</div>
			<SshCertificateStatus
				v-if="certificate.trim()"
				:certificate="certificate"
				:public-key="model.publicKey"
			/>
			<div>
				<Button
					variant="secondary"
					data-testid="ssh-replace"
					@click="clear"
					>{{ t('editor.sshReplace') }}</Button
				>
			</div>
		</div>

		<template v-else>
			<SegmentedControl
				v-model="mode"
				required
				data-testid="ssh-mode"
				:label="t('editor.sshMode')"
				class="self-start"
			>
				<SegmentedControlItem value="import">{{
					t('editor.sshModeImport')
				}}</SegmentedControlItem>
				<SegmentedControlItem value="generate">{{
					t('editor.sshModeGenerate')
				}}</SegmentedControlItem>
			</SegmentedControl>

			<div v-if="mode === 'import'" class="flex flex-col gap-3">
				<FileUpload
					ref="upload"
					data-testid="ssh-file"
					:max-file-size="MAX_KEY_BYTES"
					:show-file-list="false"
					:dropzone-text="t('editor.sshDrop')"
					:hint="t('editor.sshFormats')"
					:trigger-label="t('editor.sshFile')"
					@files-change="chooseFile"
					@files-reject="rejected"
				/>
				<div class="flex flex-col gap-1">
					<label :for="`${uid}-paste`" class="text-sm font-medium">{{
						t('editor.sshPaste')
					}}</label>
					<Textarea
						:id="`${uid}-paste`"
						v-model="pasted"
						data-testid="ssh-paste"
						@paste="onPaste"
						:invalid="!!props.missing"
						:aria-describedby="props.missing"
						autocomplete="off"
						spellcheck="false"
						mono
					/>
				</div>
				<div v-if="needsPassphrase" class="flex flex-col gap-1">
					<label :for="`${uid}-pass`" class="text-sm font-medium">{{
						t('editor.sshPassphrase')
					}}</label>
					<PasswordInput
						:id="`${uid}-pass`"
						v-model="passphrase"
						data-testid="ssh-passphrase"
						autocomplete="off"
						:aria-describedby="`${uid}-pass-note`"
					/>
					<p :id="`${uid}-pass-note`" class="text-xs text-muted">
						{{ t('editor.sshPassphraseNote') }}
					</p>
				</div>
				<Button
					variant="secondary"
					block
					:leading-icon="Download"
					data-testid="ssh-import"
					:disabled="busy || !pasted"
					@click="importText"
					>{{ t('editor.sshImport') }}</Button
				>
			</div>

			<div v-else class="flex flex-wrap items-end gap-3">
				<Field :label="t('editor.sshKind')" class="min-w-32">
					<NativeSelect
						v-model="kind"
						data-testid="ssh-kind"
						:items="kinds"
					/>
				</Field>
				<Field :label="t('editor.sshComment')" class="min-w-40 flex-1">
					<Input v-model="comment" data-testid="ssh-comment" />
				</Field>
				<Button
					variant="secondary"
					data-testid="ssh-generate"
					:disabled="busy"
					@click="generate"
					>{{ t('editor.sshGenerate') }}</Button
				>
			</div>
			<Spinner
				v-if="busy"
				:label="
					kind.startsWith('rsa')
						? t('editor.sshGeneratingRsa')
						: t('editor.sshWorking')
				"
			/>
		</template>
		<p v-if="error" role="alert" class="text-sm text-danger">
			{{ error }}
		</p>
	</div>
</template>
