<script setup lang="ts">
	import { computed, ref, watch } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { ShieldAlert } from '@lucide/vue';
	import {
		Button,
		Descriptions,
		Dialog,
		DialogContent,
	} from '@wirecore/wirelayer-vue';
	import { useTypeLabels } from '@wirevault/ui/itemTypes';
	import { pairingOf } from './extension';
	import { answer, fieldOf, grantOf, ipc, type Decision } from './ipcStore';

	/// The approval of one `list` or `read` on the local socket
	/// (`ipc://request`), or of the browser extension's pairing or unlock,
	/// over any page. Closing it refuses.
	const { t } = useI18n();

	const open = computed({
		get: () => !!ipc.request,
		set: (now) => {
			if (!now && ipc.request) void answer('deny', ipc.request.requestId);
		},
	});

	// The answer names the request the dialog showed when it was clicked:
	// the id in the DOM, not the store's current one.
	function pick(decision: Decision, event: Event) {
		const shown = (
			event.target as HTMLElement | null
		)?.closest<HTMLElement>('[data-request-id]')?.dataset.requestId;
		if (shown) void answer(decision, Number(shown));
	}

	// The focus goes to the dialog, never to an action: a stray Enter or
	// Space approves nothing (as AgentApproval).
	const root = ref<HTMLElement>();
	watch(
		root,
		(element) => {
			element?.focus();
			setTimeout(() => element?.focus(), 50);
		},
		{ flush: 'post' }
	);

	const found = computed(() =>
		ipc.request?.op === 'read'
			? fieldOf(ipc.request.itemId, ipc.request.fieldId)
			: null
	);
	const labels = useTypeLabels(
		() => found.value?.entry.item.type ?? '',
		() => found.value?.entry.vaultId ?? ''
	);

	// `ipc.title`, `ipc.pairTitle` or `ipc.unlockTitle` and their texts.
	const kind = computed(() =>
		ipc.request?.op === 'extension.pair'
			? 'pair'
			: ipc.request?.op === 'extension.unlock'
				? 'unlock'
				: null
	);

	const rows = computed(() => {
		const request = ipc.request;
		if (!request) return [];
		const unknown = t('agent.unknown');
		const { pid, name } = request.process;
		const what =
			request.op === 'extension.pair'
				? [
						{
							label: t('ipc.browser'),
							value: request.label || unknown,
						},
						{
							id: 'code',
							label: t('ipc.code'),
							value: request.code ?? '',
						},
					]
				: request.op === 'extension.unlock'
					? [
							{
								label: t('ipc.browser'),
								value:
									pairingOf(request.publicKey)?.label ||
									unknown,
							},
						]
					: request.op === 'list'
						? [{ label: t('ipc.what'), value: t('ipc.list') }]
						: [
								{
									label: t('ipc.item'),
									value:
										found.value?.entry.item.title ??
										unknown,
								},
								{
									label: t('ipc.field'),
									value: found.value
										? labels.fieldLabel(found.value.field)
										: unknown,
								},
							];
		return [
			{
				id: 'process',
				label: t('agent.process'),
				value: `${name ?? unknown} (PID ${pid ?? unknown})`,
			},
			...what,
		];
	});
	// "304718" as "304 718"; display only.
	const grouped = (code: string) => code.replace(/^(\d{3})(\d{3})$/, '$1 $2');
	const path = computed(
		() => ipc.request?.process.path ?? t('agent.unknown')
	);
</script>

<template>
	<Dialog v-model:open="open">
		<DialogContent
			:title="t(kind ? `ipc.${kind}Title` : 'ipc.title')"
			:description="t(kind ? `ipc.${kind}Text` : 'ipc.text')"
			status="warn"
			:icon="ShieldAlert"
			size="lg"
		>
			<div
				ref="root"
				tabindex="-1"
				class="flex flex-col gap-4 outline-none"
				data-testid="ipc-approval"
				:data-request-id="ipc.request?.requestId"
			>
				<Descriptions
					:items="rows"
					orientation="horizontal"
					:columns="1"
					bordered
				>
					<template #value-process="{ item }"
						>{{ item.value }}<br /><span
							class="font-mono text-xs [overflow-wrap:anywhere]"
							>{{ path }}</span
						></template
					>
					<template #value-code="{ item }"
						><output
							class="font-mono text-base tracking-wider"
							:aria-label="String(item.value)"
							>{{ grouped(String(item.value)) }}</output
						></template
					>
				</Descriptions>
				<div class="flex flex-col gap-2">
					<span
						v-if="!kind"
						id="ipc-valid"
						class="text-[13px] font-medium"
						>{{ t('agent.validFor') }}</span
					>
					<div
						:role="kind ? undefined : 'group'"
						:aria-labelledby="kind ? undefined : 'ipc-valid'"
						class="flex flex-wrap gap-2"
					>
						<Button
							data-testid="ipc-once"
							@click="pick('once', $event)"
							>{{
								t(kind ? `ipc.${kind}` : 'agent.once')
							}}</Button
						>
						<Button
							v-if="ipc.request && grantOf(ipc.request)"
							variant="secondary"
							data-testid="ipc-until-lock"
							@click="pick('untilLock', $event)"
							>{{ t('agent.untilLock') }}</Button
						>
					</div>
				</div>
				<p v-if="!kind" class="text-sm">
					{{
						t(
							ipc.request?.op === 'read'
								? 'ipc.untilLockRead'
								: 'ipc.untilLockList'
						)
					}}
				</p>
				<div class="flex justify-end border-t border-line pt-3">
					<Button
						variant="secondary"
						data-testid="ipc-deny"
						@click="pick('deny', $event)"
						>{{ t('agent.deny') }}</Button
					>
				</div>
			</div>
		</DialogContent>
	</Dialog>
</template>
