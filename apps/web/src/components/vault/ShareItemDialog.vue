<script setup lang="ts">
	import { computed, ref, watch } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { Trash2, Users } from '@lucide/vue';
	import {
		Alert,
		Badge,
		Button,
		Dialog,
		DialogContent,
		IconButton,
		NativeSelect,
		confirm,
	} from '@wirecore/wirelayer-vue';
	import { listMembers, type MemberDto } from '@wirevault/client/lib/orgApi';
	import {
		listItemGrants,
		people as listPeople,
		updateItemGrant,
		type ItemGrantDto,
		type PersonDto,
	} from '@wirevault/client/lib/vaultApi';
	import {
		useItemsStore,
		type DecryptedItem,
		type ShareTarget,
	} from '@wirevault/client/stores/items';
	import { useSessionStore } from '@wirevault/client/stores/session';
	import { useTeamsStore } from '@wirevault/client/stores/teams';
	import { useVaultStore } from '@wirevault/client/stores/vault';
	import ListRow from '../ListRow.vue';
	import { useOrgErrorText } from '../org/errorText';
	import Fingerprint from '../org/Fingerprint.vue';

	// The item grants of one item; only for `manage` on its vault, the server
	// checks it again. Recipients as the key routes list them: members and
	// teams of the vault's org, or (a private vault) the people of the own orgs.
	const props = defineProps<{ entry: DecryptedItem }>();
	const open = defineModel<boolean>('open', { required: true });
	const { t, locale } = useI18n();
	const errorText = useOrgErrorText();
	const items = useItemsStore();
	const proven = <T,>(action: () => Promise<T>) =>
		useVaultStore().withProof(action);

	type Role = 'read' | 'write';
	const grants = ref<ItemGrantDto[]>([]);
	const members = ref<MemberDto[]>([]);
	const people = ref<PersonDto[]>([]);
	const role = ref<Role>('read');
	const error = ref('');
	const busy = ref(false);
	const orgId = computed(
		() => items.vaults.find((v) => v.id === props.entry.vaultId)?.orgId
	);
	const vaultName = computed(
		() => items.vaults.find((v) => v.id === props.entry.vaultId)?.name ?? ''
	);
	const teams = computed(() =>
		orgId.value ? useTeamsStore().teams(orgId.value) : []
	);
	const roles = (['read', 'write'] as const).map((value) => ({
		value,
		label: t(`vault.roles.${value}`),
	}));

	type Key = { keyId: number; publicKey: string } | null | undefined;
	const keyOf = (type: ShareTarget['granteeType'], id: string): Key =>
		type === 'member'
			? members.value.find((m) => m.memberId === id)?.key
			: type === 'user'
				? people.value.find((p) => p.userId === id)?.key
				: teams.value.find((x) => x.id === id)?.key;
	// The key the grant's item key is wrapped to, while the key routes still
	// list it. `changed`: they list another key now, so the item gets a new
	// key; never a fingerprint that could be taken for the grant's.
	const grantKey = (g: ItemGrantDto) => {
		const key = keyOf(g.granteeType, g.granteeId);
		return {
			publicKey: key?.keyId === g.granteeKeyId ? key.publicKey : null,
			changed: !!key && key.keyId !== g.granteeKeyId,
		};
	};
	const teamName = (id: string, name: string | null) =>
		teams.value.find((x) => x.id === id)?.kind === 'all'
			? t('teams.allMembers')
			: (name ?? id);
	const grantName = (g: ItemGrantDto) =>
		g.granteeType === 'team'
			? `${teamName(g.granteeId, g.name)} (${t('vault.share.team')})`
			: `${g.name || g.email} (${g.email})`;
	// The row's own title and line: a person's name over the address.
	const grantTitle = (g: ItemGrantDto) =>
		g.granteeType === 'team'
			? teamName(g.granteeId, g.name)
			: g.name || g.email || '';
	const since = (g: ItemGrantDto) =>
		t('itemShare.since', {
			date: new Date(g.createdAt).toLocaleDateString(locale.value),
		});

	// Everyone who can get it and has no grant yet, except yourself.
	const candidates = computed(() => {
		const have = new Set(grants.value.map((g) => g.granteeId));
		const me = useSessionStore().user?.id;
		const list: {
			type: ShareTarget['granteeType'];
			id: string;
			name: string;
			key: string | null;
		}[] = orgId.value
			? [
					...members.value
						.filter(
							(m) =>
								!m.service &&
								m.userId !== me &&
								!have.has(m.memberId)
						)
						.map((m) => ({
							type: 'member' as const,
							id: m.memberId,
							name: `${m.name || m.email} (${m.email})`,
							key: m.key?.publicKey ?? null,
						})),
					// A stale team key would be refused (RO-ORD).
					...teams.value
						.filter((x) => x.key && !x.key.stale && !have.has(x.id))
						.map((x) => ({
							type: 'team' as const,
							id: x.id,
							name: `${teamName(x.id, x.name)} (${t('vault.share.team')})`,
							key: x.key!.publicKey,
						})),
				]
			: people.value
					.filter((p) => p.userId !== me && !have.has(p.userId))
					.map((p) => ({
						type: 'user' as const,
						id: p.userId,
						name: `${p.name || p.email} (${p.email})`,
						key: p.key?.publicKey ?? null,
					}));
		return list;
	});

	// Runs a change and reads the lists again, also after a failure: the
	// answers of the grant routes carry no list.
	async function run(action: () => Promise<unknown>) {
		busy.value = true;
		error.value = '';
		try {
			await action();
		} catch (e) {
			error.value = errorText(e);
		}
		try {
			const id = props.entry.id;
			const org = orgId.value;
			[grants.value, members.value, people.value] = await Promise.all([
				proven(() => listItemGrants(id)),
				org ? proven(() => listMembers(org)) : [],
				org ? [] : proven(() => listPeople()),
			]);
		} catch (e) {
			error.value ||= errorText(e);
		} finally {
			busy.value = false;
		}
	}

	watch(
		open,
		(now) => {
			if (!now) return;
			role.value = 'read';
			void run(async () => {});
		},
		{ immediate: true }
	);

	const add = (type: ShareTarget['granteeType'], id: string) =>
		run(() =>
			items.shareItem(
				props.entry.id,
				{ granteeType: type, granteeId: id },
				role.value
			)
		);
	const change = (g: ItemGrantDto, next: string) =>
		next !== g.role &&
		run(() =>
			proven(() => updateItemGrant(props.entry.id, g.id, next as Role))
		);
	// The store reloads afterwards, which starts the item's new key.
	const remove = async (g: ItemGrantDto) =>
		(await confirm({
			title: t('itemShare.revokeTitle'),
			description: t('itemShare.revokeBody', { name: grantName(g) }),
			confirmLabel: t('itemShare.revoke'),
			cancelLabel: t('organize.cancel'),
			status: 'danger',
		})) && run(() => items.revokeItemGrant(props.entry.id, g.id));
