<script setup lang="ts">
	import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue';
	import { onBeforeRouteLeave } from 'vue-router';
	import { useI18n } from 'vue-i18n';
	import {
		Alert,
		Button,
		Field,
		FileUpload,
		NativeSelect,
		PasswordInput,
		Progress,
		confirm,
	} from '@wirecore/wirelayer-vue';
	import type {
		CsvMappingJs,
		ImportDetectedJs,
		ImportOptionsJs,
		ImportResultJs,
		ImportWarningJs,
	} from '@wirevault/core-wasm';
	import {
		EXPORT_ENTRY,
		ImportBatchError,
		MAX_ARCHIVE_FILE,
		MAX_IMPORT_FILE,
		inImportWorker,
		openArchive,
		readExportEntry,
		runImport,
		useTransferJob,
		type ImportArchive,
		type ImportOutcome,
		type ImportProgress,
	} from '../../lib/transfer';
	import { isZip, readZip } from '../../lib/zip';
	import { attachmentLimit } from '@wirevault/client/lib/attachmentApi';
	import { useItemsStore } from '@wirevault/client/stores/items';
	import { useSessionStore } from '@wirevault/client/stores/session';
	import { useVaultStore } from '@wirevault/client/stores/vault';
	import { canWrite, targetVault } from '../vault/model';
	import CsvMapping from './CsvMapping.vue';
	import { useTransferError } from './transferError';

	type Step =
		'file' | 'password' | 'mapping' | 'preview' | 'running' | 'done';
	const PREVIEW_ROWS = 5;
	// A KeePass key file is a few hundred bytes; anything bigger is not one.
	const MAX_KEY_FILE = 1024 * 1024;

	const i18n = useI18n();
	const { t } = i18n;
	const errorText = useTransferError();
	const items = useItemsStore();
	const vault = useVaultStore();
	const session = useSessionStore();

	// Every vault with write; the first private one until the user picks.
	const picked = ref('');
	const target = computed({
		get: () => picked.value || targetVault(items.vaults) || '',
		set: (id: string) => (picked.value = id),
	});
	const targets = computed(() =>
		items.vaults
			.filter((v) => canWrite(items.vaults, v.id))
			.map((v) => ({ value: v.id, label: v.name }))
	);

	const step = ref<Step>('file');
	const error = ref('');
	const busy = ref(false);
	const password = ref('');
	const kind = ref<ImportDetectedJs['kind']>();
	const keyFile = ref<File>();
	const keyInput = ref<HTMLInputElement>();
	const headers = ref<string[]>([]);
	const rows = ref<string[][]>([]);
	const progress = ref<ImportProgress>({ phase: 'seal', done: 0, total: 0 });
	const outcome = shallowRef<ImportOutcome | null>(null);
	// Parsed items are plaintext: kept out of the reactive system and dropped
	// as soon as they are sealed or the vault locks.
	const result = shallowRef<ImportResultJs | null>(null);
	let file: Uint8Array | undefined;
	// A container with attachments: its entries, then (with the password)
	// the worker that holds its export key.
	let entries: Map<string, Blob> | undefined;
	let archive: ImportArchive | undefined;
	const upload = ref<InstanceType<typeof FileUpload>>();

	function reset() {
		file = undefined;
		entries = undefined;
		archive?.close();
		archive = undefined;
		result.value = null;
		outcome.value = null;
		password.value = '';
		kind.value = undefined;
		keyFile.value = undefined;
		headers.value = [];
		rows.value = [];
		error.value = '';
		busy.value = false;
		step.value = 'file';
	}
	// Lock always wins: the job's worker is terminated by its signal.
	const job = useTransferJob(reset);

	const counts = computed(() => {
		const byType = new Map<string, number>();
		for (const i of result.value?.items ?? [])
			byType.set(i.item.type, (byType.get(i.item.type) ?? 0) + 1);
		return [...byType];
	});
	const typeName = (type: string) =>
		i18n.te(`templates.${type}.name`) ? t(`templates.${type}.name`) : type;
	const warningText = (w: ImportWarningJs) =>
		`${
			i18n.te(`transfer.warning.${w.code}`)
				? t(`transfer.warning.${w.code}`)
				: w.code
		}${w.detail ? ` (${w.detail})` : ''} #${w.rowOrIndex}`;
	// Each folder that does not fit has a line: only the first ones, then how
	// many more.
	const FOLDER_LINES = 10;
	const warnings = computed(() => {
		const all = (outcome.value ?? result.value)?.warnings ?? [];
		const isFolder = (w: ImportWarningJs) => w.code === 'FOLDER_TRUNCATED';
		const folders = all.filter(isFolder);
		const rest = folders.length - FOLDER_LINES;
		return [
			...all.filter((w) => !isFolder(w)).map(warningText),
			...folders.slice(0, FOLDER_LINES).map(warningText),
			...(rest > 0 ? [t('transfer.moreFolders', { n: rest }, rest)] : []),
		];
	});

	const isLocked = (e: unknown) => (e as Error).message === 'LOCKED';

	// Runs a step in the import worker; on failure `back` is where the user
	// continues. A lock resets everything, so nothing is shown then.
	async function parse(
		work: (signal: AbortSignal) => Promise<void>,
		back: Step,
		signal: AbortSignal
	) {
		error.value = '';
		busy.value = true;
		try {
			await work(signal);
		} catch (e) {
			if (signal.aborted || isLocked(e)) return;
			error.value = errorText(e);
			step.value = back;
		} finally {
			if (!signal.aborted) busy.value = false;
		}
	}

	async function open(files: File[]) {
		// Taken before the first await: a lock in between must still abort this run.
		const signal = job.signal();
		const chosen = files[0];
		if (!chosen) return;
		upload.value?.clear();
		reset();
		await parse(
			async (signal) => {
				let found: Map<string, Blob> | undefined;
				let bytes: Uint8Array;
				// An export with attachments (stored entries, one is the export
				// file). Any other ZIP (a 1PUX is deflated) is read whole.
				if (await isZip(chosen))
					found = await readZip(chosen).catch(() => undefined);
				if (found?.has(EXPORT_ENTRY))
					bytes = await readExportEntry(found);
				else {
					found = undefined;
					if (chosen.size > MAX_IMPORT_FILE)
						throw new Error('IMPORT_TOO_LARGE');
					bytes = new Uint8Array(await chosen.arrayBuffer());
				}
				if (signal.aborted) return;
				file = bytes;
				entries = found;
				const detected: ImportDetectedJs = await inImportWorker(
					signal,
					(w) => w.detectImport(bytes)
				);
				if (found && detected.kind !== 'wireVault')
					throw new Error('IMPORT_FORMAT');
				kind.value = detected.kind;
				if (
					detected.kind === 'wireVault' ||
					detected.kind === 'kdbx' ||
					(detected.kind === 'bitwardenJson' &&
						detected.passwordProtected)
				)
					step.value = 'password';
				else if (detected.kind === 'genericCsv') {
					headers.value = detected.headers;
					rows.value = await inImportWorker(signal, (w) =>
						w.previewCsv(bytes, detected.delimiter, PREVIEW_ROWS)
					);
					step.value = 'mapping';
				} else await convert({}, signal);
			},
			'file',
			signal
		);
	}

	async function convert(options: ImportOptionsJs, signal: AbortSignal) {
		const bytes = file!;
		if (entries) {
			const opened = await openArchive(
				options.password ?? '',
				bytes,
				entries,
				signal
			);
			archive = opened.archive;
			result.value = opened.result;
		} else {
			const withFiles = kind.value === 'onePux' || kind.value === 'kdbx';
			if (withFiles)
				options.maxAttachmentBytes = await attachmentLimit().catch(
					() => undefined
				);
			if (kind.value === 'kdbx' && keyFile.value) {
				if (keyFile.value.size > MAX_KEY_FILE)
					throw new Error('IMPORT_TOO_LARGE');
				options.keyFile = new Uint8Array(
					await keyFile.value.arrayBuffer()
				);
			}
			result.value = await inImportWorker(signal, (w) =>
				w.importFile(bytes, options)
			);
		}
		file = undefined;
		password.value = '';
		keyFile.value = undefined;
		if (keyInput.value) keyInput.value.value = '';
		step.value = 'preview';
	}

	const submitPassword = () =>
		parse(
			(signal) => convert({ password: password.value }, signal),
			'password',
			job.signal()
		);
	const submitMapping = (mapping: CsvMappingJs) =>
		parse(
			(signal) => convert({ mapping }, signal),
			'mapping',
			job.signal()
		);

	// Leaving while the import runs would drop the rest and leave the saved
	// batches behind. A lock or a forced redirect still wins without asking.
	const FORCED = ['login', 'unlock', 'two-factor-setup', 'offline'];
	onBeforeRouteLeave(async (to) => {
		if (
			step.value !== 'running' ||
			vault.status !== 'unlocked' ||
			!session.user ||
			FORCED.includes(String(to.name))
		)
			return true;
		const saved = progress.value.phase === 'send' ? progress.value.done : 0;
		const leave = await confirm({
			title: t('transfer.leave.title'),
			description: t('transfer.leave.body', { saved }),
			confirmLabel: t('transfer.leave.confirm'),
			cancelLabel: t('transfer.leave.stay'),
			status: 'danger',
		});
		return leave;
	});
	const warnUnload = (event: BeforeUnloadEvent) => event.preventDefault();
	watch(step, (now) => {
		if (now === 'running')
			window.addEventListener('beforeunload', warnUnload);
		else window.removeEventListener('beforeunload', warnUnload);
	});
	onBeforeUnmount(() =>
		window.removeEventListener('beforeunload', warnUnload)
	);

	async function start() {
		const signal = job.signal();
		const parsed = result.value!;
		step.value = 'running';
		error.value = '';
		progress.value = { phase: 'seal', done: 0, total: parsed.items.length };
		try {
			outcome.value = await runImport(
				parsed,
				signal,
				(p) => {
					if (!signal.aborted) progress.value = p;
				},
				target.value,
				archive
			);
			result.value = null;
			step.value = 'done';
		} catch (e) {
			if (signal.aborted || isLocked(e)) return;
			// A second try would duplicate what is stored: start over.
			result.value = null;
			error.value =
				e instanceof ImportBatchError
					? errorText(e)
					: `${t('transfer.nothingSaved')} ${errorText(e)}`;
			step.value = 'file';
		} finally {
			archive?.close();
			archive = undefined;
		}
	}
