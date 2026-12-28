<script setup lang="ts">
	import { computed, ref, watch } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { Eye, EyeOff, History } from '@lucide/vue';
	import {
		Alert,
		Button,
		Dialog,
		DialogContent,
		IconButton,
	} from '@wirecore/wirelayer-vue';
	import type { FieldJs, ItemJs } from '@wirevault/core-wasm';
	import {
		useItemsStore,
		type DecryptedItem,
	} from '@wirevault/client/stores/items';
	import { useVaultStore } from '@wirevault/client/stores/vault';
	import { useErrorText } from '@wirevault/ui/errorText';
	import { useTypeLabels } from '@wirevault/ui/itemTypes';
	import { canEditItem, diffItems } from './model';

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
	// What differs goes into the table, the rest is named under it.
	const changes = computed(() =>
		diffs.value.filter((d) => d.kind !== 'same')
	);
	const unchanged = computed(() =>
		diffs.value.filter((d) => d.kind === 'same')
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
		if ((diff.version ?? diff.current)?.type === 'icon')
			return t('editor.icon');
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
		<DialogContent
			:title="t('organize.historyTitle', { title: entry.item.title })"
			size="xl"
		>
			<div class="flex flex-col gap-4">
				<Alert v-if="error" status="danger">{{ error }}</Alert>
				<p v-if="!versions.length && !error">
					{{ t('organize.historyEmpty') }}
				</p>
				<div
					v-if="versions.length"
					class="grid gap-4 sm:grid-cols-[13rem_minmax(0,1fr)]"
				>
					<ul
						:aria-label="t('organize.historyVersions')"
						class="flex min-w-0 flex-col gap-1"
					>
						<li v-for="v in versions" :key="v.revision">
							<button
								type="button"
								data-testid="history-version"
								:data-revision="v.revision"
								:aria-pressed="v.revision === chosen"
								class="flex w-full flex-col rounded-lg px-3 py-2 text-start hover:bg-line focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fg aria-pressed:bg-line"
								@click="chosen = v.revision"
							>
								<span class="text-sm font-semibold">{{
									t('organize.historyRevision', {
										revision: v.revision,
									})
								}}</span>
								<span class="text-xs text-muted">{{
									new Date(v.createdAt).toLocaleString()
								}}</span>
							</button>
						</li>
					</ul>
					<div v-if="version" class="flex min-w-0 flex-col gap-3">
						<p v-if="identical" class="text-sm">
							{{ t('organize.historyNoDiff') }}
						</p>
						<table v-if="changes.length" class="w-full text-sm">
							<thead>
								<tr class="text-start text-muted">
									<th
										class="py-2 pe-3 text-start font-normal"
									>
										{{ t('organize.diffField') }}
									</th>
									<th
										class="py-2 pe-3 text-start font-normal"
									>
										{{
											t('organize.historyRevision', {
												revision: version.revision,
											})
										}}
									</th>
									<th class="py-2 text-start font-normal">
										{{ t('organize.diffCurrent') }}
									</th>
								</tr>
							</thead>
							<tbody>
								<tr
									v-for="diff in changes"
									:key="diff.id"
									:data-testid="`diff-${diff.id}`"
									:data-kind="diff.kind"
									class="border-t border-line align-top"
								>
									<th
										class="py-3 pe-3 text-start font-normal"
									>
										<span class="flex items-center gap-1">
											{{ label(diff) }}
											<IconButton
												v-if="hasSecret(diff)"
												:icon="
													revealed.has(diff.id)
														? EyeOff
														: Eye
												"
												:label="
													revealed.has(diff.id)
														? t('vault.hide')
														: t('vault.show')
												"
												variant="text"
												size="sm"
												data-testid="diff-reveal"
												@click="toggle(diff.id)"
											/>
										</span>
										<span
											v-if="diff.kind === 'changed'"
											class="text-xs text-muted"
											>{{
												t('organize.diffChangedParts', {
													parts: parts(diff),
												})
											}}</span
										>
									</th>
									<td class="py-3 pe-3 break-all">
										<img
											v-if="diff.version?.type === 'icon'"
											:src="String(diff.version.value)"
											:alt="t('editor.icon')"
											class="size-10 rounded-lg object-cover"
										/>
										<template v-else-if="diff.version">{{
											shown(diff.version, diff.id)
										}}</template>
										<span v-else class="text-muted">{{
											t('organize.diffRemoved')
										}}</span>
									</td>
									<td class="py-3 break-all">
										<img
											v-if="diff.current?.type === 'icon'"
											:src="String(diff.current.value)"
											:alt="t('editor.icon')"
											class="size-10 rounded-lg object-cover"
										/>
										<template v-else-if="diff.current">{{
											shown(diff.current, diff.id)
										}}</template>
										<span v-else class="text-muted">{{
											t('organize.diffAdded')
										}}</span>
									</td>
								</tr>
							</tbody>
						</table>
						<p
							v-if="unchanged.length"
							class="text-xs text-muted"
							data-testid="history-unchanged"
						>
							{{ t('organize.diffSame') }}:
							{{ unchanged.map(label).join(', ') }}
						</p>
					</div>
				</div>
				<p v-if="version" class="text-sm text-muted">
					{{
						t('organize.historyHint', {
							revision: version.revision,
						})
					}}
				</p>
			</div>
			<template #footer>
				<Button variant="text" @click="open = false">{{
					t('organize.historyClose')
				}}</Button>
				<Button
					v-if="canEditItem(items, entry)"
					:leading-icon="History"
					data-testid="history-restore"
					:disabled="!version || busy"
					@click="restore"
					>{{
						version
							? t('organize.historyRestore', {
									revision: version.revision,
								})
							: t('organize.historyRestoreNone')
					}}</Button
				>
			</template>
		</DialogContent>
	</Dialog>
</template>
