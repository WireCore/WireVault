<script setup lang="ts">
	import { computed, ref, watch } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { ShieldAlert } from '@lucide/vue';
	import { cryptoApi } from '@wirevault/client/crypto/cryptoApi';
	import {
		Button,
		Descriptions,
		Dialog,
		DialogContent,
	} from '@wirecore/wirelayer-vue';
	import {
		agent,
		answer,
		hostLabel,
		sshKeys,
		type Decision,
	} from './agentStore';

	/// The approval of one SSH signature (`agent://request`), over any page.
	/// Closing it refuses.
	const { t } = useI18n();

	const open = computed({
		get: () => !!agent.request,
		set: (now) => {
			if (!now && agent.request)
				void answer('deny', agent.request.requestId);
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

	// The focus goes to the dialog, never to an action (as the extension's
	// PasskeyDialog): a stray Enter or Space approves nothing. On every
	// open (the content mounts each time), and again after the dialog's own
	// first focus.
	const root = ref<HTMLElement>();
	watch(
		root,
		(element) => {
			element?.focus();
			setTimeout(() => element?.focus(), 50);
		},
		{ flush: 'post' }
	);

	const keyOf = (request: { itemId: string; fieldId: string }) =>
		sshKeys().find(
			(k) => k.itemId === request.itemId && k.fieldId === request.fieldId
		);

	// Rust offers the certificate only while it is a valid user certificate of
	// the key, so the row asks the same question.
	const certified = ref(false);
	watch(
		() => agent.request,
		async (request) => {
			certified.value = false;
			const key = request && keyOf(request);
			if (!key?.certificate) return;
			const found = await cryptoApi
				.sshCertificate(
					key.certificate,
					key.publicKey,
					Math.floor(Date.now() / 1000)
				)
				.catch(() => null);
			if (agent.request === request && found?.status === 'valid')
				certified.value = true;
		},
		{ immediate: true }
	);

	// The board's order: key, host, program with its path, fingerprint.
	const rows = computed(() => {
		const request = agent.request;
		if (!request) return [];
		const key = keyOf(request);
		const unknown = t('agent.unknown');
		const { pid, name } = request.process;
		return [
			{ id: 'key', label: t('agent.key'), value: key?.title ?? unknown },
			{
				id: 'host',
				label: t('agent.host'),
				value: request.host
					? hostLabel(request.host)
					: t('agent.noHost'),
			},
			{
				id: 'process',
				label: t('agent.process'),
				value: `${name ?? unknown} (PID ${pid ?? unknown})`,
			},
			{
				id: 'fingerprint',
				label: t('agent.fingerprint'),
				value: key?.fingerprint ?? unknown,
			},
			...(request.forwarded
				? [
						{
							id: 'forwarded',
							label: t('agent.forwarded'),
							value: t('agent.forwardedText'),
						},
					]
				: []),
			...(certified.value
				? [
						{
							id: 'certificate',
							label: t('agent.certificate'),
							value: t('agent.withCertificate'),
						},
					]
				: []),
		];
	});
	const path = computed(
		() => agent.request?.process.path ?? t('agent.unknown')
	);
</script>

<template>
	<Dialog v-model:open="open">
		<DialogContent
			:title="t('agent.title')"
			:description="t('agent.text')"
			status="warn"
			:icon="ShieldAlert"
			size="lg"
		>
			<div
				ref="root"
				tabindex="-1"
				class="flex flex-col gap-4 outline-none"
				data-testid="agent-approval"
				:data-request-id="agent.request?.requestId"
			>
				<Descriptions
					:items="rows"
					orientation="horizontal"
					:columns="1"
					bordered
				>
					<template #value-key="{ item }"
						><strong>{{ item.value }}</strong></template
					>
					<template #value-process="{ item }"
						>{{ item.value }}<br /><span
							class="font-mono text-xs [overflow-wrap:anywhere]"
							>{{ path }}</span
						></template
					>
					<template #value-fingerprint="{ item }"
						><span
							class="font-mono text-xs [overflow-wrap:anywhere]"
							>{{ item.value }}</span
						></template
					>
				</Descriptions>
				<div class="flex flex-col gap-2">
					<span id="agent-valid" class="text-[13px] font-medium">{{
						t('agent.validFor')
					}}</span>
					<div
						role="group"
						aria-labelledby="agent-valid"
						class="flex flex-wrap gap-2"
					>
						<Button
							data-testid="agent-once"
							@click="pick('once', $event)"
							>{{ t('agent.once') }}</Button
						>
						<Button
							variant="secondary"
							data-testid="agent-until-lock"
							@click="pick('untilLock', $event)"
							>{{ t('agent.untilLock') }}</Button
						>
						<Button
							v-if="agent.request?.host"
							variant="secondary"
							data-testid="agent-always"
							@click="pick('always', $event)"
							>{{ t('agent.always') }}</Button
						>
					</div>
				</div>
				<div class="flex justify-end border-t border-line pt-3">
					<Button
						variant="secondary"
						data-testid="agent-deny"
						@click="pick('deny', $event)"
						>{{ t('agent.deny') }}</Button
					>
				</div>
			</div>
		</DialogContent>
	</Dialog>
</template>
