<script setup lang="ts">
	import { computed, onMounted, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { useRoute, useRouter } from 'vue-router';
	import {
		Alert,
		Button,
		Tabs,
		TabsContent,
		TabsList,
		TabsTrigger,
	} from '@wirecore/wirelayer-vue';
	import AuditList from '../components/org/AuditList.vue';
	import InviteDialog from '../components/org/InviteDialog.vue';
	import MemberList from '../components/org/MemberList.vue';
	import OrgSettings from '../components/org/OrgSettings.vue';
	import MembershipRecovery from '../components/org/MembershipRecovery.vue';
	import RecoveryNotice from '../components/org/RecoveryNotice.vue';
	import RecoveryRequests from '../components/org/RecoveryRequests.vue';
	import SuspendedOrgAlert from '../components/org/SuspendedOrgAlert.vue';
	import TeamList from '../components/org/TeamList.vue';
	import RotationStatus from '../components/vault/RotationStatus.vue';
	import OpenInWebApp from '../components/OpenInWebApp.vue';
	import { useAppHost } from '../host';
	import { useErrorText } from '@wirevault/ui/errorText';
	import { listMembers, type MemberDto } from '@wirevault/client/lib/orgApi';
	import { useItemsStore } from '@wirevault/client/stores/items';
	import { useOrgsStore } from '@wirevault/client/stores/orgs';
	import { useSessionStore } from '@wirevault/client/stores/session';

	const { t } = useI18n();
	const route = useRoute();
	const router = useRouter();
	const errorText = useErrorText();
	const session = useSessionStore();
	const orgs = useOrgsStore();
	const items = useItemsStore();

	const orgId = computed(() => String(route.params.orgId));
	const org = computed(() => orgs.orgs.find((o) => o.id === orgId.value));
	const manager = computed(() => org.value && org.value.role !== 'member');
	// Roles, removing and invitations go through `/api/auth`: the desktop
	// app leaves them to the web app.
	const desktop = useAppHost().kind === 'desktop';
	// `wirecloud` mode: members join through WireCloud, not by invitation.
	const invites = computed(
		() => manager.value && !session.wirecloud && !desktop
	);
	const members = ref<MemberDto[]>([]);
	const tab = ref('members');
	const error = ref('');
	const loaded = ref(false);

	async function loadMembers() {
		try {
			members.value = await listMembers(orgId.value);
		} catch (e) {
			error.value = errorText(e);
		}
	}

	// A role change may have changed this user's own view of the org too.
	async function refresh() {
		await items.load().catch(() => {});
		await loadMembers();
	}

	onMounted(async () => {
		await items.load().catch((e) => (error.value = errorText(e)));
		loaded.value = true;
		if (org.value) await loadMembers();
	});
</script>

<template>
	<main class="mx-auto flex max-w-4xl flex-col gap-6 p-6">
		<header class="flex items-center justify-between">
			<h1 class="text-xl font-semibold">
				{{ org?.name ?? t('orgs.title') }}
			</h1>
			<Button
				variant="secondary"
				@click="router.push({ name: 'orgs' })"
				>{{ t('orgs.back') }}</Button
			>
		</header>
		<Alert v-if="error" status="danger">{{ error }}</Alert>
		<Alert v-if="loaded && !org" status="warn" data-testid="org-missing">{{
			t('orgs.notFound')
		}}</Alert>
		<template v-if="org">
			<Alert
				v-if="org.status !== 'ready'"
				status="info"
				data-testid="org-wait"
				>{{ t(`orgs.wait.${org.status}`) }}</Alert
			>
			<Alert
				v-if="org.wirecloud?.managed"
				status="info"
				data-testid="org-managed"
				>{{ t('wirecloud.managedNote') }}
				<a
					:href="session.instance?.wirecloudAppUrl"
					class="text-primary underline"
					>{{ t('wirecloud.open') }}</a
				></Alert
			>
			<SuspendedOrgAlert v-if="org.wirecloud?.suspended" :org="org" />
			<Alert
				v-if="org.keyHeldByActive === false"
				status="warn"
				data-testid="org-key-unheld"
				>{{ t('wirecloud.orgKeyUnheld') }}</Alert
			>
			<MembershipRecovery :org-id="org.id" />
			<RecoveryNotice :org="org" />
			<RotationStatus
				:id="org.id"
				kind="org"
				:stale="!!org.orgKey?.stale"
				show-error
			/>
			<RotationStatus
				:id="org.id"
				kind="membership"
				:stale="!!org.membership.key?.stale"
				show-error
			/>
			<Tabs v-model="tab" :label="org.name">
				<TabsList>
					<TabsTrigger value="members">{{
						t('orgs.tabMembers')
					}}</TabsTrigger>
					<TabsTrigger value="teams">{{
						t('orgs.tabTeams')
					}}</TabsTrigger>
					<TabsTrigger v-if="invites" value="invitations">{{
						t('orgs.tabInvitations')
					}}</TabsTrigger>
					<TabsTrigger value="settings">{{
						t('orgs.tabSettings')
					}}</TabsTrigger>
					<TabsTrigger v-if="manager" value="audit">{{
						t('orgs.tabAudit')
					}}</TabsTrigger>
				</TabsList>
				<TabsContent value="members">
					<MemberList
						:org-id="org.id"
						:role="org.role"
						:members="members"
						:user-id="session.user!.id"
						:managed="session.wirecloud || desktop"
						@changed="refresh"
					/>
					<div
						v-if="desktop && manager && !session.wirecloud"
						class="flex flex-col items-start gap-2"
					>
						<p>{{ t('host.orgManage') }}</p>
						<OpenInWebApp :path="`/orgs/${org.id}`" />
					</div>
					<!-- Only with the org key this client opened. -->
					<RecoveryRequests
						v-if="
							manager && orgs.orgKeyHandle(org.id) !== undefined
						"
						:org-id="org.id"
						:members="members"
						:user-id="session.user!.id"
					/>
				</TabsContent>
				<TabsContent value="teams">
					<TeamList
						:org-id="org.id"
						:role="org.role"
						:members="members"
						:user-id="session.user!.id"
						:managed="!!org.wirecloud?.managed"
					/>
				</TabsContent>
				<TabsContent v-if="invites" value="invitations">
					<InviteDialog
						:org-id="org.id"
						:mail="!!session.instance?.mail"
					/>
				</TabsContent>
				<TabsContent value="settings">
					<OrgSettings :org="org" @changed="refresh" />
				</TabsContent>
				<TabsContent v-if="manager" value="audit">
					<AuditList :org-id="org.id" :members="members" />
				</TabsContent>
			</Tabs>
		</template>
	</main>
</template>
