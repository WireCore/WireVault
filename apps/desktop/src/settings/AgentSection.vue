<script setup lang="ts">
	import { computed, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import {
		Alert,
		Button,
		Checkbox,
		Code,
		Field,
		Input,
		Switch,
	} from '@wirecore/wirelayer-vue';
	import {
		agent,
		forgetGrant,
		hostLabel,
		nameHost,
		setAgentEnabled,
		setOffered,
		sshKeys,
	} from '../agent/agentStore';
	import SshCertificateStatus from '@web/components/vault/SshCertificateStatus.vue';

	// Shown only while unlocked: the keys come from the open vault.
	const { t } = useI18n();
	const keys = computed(() => sshKeys());
	const offered = (itemId: string, fieldId: string) =>
		agent.settings.offered.includes(`${itemId}/${fieldId}`);

	// The lines for ssh: the Windows pipe in PowerShell, else a POSIX shell.
	const lines = computed(() => {
		const address = agent.status?.address;
		if (!agent.status?.running || !address) return [];
		const windows = address.startsWith('\\\\.\\pipe\\');
		return [
			windows
				? `$env:SSH_AUTH_SOCK="${address}"`
				: `export SSH_AUTH_SOCK=${address}`,
			`IdentityAgent ${address}`,
		];
	});

	// `<itemId>/<fieldId>/<fingerprint>`; a fingerprint may hold a `/`.
	const grants = computed(() =>
		agent.settings.always.map((entry) => {
			const [itemId, fieldId, ...rest] = entry.split('/');
			const key = keys.value.find(
				(k) => k.itemId === itemId && k.fieldId === fieldId
			);
			return {
				entry,
				key: key?.title ?? t('agent.unknown'),
				host: hostLabel(rest.join('/')),
			};
		})
	);

	const fingerprint = ref('');
	const name = ref('');
	function map() {
		if (!fingerprint.value.trim() || !name.value.trim()) return;
		nameHost(fingerprint.value.trim(), name.value);
		fingerprint.value = '';
		name.value = '';
	}
</script>

<template>
	<section class="flex flex-col gap-3">
		<h2 class="text-lg font-semibold">
			{{ t('desktopSettings.agent.title') }}
		</h2>
		<p>{{ t('desktopSettings.agent.text') }}</p>
		<!-- On while running and after a failed start (with the error), like
			the socket's switch: a switch that stayed off after the failed click
			would ignore the next one (its input stays checked). -->
		<Switch
			:checked="!!(agent.status?.running || agent.status?.error)"
			data-testid="agent-enabled"
			@update:checked="setAgentEnabled"
			>{{ t('desktopSettings.agent.enable') }}</Switch
		>
		<Alert
			v-if="agent.status?.error"
			status="warn"
			data-testid="agent-error"
			>{{
				t(`desktopSettings.agent.errors.${agent.status.error}`, {
					address: agent.status.address ?? '',
				})
			}}</Alert
		>
		<template v-if="lines.length">
			<p>{{ t('desktopSettings.agent.use') }}</p>
			<Code v-for="line in lines" :key="line" :code="line" />
		</template>

		<h3 class="font-semibold">{{ t('desktopSettings.agent.keys') }}</h3>
		<p v-if="!keys.length">{{ t('desktopSettings.agent.noKeys') }}</p>
		<ul v-else class="flex flex-col gap-2">
			<li
				v-for="key in keys"
				:key="`${key.itemId}/${key.fieldId}`"
				class="flex flex-col"
			>
				<Checkbox
					:checked="offered(key.itemId, key.fieldId)"
					:data-testid="`agent-offer-${key.itemId}`"
					@update:checked="
						setOffered(key.itemId, key.fieldId, $event === true)
					"
					>{{ t('desktopSettings.agent.offer') }}:
					{{ key.title }}</Checkbox
				>
				<span class="text-sm break-all opacity-75">{{
					key.fingerprint
				}}</span>
				<!-- Why its certificate is not offered, if it is not. -->
				<SshCertificateStatus
					v-if="key.certificate"
					:certificate="key.certificate"
					:public-key="key.publicKey"
				/>
			</li>
		</ul>
		<p class="text-sm">{{ t('desktopSettings.agent.note') }}</p>

		<h3 class="font-semibold">{{ t('desktopSettings.agent.hosts') }}</h3>
		<p>{{ t('desktopSettings.agent.hostsText') }}</p>
		<ul class="flex flex-col gap-2">
			<li
				v-for="(hostName, hostFingerprint) in agent.settings.hosts"
				:key="hostFingerprint"
				class="flex flex-wrap items-center gap-2"
			>
				<span class="break-all"
					>{{ hostName }} ({{ hostFingerprint }})</span
				>
				<Button
					variant="secondary"
					size="sm"
					@click="nameHost(hostFingerprint, '')"
					>{{ t('desktopSettings.agent.remove') }}</Button
				>
			</li>
		</ul>
		<form class="flex flex-wrap items-end gap-2" @submit.prevent="map">
			<Field :label="t('desktopSettings.agent.hostFingerprint')">
				<Input
					v-model="fingerprint"
					placeholder="SHA256:…"
					data-testid="host-fingerprint"
				/>
			</Field>
			<Field :label="t('desktopSettings.agent.hostName')">
				<Input v-model="name" data-testid="host-name" />
			</Field>
			<Button type="submit" variant="secondary">{{
				t('desktopSettings.agent.map')
			}}</Button>
		</form>

		<h3 class="font-semibold">{{ t('desktopSettings.agent.grants') }}</h3>
		<p v-if="!grants.length">{{ t('desktopSettings.agent.noGrants') }}</p>
		<ul v-else class="flex flex-col gap-2">
			<li
				v-for="grant in grants"
				:key="grant.entry"
				class="flex flex-wrap items-center gap-2"
				data-testid="agent-grant"
			>
				<span class="break-all"
					>{{ grant.key }} – {{ grant.host }}</span
				>
				<Button
					variant="secondary"
					size="sm"
					@click="forgetGrant(grant.entry)"
					>{{ t('desktopSettings.agent.delete') }}</Button
				>
			</li>
		</ul>
	</section>
</template>
