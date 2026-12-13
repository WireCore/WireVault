<script setup lang="ts">
	import { onMounted, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { RouterLink, useRouter } from 'vue-router';
	import { Alert, Button, Input } from '@wirecore/wirelayer-vue';
	import { useErrorText } from '@wirevault/ui/errorText';
	import OpenInWebApp from '../components/OpenInWebApp.vue';
	import { useAppHost } from '../host';
	import { useItemsStore } from '@wirevault/client/stores/items';
	import { useOrgsStore } from '@wirevault/client/stores/orgs';
	import { useSessionStore } from '@wirevault/client/stores/session';

	const { t } = useI18n();
	const router = useRouter();
	const errorText = useErrorText();
	const orgs = useOrgsStore();
	const items = useItemsStore();
	const session = useSessionStore();
	// Creating goes through `/api/auth`.
	const desktop = useAppHost().kind === 'desktop';

	const name = ref('');
	const error = ref('');
	const busy = ref(false);

	// The sync fills the list; a view opened right after unlock may be first.
	onMounted(() => items.load().catch((e) => (error.value = errorText(e))));

	async function create() {
		error.value = '';
		busy.value = true;
		try {
			const id = await orgs.createOrg(name.value.trim());
			await router.push({ name: 'org', params: { orgId: id } });
		} catch (e) {
			error.value = errorText(e);
		} finally {
			busy.value = false;
		}
	}
</script>

<template>
	<main class="mx-auto flex max-w-3xl flex-col gap-8 p-6">
		<header class="flex items-center justify-between">
			<h1 class="text-xl font-semibold">{{ t('orgs.title') }}</h1>
			<Button
				variant="secondary"
				@click="router.push({ name: 'home' })"
				>{{ t('orgs.back') }}</Button
			>
		</header>
		<Alert v-if="error" status="danger">{{ error }}</Alert>

		<p v-if="!orgs.orgs.length">{{ t('orgs.empty') }}</p>
		<ul class="flex flex-col gap-2">
			<li v-for="o in orgs.orgs" :key="o.id" :data-testid="`org-${o.id}`">
				<RouterLink
					:to="{ name: 'org', params: { orgId: o.id } }"
					class="text-primary underline"
					>{{ o.name }}</RouterLink
				>
				({{ t(`orgs.roles.${o.role}`) }},
				{{ t(`orgs.status.${o.status}`) }})
			</li>
		</ul>

		<!-- `wirecloud` mode: organisations come from WireCloud. -->
		<Alert v-if="session.wirecloud" status="info" data-testid="orgs-managed"
			>{{ t('wirecloud.managedNote') }}
			<a
				:href="session.instance?.wirecloudAppUrl"
				class="text-primary underline"
				>{{ t('wirecloud.open') }}</a
			></Alert
		>
		<div v-else-if="desktop" class="flex flex-col items-start gap-2">
			<p>{{ t('host.orgCreate') }}</p>
			<OpenInWebApp path="/orgs" />
		</div>
		<form v-else class="flex flex-col gap-2" @submit.prevent="create">
			<h2 class="text-lg font-semibold">{{ t('orgs.create') }}</h2>
			<Alert status="info">{{ t('orgs.nameNote') }}</Alert>
			<label class="flex flex-col gap-1">
				<span class="text-sm font-medium">{{ t('orgs.name') }}</span>
				<Input v-model="name" data-testid="org-name" required />
			</label>
			<div>
				<Button
					type="submit"
					:loading="busy"
					:disabled="!name.trim()"
					data-testid="org-create"
					>{{ t('orgs.create') }}</Button
				>
			</div>
		</form>
	</main>
</template>
