<script setup lang="ts">
	import { computed, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import {
		Alert,
		Button,
		Checkbox,
		Dialog,
		DialogContent,
		Field,
		PasswordInput,
	} from '@wirecore/wirelayer-vue';
	import { score } from '@wirevault/client/lib/passwordStrength';
	import {
		exportBlocked,
		exportCsvFile,
		exportEncrypted,
		useTransferJob,
		type SkippedAttachment,
	} from '../../lib/transfer';
	import { useItemsStore } from '@wirevault/client/stores/items';
	import { useSessionStore } from '@wirevault/client/stores/session';
	import { useTransferError } from './transferError';

	// Same rule as for the master password.
	const MIN_LENGTH = 12;
	const MIN_SCORE = 3;

	const { t } = useI18n();
	const errorText = useTransferError();
	const session = useSessionStore();
	const store = useItemsStore();

	// Every readable vault is chosen unless unchecked here. The org's block is
	// only enforced by this client.
	const unchecked = ref(new Set<string>());
	const vaults = computed(() =>
		store.vaults.map((v) => ({
			id: v.id,
			name: v.name,
			blocked: exportBlocked(v),
			foldersUnreadable: v.foldersUnreadable,
		}))
	);
	const chosen = computed(() =>
		vaults.value
			.filter((v) => !v.blocked && !unchecked.value.has(v.id))
			.map((v) => v.id)
	);
	const withoutFolders = computed(() =>
		vaults.value
			.filter((v) => v.foldersUnreadable && chosen.value.includes(v.id))
			.map((v) => v.name)
	);
	const anyBlocked = computed(() => vaults.value.some((v) => v.blocked));
	function toggle(id: string, on: boolean) {
		const next = new Set(unchecked.value);
		if (on) next.delete(id);
		else next.add(id);
		unchecked.value = next;
	}

	const password = ref('');
	const repeat = ref('');
	const error = ref('');
	const busy = ref(false);
	const csvOpen = ref(false);
	const acknowledged = ref<boolean | 'indeterminate'>(false);
	// The encrypted export only: the CSV never carries attachments.
	const withAttachments = ref<boolean | 'indeterminate'>(false);
	// The attachments the last export had to leave out.
	const skipped = ref<SkippedAttachment[]>([]);

	// Lock or leaving the page: forget everything typed.
	const job = useTransferJob(() => {
		password.value = '';
		repeat.value = '';
		error.value = '';
		skipped.value = [];
		busy.value = false;
		csvOpen.value = false;
		acknowledged.value = false;
	});

	async function run(
		work: (signal: AbortSignal) => Promise<void>,
		signal = job.signal()
	) {
		error.value = '';
		busy.value = true;
		try {
			await work(signal);
		} catch (e) {
			if (!signal.aborted && (e as Error).message !== 'LOCKED')
				error.value = errorText(e);
		} finally {
			if (!signal.aborted) busy.value = false;
		}
	}

	async function encrypted() {
		// Taken before the first await: a lock in between must still abort this run.
		const signal = job.signal();
		error.value = '';
		if (password.value !== repeat.value) {
			error.value = t('transfer.mismatch');
			return;
		}
		const { email, name } = session.user!;
		if (
			password.value.length < MIN_LENGTH ||
			(await score(password.value, [email, ...(name ? [name] : [])])) <
				MIN_SCORE
		) {
			error.value = t('transfer.weak');
			return;
		}
		if (signal.aborted) return;
		await run(async (signal) => {
			skipped.value = [];
			({ skipped: skipped.value } = await exportEncrypted(
				password.value,
				signal,
				chosen.value,
				withAttachments.value === true
			));
			password.value = '';
			repeat.value = '';
		}, signal);
	}

	async function csv() {
		csvOpen.value = false;
		acknowledged.value = false;
		await run((signal) => exportCsvFile(signal, chosen.value));
	}
</script>

<template>
	<section class="flex flex-col gap-4" data-testid="export-panel">
		<h2 class="text-lg font-semibold">{{ t('transfer.exportTitle') }}</h2>
		<p>{{ t('transfer.exportHint') }}</p>
		<form class="flex flex-col gap-3" @submit.prevent="encrypted">
			<div class="flex flex-col gap-2">
				<h3 class="font-semibold">{{ t('transfer.exportVaults') }}</h3>
				<Checkbox
					v-for="v in vaults"
					:key="v.id"
					:checked="!v.blocked && !unchecked.has(v.id)"
					:disabled="v.blocked"
					:data-testid="`export-vault-${v.id}`"
					@update:checked="toggle(v.id, !!$event)"
					>{{ v.name }}</Checkbox
				>
				<p v-if="anyBlocked">{{ t('transfer.exportBlocked') }}</p>
				<Alert
					v-if="withoutFolders.length"
					status="warn"
					data-testid="export-folders-unreadable"
					>{{
						t('transfer.exportFoldersUnreadable', {
							vaults: withoutFolders.join(', '),
						})
					}}</Alert
				>
			</div>
			<Field :label="t('transfer.exportPassword')">
				<PasswordInput
					v-model="password"
					data-testid="export-password"
					autocomplete="new-password"
				/>
			</Field>
			<Field :label="t('transfer.exportPasswordRepeat')">
				<PasswordInput
					v-model="repeat"
					data-testid="export-password2"
					autocomplete="new-password"
				/>
			</Field>
			<Checkbox
				v-model:checked="withAttachments"
				data-testid="export-attachments"
				>{{ t('transfer.exportAttachments') }}</Checkbox
			>
			<div class="flex flex-wrap gap-2">
				<Button
					type="submit"
					:loading="busy"
					:disabled="chosen.length === 0"
					data-testid="export-encrypted"
					>{{ t('transfer.exportEncrypted') }}</Button
				>
				<Button
					variant="secondary"
					:disabled="busy || chosen.length === 0"
					data-testid="export-csv"
					@click="csvOpen = true"
					>{{ t('transfer.exportCsv') }}</Button
				>
			</div>
		</form>
		<Alert v-if="error" status="danger" data-testid="export-error">{{
			error
		}}</Alert>
		<Alert v-if="skipped.length" status="warn" data-testid="export-skipped">
			<p>{{ t('transfer.exportSkipped', { n: skipped.length }) }}</p>
			<ul>
				<li v-for="(s, i) in skipped" :key="i">
					{{ s.title || t('vault.untitled') }}:
					{{ s.name ?? t('attachments.unreadable') }}
				</li>
			</ul>
		</Alert>

		<Dialog v-model:open="csvOpen">
			<DialogContent :title="t('transfer.csvTitle')">
				<div class="flex flex-col gap-3">
					<Alert status="warn" data-testid="csv-warning">{{
						t('transfer.csvWarning')
					}}</Alert>
					<Field :label="t('transfer.csvAcknowledge')">
						<Checkbox v-model:checked="acknowledged" />
					</Field>
				</div>
				<template #footer>
					<Button
						:disabled="acknowledged !== true"
						data-testid="csv-confirm"
						@click="csv"
						>{{ t('transfer.csvConfirm') }}</Button
					>
				</template>
			</DialogContent>
		</Dialog>
	</section>
</template>
