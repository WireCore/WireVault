<script setup lang="ts">
	import { computed, ref, watch } from 'vue';
	import { useI18n } from 'vue-i18n';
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

	const rows = computed(() => {
		const request = agent.request;
		if (!request) return [];
		const key = sshKeys().find(
			(k) => k.itemId === request.itemId && k.fieldId === request.fieldId
		);
		const unknown = t('agent.unknown');
		const { pid, name, path } = request.process;
		return [
			{ label: t('agent.key'), value: key?.title ?? unknown },
			{
				label: t('agent.fingerprint'),
				value: key?.fingerprint ?? unknown,
			},
			{
				label: t('agent.process'),
				value: `${name ?? unknown} (PID ${pid ?? unknown})`,
			},
			{ label: t('agent.path'), value: path ?? unknown },
			{
				label: t('agent.host'),
				value: request.host
					? hostLabel(request.host)
					: t('agent.noHost'),
			},
		];
	});
</script>

<template>
	<Dialog v-model:open="open">
		<DialogContent
			:title="t('agent.title')"
			:description="t('agent.text')"
			size="xl"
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
				/>
				<div class="flex flex-wrap gap-2">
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
					<Button
						variant="danger"
						data-testid="agent-deny"
						@click="pick('deny', $event)"
						>{{ t('agent.deny') }}</Button
					>
				</div>
			</div>
		</DialogContent>
	</Dialog>
</template>
