<script setup lang="ts">
	import { computed, ref, watch } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { Download } from '@lucide/vue';
	import {
		Alert,
		Button,
		Dialog,
		DialogContent,
		Field,
		Input,
		NativeSelect,
		PasswordInput,
		confirm,
	} from '@wirecore/wirelayer-vue';
	import type { SshExportFormat } from '@wirevault/core-wasm';
	import { cryptoApi } from '@wirevault/client/crypto/cryptoApi';
	import { reportExport } from '@wirevault/client/lib/auditApi';
	import { download, fileName } from '../../lib/transfer';
	import { useVaultStore } from '@wirevault/client/stores/vault';
	import { useTransferError } from '../transfer/transferError';

	const props = defineProps<{
		ssh: {
			privateKey: string | null;
			publicKey: string;
			keyType: string;
			comment?: string;
		};
		title: string;
	}>();
	const { t } = useI18n();
	const errorText = useTransferError();
	const vault = useVaultStore();

	// OpenSSH keeps `.key` (the usual name has no extension, the title does).
	const EXTENSIONS: Record<SshExportFormat, string> = {
		openssh: 'key',
		pkcs8: 'pem',
		pkcs1: 'pem',
		ppk3: 'ppk',
	};

	const open = ref(false);
	const format = ref<SshExportFormat>('openssh');
	const passphrase = ref('');
	const repeat = ref('');
	const comment = ref('');
	const error = ref('');
	const busy = ref(false);

	// PKCS#1 holds RSA keys only.
	const formats = computed(() =>
		(['openssh', 'pkcs8', 'pkcs1', 'ppk3'] as const)
			.filter((f) => f !== 'pkcs1' || /rsa/i.test(props.ssh.keyType))
			.map((value) => ({
				value,
				label: t(`transfer.ssh.formats.${value}`),
			}))
	);

	function reset() {
		format.value = 'openssh';
		passphrase.value = '';
		repeat.value = '';
		comment.value = props.ssh.comment ?? '';
		error.value = '';
	}
	watch(open, reset);
	// Lock always wins: the passphrase and the dialog go.
	watch(
		() => vault.status,
		(status) => {
			if (status === 'unlocked') return;
			reset();
			open.value = false;
		}
	);

	const exportPublic = () =>
		download(
			fileName(props.title, 'pub'),
			props.ssh.publicKey,
			'text/plain'
		);

	async function exportPrivate() {
		error.value = '';
		if (passphrase.value !== repeat.value) {
			error.value = t('transfer.mismatch');
			return;
		}
		const sure = await confirm({
			title: t('transfer.ssh.confirmTitle'),
			description: t('transfer.ssh.confirmBody'),
			confirmLabel: t('transfer.ssh.exportPrivate'),
			cancelLabel: t('organize.cancel'),
			status: 'danger',
		});
		// Lock always wins: no export after the vault locked meanwhile.
		if (!sure || vault.status !== 'unlocked') return;
		busy.value = true;
		try {
			const text = await cryptoApi.exportSshKey(
				props.ssh.privateKey!,
				format.value,
				passphrase.value || undefined,
				comment.value
			);
			if (vault.status !== 'unlocked') return;
			await reportExport();
			download(
				fileName(props.title, EXTENSIONS[format.value]),
				text,
				'text/plain'
			);
			open.value = false;
		} catch (e) {
			error.value = errorText(e);
		} finally {
			busy.value = false;
		}
	}
</script>

<template>
	<div>
		<Button
			variant="secondary"
			data-testid="ssh-export"
			@click="open = true"
			>{{ t('transfer.ssh.export') }}</Button
		>
		<Dialog v-model:open="open">
			<DialogContent
				:title="t('transfer.ssh.title', { title })"
				size="lg"
			>
				<div class="flex flex-col gap-3">
					<Field :label="t('transfer.ssh.format')">
						<NativeSelect
							v-model="format"
							data-testid="ssh-export-format"
							:items="formats"
						/>
					</Field>
					<template v-if="ssh.privateKey">
						<Field :label="t('transfer.ssh.passphrase')">
							<PasswordInput
								v-model="passphrase"
								data-testid="ssh-export-passphrase"
								autocomplete="new-password"
							/>
						</Field>
						<Field :label="t('transfer.ssh.passphraseRepeat')">
							<PasswordInput
								v-model="repeat"
								data-testid="ssh-export-passphrase2"
								autocomplete="new-password"
							/>
						</Field>
					</template>
					<Field :label="t('transfer.ssh.comment')">
						<Input
							v-model="comment"
							data-testid="ssh-export-comment"
						/>
					</Field>
					<Alert
						v-if="ssh.privateKey"
						status="warn"
						:title="t('transfer.ssh.outsideTitle')"
						>{{ t('transfer.ssh.outsideBody') }}</Alert
					>
					<Alert
						v-if="error"
						status="danger"
						data-testid="ssh-export-error"
						>{{ error }}</Alert
					>
				</div>
				<template #footer>
					<div class="flex w-full flex-wrap items-center gap-2">
						<Button
							variant="text"
							data-testid="ssh-export-public"
							@click="exportPublic"
							>{{ t('transfer.ssh.exportPublic') }}</Button
						>
						<div class="ms-auto flex items-center gap-2">
							<Button variant="text" @click="open = false">{{
								t('organize.cancel')
							}}</Button>
							<Button
								v-if="ssh.privateKey"
								:leading-icon="Download"
								:loading="busy"
								data-testid="ssh-export-private"
								@click="exportPrivate"
								>{{ t('transfer.ssh.exportPrivate') }}</Button
							>
						</div>
					</div>
				</template>
			</DialogContent>
		</Dialog>
	</div>
</template>
