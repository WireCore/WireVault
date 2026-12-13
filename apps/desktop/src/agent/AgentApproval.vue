<script setup lang="ts">
	import { computed } from 'vue';
	import { useI18n } from 'vue-i18n';
	import {
		Button,
		Descriptions,
		Dialog,
		DialogContent,
	} from '@wirecore/wirelayer-vue';
	import { agent, answer, hostLabel, sshKeys } from './agentStore';

	/// The approval of one SSH signature (`agent://request`), over any page.
	/// Closing it refuses.
	const { t } = useI18n();

	const open = computed({
		get: () => !!agent.request,
		set: (now) => {
			if (!now) void answer('deny');
		},
	});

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
			<div class="flex flex-col gap-4" data-testid="agent-approval">
				<Descriptions
					:items="rows"
					orientation="horizontal"
					:columns="1"
				/>
				<div class="flex flex-wrap gap-2">
					<Button data-testid="agent-once" @click="answer('once')">{{
						t('agent.once')
					}}</Button>
					<Button
						variant="secondary"
						data-testid="agent-until-lock"
						@click="answer('untilLock')"
						>{{ t('agent.untilLock') }}</Button
					>
					<Button
						v-if="agent.request?.host"
						variant="secondary"
						data-testid="agent-always"
						@click="answer('always')"
						>{{ t('agent.always') }}</Button
					>
					<Button
						variant="danger"
						data-testid="agent-deny"
						@click="answer('deny')"
						>{{ t('agent.deny') }}</Button
					>
				</div>
			</div>
		</DialogContent>
	</Dialog>
</template>
