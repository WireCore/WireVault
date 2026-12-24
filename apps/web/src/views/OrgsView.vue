<script setup lang="ts">
	import { onMounted, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { RouterLink, useRouter } from 'vue-router';
	import { Building2, Plus } from '@lucide/vue';
	import {
		Alert,
		Badge,
		Button,
		Dialog,
		DialogContent,
		Input,
	} from '@wirecore/wirelayer-vue';
	import { useErrorText } from '@wirevault/ui/errorText';
	import ListRow from '../components/ListRow.vue';
	import OpenInWebApp from '../components/OpenInWebApp.vue';
	import AppFrame from '../components/layout/AppFrame.vue';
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
	// A failed create shows inside the dialog, not behind its overlay.
	const createError = ref('');
	const busy = ref(false);
	// The board's dialog "Organisation anlegen".
	const creating = ref(false);

	// The sync fills the list; a view opened right after unlock may be first.
	onMounted(() => items.load().catch((e) => (error.value = errorText(e))));

	async function create() {
		createError.value = '';
		busy.value = true;
		try {
			const id = await orgs.createOrg(name.value.trim());
			creating.value = false;
			await router.push({ name: 'org', params: { orgId: id } });
		} catch (e) {
			createError.value = errorText(e);
		} finally {
			busy.value = false;
		}
	}
</script>

<template>
	<AppFrame>
		<div class="mx-auto flex w-full max-w-4xl flex-col gap-6">
			<header class="flex flex-wrap items-start gap-3">
				<div class="flex min-w-0 flex-1 basis-64 flex-col gap-1">
					<h1 class="m-0 text-2xl font-semibold tracking-tight">
						{{ t('orgs.title') }}
					</h1>
					<p class="m-0 text-muted">{{ t('orgs.listSubtitle') }}</p>
				</div>
				<Button
					v-if="!session.wirecloud && !desktop"
					:leading-icon="Plus"
					data-testid="org-new"
					@click="creating = true"
					>{{ t('orgs.create') }}</Button
				>
			</header>
			<Alert v-if="error" status="danger">{{ error }}</Alert>

			<p v-if="!orgs.orgs.length" class="m-0 text-muted">
				{{ t('orgs.empty') }}
			</p>
			<ul class="m-0 flex list-none flex-col gap-2 p-0">
				<ListRow
					v-for="o in orgs.orgs"
					:key="o.id"
					:data-testid="`org-${o.id}`"
					:icon="Building2"
					:title="o.name"
					:subtitle="t(`orgs.roles.${o.role}`)"
				>
					<Badge
						:variant="o.status === 'ready' ? 'success' : 'warn'"
						>{{ t(`orgs.status.${o.status}`) }}</Badge
					>
					<RouterLink
						:to="{ name: 'org', params: { orgId: o.id } }"
						class="font-medium text-primary underline"
						:aria-label="`${t('orgs.open')}: ${o.name}`"
						>{{ t('orgs.open') }}</RouterLink
					>
				</ListRow>
			</ul>

			<!-- `wirecloud` mode: organisations come from WireCloud. -->
			<Alert
				v-if="session.wirecloud"
				status="info"
				data-testid="orgs-managed"
				>{{ t('wirecloud.managedNote') }}
				<a
					:href="session.instance?.wirecloudAppUrl"
					class="text-primary underline"
					>{{ t('wirecloud.open') }}</a
				></Alert
			>
			<div v-else-if="desktop" class="flex flex-col items-start gap-2">
				<p class="m-0">{{ t('host.orgCreate') }}</p>
				<OpenInWebApp path="/orgs" />
			</div>
		</div>

		<Dialog v-model:open="creating">
			<DialogContent :title="t('orgs.create')">
				<form
					id="org-create-form"
					class="flex flex-col gap-3"
					@submit.prevent="create"
				>
					<label class="flex flex-col gap-1">
						<span class="text-sm font-medium">{{
							t('orgs.name')
						}}</span>
						<Input v-model="name" data-testid="org-name" required />
					</label>
					<p class="m-0 text-muted">{{ t('orgs.nameNote') }}</p>
					<Alert v-if="createError" status="danger">{{
						createError
					}}</Alert>
				</form>
				<template #footer>
					<Button variant="outline" @click="creating = false">{{
						t('orgs.cancel')
					}}</Button>
					<Button
						type="submit"
						form="org-create-form"
						:loading="busy"
						:disabled="!name.trim()"
						data-testid="org-create"
						>{{ t('orgs.createSubmit') }}</Button
					>
				</template>
			</DialogContent>
		</Dialog>
	</AppFrame>
</template>