</script>

<template>
	<Dialog v-model:open="open">
		<DialogContent
			:title="t('itemShare.title', { name: entry.item.title })"
			size="lg"
		>
			<div class="flex flex-col gap-5">
				<Alert
					v-if="error"
					status="danger"
					data-testid="item-share-error"
					>{{ error }}</Alert
				>
				<section class="flex flex-col gap-2">
					<div class="flex flex-wrap items-end justify-between gap-2">
						<h3 class="m-0 text-sm font-semibold">
							{{ t('itemShare.shareWith') }}
						</h3>
						<label class="flex items-center gap-2">
							<span class="text-[13px] font-medium">{{
								t('orgs.role')
							}}</span>
							<NativeSelect
								v-model="role"
								:items="roles"
								data-testid="item-share-role"
							/>
						</label>
					</div>
					<p v-if="!candidates.length" class="m-0 text-sm text-muted">
						{{ t('itemShare.nobody') }}
					</p>
					<ul class="m-0 flex list-none flex-col gap-2 p-0">
						<ListRow
							v-for="c in candidates"
							:key="c.id"
							:data-testid="`item-candidate-${c.id}`"
							:class="!c.key && 'opacity-60'"
							:person="c.type === 'team' ? undefined : c.name"
							:icon="Users"
							:title="c.name"
							:subtitle="
								c.key ? undefined : t('vault.share.noKey')
							"
						>
							<template #extra
								><Fingerprint
									class="font-mono text-xs text-muted [overflow-wrap:anywhere]"
									:public-key="c.key"
							/></template>
							<Button
								size="sm"
								:disabled="busy || !c.key"
								:aria-label="
									t('itemShare.addFor', { name: c.name })
								"
								@click="add(c.type, c.id)"
								>{{ t('itemShare.shareButton') }}</Button
							>
						</ListRow>
					</ul>
				</section>
				<section class="flex flex-col gap-2">
					<h3 class="m-0 text-sm font-semibold">
						{{ t('vault.share.access') }}
					</h3>
					<p v-if="!grants.length" class="m-0 text-muted">
						{{ t('itemShare.none') }}
					</p>
					<ul class="m-0 flex list-none flex-col gap-2 p-0">
						<ListRow
							v-for="g in grants"
							:key="g.id"
							:data-testid="`item-grant-${g.granteeId}`"
							:person="
								g.granteeType === 'team'
									? undefined
									: grantTitle(g)
							"
							:icon="Users"
							:title="grantTitle(g)"
							:subtitle="since(g)"
						>
							<template #extra>
								<Badge
									v-if="grantKey(g).changed"
									variant="warn"
									class="self-start"
									data-testid="item-grant-key-changed"
									>{{ t('itemShare.keyChanged') }}</Badge
								>
								<Fingerprint
									v-else
									class="font-mono text-xs text-muted [overflow-wrap:anywhere]"
									:public-key="grantKey(g).publicKey"
								/>
							</template>
							<NativeSelect
								:model-value="g.role"
								:items="roles"
								:disabled="busy"
								:aria-label="
									t('vault.share.roleOf', {
										name: grantTitle(g),
									})
								"
								data-testid="item-grant-role"
								@update:model-value="
									change(g, $event as string)
								"
							/>
							<IconButton
								variant="text"
								:icon="Trash2"
								:disabled="busy"
								data-testid="item-grant-remove"
								:label="
									t('itemShare.revokeFor', {
										name: grantName(g),
									})
								"
								@click="remove(g)"
							/>
						</ListRow>
					</ul>
				</section>
				<Alert status="info" :title="t('itemShare.onlyThis')">{{
					t('itemShare.onlyThisBody', { vault: vaultName })
				}}</Alert>
			</div>
			<template #footer>
				<Button @click="open = false">{{
					t('vault.share.done')
				}}</Button>
			</template>
		</DialogContent>
	</Dialog>
</template>
