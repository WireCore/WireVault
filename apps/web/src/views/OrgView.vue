<script setup lang="ts">
	import { computed, onMounted, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { useRoute, useRouter } from 'vue-router';
	import { UserPlus } from '@lucide/vue';
	import {
		Alert,
		Button,
		Tabs,
		TabsContent,
		TabsList,
		TabsTrigger,
	} from '@wirecore/wirelayer-vue';
	import AppFrame from '../components/layout/AppFrame.vue';
	import AuditList from '../components/org/AuditList.vue';
	import InvitationList from '../components/org/InvitationList.vue';
	import InviteDialog from '../components/org/InviteDialog.vue';
	import MemberList from '../components/org/MemberList.vue';
	import SettingsCard from '../components/settings/SettingsCard.vue';
	import TemplateList from '../components/types/TemplateList.vue';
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
	// The tab is part of the address (`?tab=`), like the settings; the members
	// tab without it. A tab the user may not see falls back to it.
	const tabs = computed(() => [
		'members',
		'teams',
		'types',
		'settings',
		...(manager.value ? ['audit'] : []),
	]);
	const tab = computed({
		get: () => {
			const value = String(route.query.tab ?? '');
			return tabs.value.includes(value) ? value : 'members';
		},
		set: (value: string) =>
			void router.replace({
				query: value === 'members' ? {} : { tab: value },
			}),
	});
	const inviteOpen = ref(false);
	const invitationList = ref<InstanceType<typeof InvitationList>>();
	// A new invitation shows in the members tab.
	function invited() {
		tab.value = 'members';
		void invitationList.value?.reload();
	}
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
	<AppFrame>
		<div class="mx-auto flex w-full max-w-[1040px] flex-col gap-5">
			<header class="flex flex-wrap items-start gap-3">
				<div class="flex min-w-0 flex-1 basis-64 flex-col gap-1">
					<h1
						class="m-0 text-[26px] font-semibold tracking-tight [overflow-wrap:anywhere]"
					>
						{{ org?.name ?? t('orgs.title') }}
					</h1>
					<p v-if="org" class="m-0 max-w-2xl text-muted">
						{{
							t('orgs.subtitle', {
								role: t(`orgs.roles.${org.role}`),
							})
						}}
					</p>
				</div>
				<Button
					v-if="invites"
					:leading-icon="UserPlus"
					data-testid="invite-open"
					@click="inviteOpen = true"
					>{{ t('orgs.inviteTitle') }}</Button
				>
			</header>
			<Alert v-if="error" status="danger">{{ error }}</Alert>
			<Alert
				v-if="loaded && !org"
				status="warn"
				data-testid="org-missing"
				>{{ t('orgs.notFound') }}</Alert
			>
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
						<TabsTrigger value="types">{{
							t('types.orgTitle')
						}}</TabsTrigger>
						<TabsTrigger value="settings">{{
							t('orgs.tabSettings')
						}}</TabsTrigger>
						<TabsTrigger v-if="manager" value="audit">{{
							t('orgs.tabAudit')
						}}</TabsTrigger>
					</TabsList>
					<TabsContent
						value="members"
						class="flex flex-col gap-4 pt-4"
					>
						<!-- Only with the org key this client opened. -->
						<RecoveryRequests
							v-if="
								manager &&
								orgs.orgKeyHandle(org.id) !== undefined
							"
							:org-id="org.id"
							:members="members"
							:user-id="session.user!.id"
						/>
						<MemberList
							:org-id="org.id"
							:role="org.role"
							:members="members"
							:user-id="session.user!.id"
							:managed="session.wirecloud || desktop"
							@changed="refresh"
						/>
						<InvitationList
							v-if="invites"
							ref="invitationList"
							:org-id="org.id"
							:mail="!!session.instance?.mail"
						/>
						<div
							v-if="desktop && manager && !session.wirecloud"
							class="flex flex-col items-start gap-2"
						>
							<p class="m-0">{{ t('host.orgManage') }}</p>
							<OpenInWebApp :path="`/orgs/${org.id}`" />
						</div>
					</TabsContent>
					<TabsContent value="teams" class="pt-4">
						<TeamList
							:org-id="org.id"
							:role="org.role"
							:members="members"
							:user-id="session.user!.id"
							:managed="!!org.wirecloud?.managed"
						/>
					</TabsContent>
					<TabsContent value="types" class="pt-4">
						<SettingsCard
							:title="t('types.orgTitle')"
							:hint="t('types.orgHint')"
						>
							<TemplateList
								:scope="{ kind: 'org', orgId: org.id }"
								:create="route.query.new === '1'"
								:edit="String(route.query.edit ?? '')"
								:from="String(route.query.from ?? '')"
								@closed="router.replace({ query: { tab } })"
							/>
						</SettingsCard>
					</TabsContent>
					<TabsContent value="settings" class="pt-4">
						<OrgSettings :org="org" @changed="refresh" />
					</TabsContent>
					<TabsContent v-if="manager" value="audit" class="pt-4">
						<AuditList :org-id="org.id" :members="members" />
					</TabsContent>
				</Tabs>
				<InviteDialog
					v-if="invites"
					v-model:open="inviteOpen"
					:org-id="org.id"
					:mail="!!session.instance?.mail"
					@invited="invited"
				/>
			</template>
		</div>
	</AppFrame>
</template>
