<script setup lang="ts">
	import { computed, ref, watch } from 'vue';
	import { useI18n } from 'vue-i18n';
	import {
		Alert,
		Badge,
		Button,
		Dialog,
		DialogContent,
	} from '@wirecore/wirelayer-vue';
	import type { FieldJs, ItemJs } from '@wirevault/core-wasm';
	import {
		useItemsStore,
		type DecryptedItem,
	} from '@wirevault/client/stores/items';
	import { useVaultStore } from '@wirevault/client/stores/vault';
	import { useErrorText } from '@wirevault/ui/errorText';
	import { useTypeLabels } from '@wirevault/ui/itemTypes';
	import { canWrite, diffItems } from './model';

	type Version = { revision: number; createdAt: string; item: ItemJs };

	const props = defineProps<{ entry: DecryptedItem }>();
	const open = defineModel<boolean>('open', { required: true });
	const { t } = useI18n();
	const errorText = useErrorText();
	const items = useItemsStore();
	const vault = useVaultStore();
	const { fieldLabel } = useTypeLabels(
		() => props.entry.item.type,
		() => props.entry.vaultId
	);

	const versions = ref<Version[]>([]);
	const chosen = ref<number | null>(null);
	// Diff rows whose secret value the user revealed.
	const revealed = ref(new Set<string>());
	const error = ref('');
	const busy = ref(false);
	// Raised by `reset`: a load that finishes later must not fill the dialog.
	let run = 0;

	function reset() {
		run++;
		versions.value = [];
		chosen.value = null;
		revealed.value = new Set();
		error.value = '';
	}

	async function load() {
		const mine = run;
		try {
			const list = await items.history(props.entry.id);
			if (mine === run) versions.value = list;
		} catch (e) {
			if (mine === run) error.value = errorText(e);
		}
	}

	watch(
		open,
		(now) => {
			reset();
			if (now) void load();
		},
		{ immediate: true }
	);
	// Lock always wins: no decrypted version stays on screen.
	watch(
		() => vault.status,
		(status) => {
			if (status === 'unlocked') return;
			reset();
			open.value = false;
		}
	);

	const version = computed(() =>
		versions.value.find((v) => v.revision === chosen.value)
	);
	// A version is named by its own type: its template while that exists,
	// otherwise its stored labels.
	const { fieldLabel: versionLabel } = useTypeLabels(
		() => version.value?.item.type ?? props.entry.item.type,
		() => props.entry.vaultId
	);
	const diffs = computed(() =>
		version.value ? diffItems(version.value.item, props.entry.item) : []
	);
	const identical = computed(() =>
		diffs.value.every((d) => d.kind === 'same')
	);
	const parts = (d: { parts: string[] }) =>
		d.parts
			.map((p) => t(`organize.part${p[0].toUpperCase()}${p.slice(1)}`))
			.join(', ');

	const label = (diff: {
		id: string;
		version?: FieldJs;
		current?: FieldJs;
	}) => {
		if (diff.id === 'title') return t('editor.title');
		return diff.version
			? versionLabel(diff.version)
			: fieldLabel(diff.current!);
	};
	// Secrets and structured values stay hidden until revealed; a passkey
	// shows only who it is for, never its private key.
	const secret = (f: FieldJs) =>
		f.type !== 'passkey' &&
		(['concealed', 'totp', 'sshKey'].includes(f.type) ||
			(typeof f.value === 'object' && f.value !== null));
	const shown = (f: FieldJs, key: string) => {
		if (f.type === 'passkey') {
			const p = f.value as { rpId: string; userName: string };
			return `${p.rpId} · ${p.userName}`;
		}
		if (secret(f) && !revealed.value.has(key)) return '••••••';
		return typeof f.value === 'string' ? f.value : JSON.stringify(f.value);
	};
	const hasSecret = (d: { version?: FieldJs; current?: FieldJs }) =>
		[d.version, d.current].some((f) => f && secret(f));
	function toggle(id: string) {
		const next = new Set(revealed.value);
		if (!next.delete(id)) next.add(id);
		revealed.value = next;
	}

	async function restore() {
		if (!version.value) return;
		busy.value = true;
		error.value = '';
		try {
			await items.restoreVersion(props.entry.id, version.value.revision);
			open.value = false;
		} catch (e) {
			error.value = errorText(e);
		} finally {
			busy.value = false;
		}
	}
</script>

<template>
	<Dialog v-model:open="open">
		<DialogContent :title="t('organize.historyTitle')">
			<div class="flex flex-col gap-3">
				<Alert v-if="error" status="danger">{{ error }}</Alert>
				<p v-if="!versions.length && !error">
					{{ t('organize.historyEmpty') }}
				</p>
				<ul
					v-if="versions.length"
					:aria-label="t('organize.historyVersions')"
					class="flex flex-col gap-1"
				>
					<li v-for="v in versions" :key="v.revision">
						<Button
							variant="secondary"
							data-testid="history-version"
							:data-revision="v.revision"
							:aria-pressed="v.revision === chosen"
							@click="chosen = v.revision"
							>{{
								t('organize.historyRevision', {
									revision: v.revision,
								})
							}}
							·
							{{ new Date(v.createdAt).toLocaleString() }}</Button
						>
					</li>
				</ul>
				<template v-if="version">
					<p class="text-sm">{{ t('organize.historyHint') }}</p>
					<p v-if="identical">
						{{ t('organize.historyNoDiff') }}
					</p>
					<div
						v-for="diff in diffs"
						:key="diff.id"
						:data-testid="`diff-${diff.id}`"
						:data-kind="diff.kind"
						class="flex flex-col gap-1"
					>
						<span class="flex items-center gap-2 font-medium">
							{{ label(diff) }}
							<Badge>{{
								t(
									`organize.diff${diff.kind[0].toUpperCase()}${diff.kind.slice(1)}`
								)
							}}</Badge>
						</span>
						<p v-if="diff.kind === 'changed'" class="text-sm">
							{{
								t('organize.diffChangedParts', {
									parts: parts(diff),
								})
							}}
						</p>
						<p v-if="diff.version" class="break-all">
							<span class="text-sm"
								>{{ t('organize.diffVersion') }}:</span
							>
							{{ shown(diff.version, diff.id) }}
						</p>
						<p v-if="diff.current" class="break-all">
							<span class="text-sm"
								>{{ t('organize.diffCurrent') }}:</span
							>
							{{ shown(diff.current, diff.id) }}
						</p>
						<Button
							v-if="hasSecret(diff)"
							variant="secondary"
							size="sm"
							data-testid="diff-reveal"
							@click="toggle(diff.id)"
							>{{
								revealed.has(diff.id)
									? t('vault.hide')
									: t('vault.show')
							}}</Button
						>
					</div>
				</template>
			</div>
			<template #footer>
				<Button
					v-if="canWrite(items.vaults, entry.vaultId)"
					data-testid="history-restore"
					:disabled="!version || busy"
					@click="restore"
					>{{ t('organize.historyRestore') }}</Button
				>
			</template>
		</DialogContent>
	</Dialog>
</template>