</script>

<template>
	<section class="flex flex-col gap-4" data-testid="import-wizard">
		<h2 class="text-lg font-semibold">{{ t('transfer.importTitle') }}</h2>
		<p>{{ t('transfer.importHint') }}</p>

		<FileUpload
			v-if="['file', 'password', 'mapping'].includes(step)"
			ref="upload"
			variant="button"
			data-testid="import-file"
			:max-file-size="MAX_ARCHIVE_FILE"
			:show-file-list="false"
			:trigger-label="t('transfer.chooseFile')"
			@files-change="open"
			@files-reject="error = t('transfer.errors.IMPORT_TOO_LARGE')"
		/>
		<p v-if="busy" role="status">{{ t('transfer.working') }}</p>
		<Alert v-if="error" status="danger" data-testid="import-error">{{
			error
		}}</Alert>

		<form
			v-if="step === 'password'"
			class="flex flex-col gap-3"
			@submit.prevent="submitPassword"
		>
			<Field :label="t('transfer.importPassword')">
				<PasswordInput
					v-model="password"
					data-testid="import-password"
					autocomplete="off"
				/>
			</Field>
			<label v-if="kind === 'kdbx'" class="flex flex-col gap-1">
				<span class="text-sm font-medium">{{
					t('transfer.keyFile')
				}}</span>
				<input
					ref="keyInput"
					type="file"
					data-testid="import-keyfile"
					@change="
						keyFile = ($event.target as HTMLInputElement).files?.[0]
					"
				/>
			</label>
			<Button
				type="submit"
				:loading="busy"
				data-testid="import-password-submit"
				>{{ t('transfer.continue') }}</Button
			>
		</form>

		<CsvMapping
			v-if="step === 'mapping'"
			:headers="headers"
			:rows="rows"
			@submit="submitMapping"
		/>

		<div
			v-if="step === 'preview' && result"
			class="flex flex-col gap-3"
			data-testid="import-preview"
		>
			<h3 class="font-semibold">{{ t('transfer.previewTitle') }}</h3>
			<p>
				{{ t('transfer.previewTotal', { count: result.items.length }) }}
			</p>
			<ul>
				<li v-for="[type, n] in counts" :key="type">
					{{ typeName(type) }}: {{ n }}
				</li>
			</ul>
			<p>
				{{
					t('transfer.previewFolders', {
						count: result.folders.length,
					})
				}}
			</p>
			<label v-if="targets.length > 1" class="flex flex-col gap-1">
				<span class="text-sm font-medium">{{
					t('transfer.target')
				}}</span>
				<NativeSelect
					v-model="target"
					:items="targets"
					data-testid="import-target"
				/>
			</label>
			<Alert v-if="items.items.size" status="warn">{{
				t('transfer.nonEmpty')
			}}</Alert>
			<ul v-if="warnings.length" class="max-h-64 overflow-auto">
				<li v-for="(w, i) in warnings" :key="i">
					{{ w }}
				</li>
			</ul>
			<Button data-testid="import-start" @click="start">{{
				t('transfer.start')
			}}</Button>
		</div>

		<Progress
			v-if="step === 'running'"
			:value="progress.done"
			:max="progress.total || 1"
			:label="t(`transfer.progress.${progress.phase}`)"
			show-value
			:value-text="
				() =>
					t('transfer.progress.count', {
						done: progress.done,
						total: progress.total,
					})
			"
		/>

		<div
			v-if="step === 'done' && outcome"
			class="flex flex-col gap-2"
			data-testid="import-done"
		>
			<Alert status="success">{{
				t('transfer.done', { count: outcome.items })
			}}</Alert>
			<ul v-if="warnings.length" class="max-h-64 overflow-auto">
				<li v-for="(w, i) in warnings" :key="i">
					{{ w }}
				</li>
			</ul>
		</div>
	</section>
</template>
