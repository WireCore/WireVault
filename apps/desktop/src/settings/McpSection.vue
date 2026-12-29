<script setup lang="ts">
	import { computed, onMounted, onUnmounted, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { Alert, Code, Field, NativeSelect } from '@wirecore/wirelayer-vue';
	import { useItemsStore } from '@wirevault/client/stores/items';
	import SettingsCard from '@web/components/settings/SettingsCard.vue';
	import { clientsOf, itemOf, readLog, type McpCall } from './mcpLog';

	// Which AI programs used WireVault on this computer (`wirevault mcp`),
	// from the CLI's log. The server knows nothing of them.
	const i18n = useI18n();
	const { t, locale } = i18n;
	const items = useItemsStore();

	const SHOWN = 100;
	const SETUP = '{ "command": "wirevault", "args": ["mcp"] }';

	const calls = ref<McpCall[]>([]);
	const failed = ref(false);
	const loaded = ref(false);
	async function load() {
		try {
			calls.value = await readLog();
			failed.value = false;
		} catch {
			failed.value = true;
		}
		loaded.value = true;
	}
	// Back from the AI program: its calls since then.
	const reload = () => void load();
	onMounted(() => {
		reload();
		window.addEventListener('focus', reload);
	});
	onUnmounted(() => window.removeEventListener('focus', reload));

	const clients = computed(() => clientsOf(calls.value));
	const client = ref('');
	const choices = computed(() => [
		{ value: '', label: t('desktopSettings.mcp.all') },
		...clients.value.map((c) => ({ value: c.name, label: c.name })),
	]);
	const shown = computed(() =>
		calls.value
			.filter((c) => !client.value || c.client === client.value)
			.slice(0, SHOWN)
	);

	const at = (time: number) =>
		new Date(time).toLocaleString(locale.value, {
			dateStyle: 'short',
			timeStyle: 'short',
		});
	function action(call: McpCall) {
		const key = `desktopSettings.mcp.tools.${call.tool}`;
		const text = i18n.te(key) ? t(key) : call.tool;
		return call.command ? `${text}: ${call.command}` : text;
	}
	// The titles of the entries; a deleted one or one of another account
	// keeps what the reference says.
	const entries = (call: McpCall) =>
		[...new Set(call.references.map(itemOf))]
			.filter(Boolean)
			.map((id) => items.items.get(id)?.item.title ?? id)
			.join(', ');
</script>

<template>
	<SettingsCard
		:title="t('desktopSettings.mcp.title')"
		:hint="t('desktopSettings.mcp.hint')"
	>
		<Alert v-if="failed" status="warn" data-testid="mcp-error">{{
			t('desktopSettings.mcp.error')
		}}</Alert>
		<template v-else-if="loaded && !calls.length">
			<p class="m-0 text-sm" data-testid="mcp-none">
				{{ t('desktopSettings.mcp.none') }}
			</p>
			<Code :code="SETUP" />
		</template>
		<template v-else-if="calls.length">
			<h3 class="m-0 font-semibold">
				{{ t('desktopSettings.mcp.programs') }}
			</h3>
			<ul class="m-0 flex list-none flex-col gap-2 p-0">
				<li
					v-for="c in clients"
					:key="c.name"
					class="flex flex-wrap items-center justify-between gap-x-3 rounded-xl border border-line px-3 py-2.5"
					data-testid="mcp-client"
				>
					<span
						class="min-w-0 font-semibold [overflow-wrap:anywhere]"
						>{{ c.name }}</span
					>
					<span class="text-sm text-muted">{{
						t(
							'desktopSettings.mcp.used',
							{ count: c.calls, at: at(c.last) },
							c.calls
						)
					}}</span>
				</li>
			</ul>
			<div class="mt-2 flex flex-wrap items-end justify-between gap-2">
				<h3 class="m-0 font-semibold">
					{{ t('desktopSettings.mcp.calls') }}
				</h3>
				<Field
					v-if="clients.length > 1"
					:label="t('desktopSettings.mcp.program')"
				>
					<NativeSelect
						v-model="client"
						:items="choices"
						data-testid="mcp-filter"
					/>
				</Field>
			</div>
			<ul
				class="m-0 flex max-h-96 list-none flex-col divide-y divide-line overflow-y-auto p-0 text-sm"
				tabindex="0"
				:aria-label="t('desktopSettings.mcp.calls')"
			>
				<li
					v-for="(call, i) in shown"
					:key="i"
					class="flex flex-col gap-0.5 py-2"
					data-testid="mcp-call"
				>
					<span class="flex justify-between gap-3">
						<span
							class="min-w-0 font-medium [overflow-wrap:anywhere]"
							>{{ action(call)
							}}<span v-if="call.failed" class="text-danger">
								({{ t('desktopSettings.mcp.failed') }})</span
							></span
						>
						<time class="shrink-0 text-muted tabular-nums">{{
							at(call.time)
						}}</time>
					</span>
					<span class="text-muted [overflow-wrap:anywhere]">{{
						[call.client, entries(call)].filter(Boolean).join(' · ')
					}}</span>
				</li>
			</ul>
			<p class="m-0 text-sm text-muted">
				{{ t('desktopSettings.mcp.note') }}
			</p>
		</template>
	</SettingsCard>
</template>
