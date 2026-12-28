<script setup lang="ts">
	import { computed, onMounted, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { useRoute } from 'vue-router';
	import { Alert, Button } from '@wirecore/wirelayer-vue';
	import AppFrame from '../components/layout/AppFrame.vue';
	import { itemIcon } from '@wirevault/client/lib/imageData';
	import ItemAvatar from '../components/vault/ItemAvatar.vue';
	import { subtitle } from '../components/vault/model';
	import AttachmentList from '../components/vault/AttachmentList.vue';
	import FieldView from '../components/vault/FieldView.vue';
	import ItemFields from '@wirevault/ui/ItemFields.vue';
	import { useErrorText } from '@wirevault/ui/errorText';
	import { useEmergencyStore } from '@wirevault/client/stores/emergency';
	import { useItemsStore } from '@wirevault/client/stores/items';

	// Another account's private vaults through granted `view` emergency
	// access: read only, apart from the own vaults (no edit, upload, share,
	// rotation, folders or tags).
	const { t } = useI18n();
	const route = useRoute();
	const errorText = useErrorText();
	const emergency = useEmergencyStore();
	const items = useItemsStore();
	const error = ref('');
	const loaded = ref(false);
	const vaultId = ref(
		typeof route.query.vault === 'string' ? route.query.vault : ''
	);
	const itemId = ref('');

	const contactId = computed(() => String(route.params.contactId));
	const vaults = computed(() =>
		emergency.vaults.filter((v) => v.contactId === contactId.value)
	);
	const contact = computed(() =>
		emergency.trusted.find((c) => c.id === contactId.value)
	);
	const ownerName = computed(
		() =>
			vaults.value[0]?.ownerName ??
			(contact.value?.owner.name || contact.value?.owner.email || '')
	);
	const entries = computed(() =>
		[...emergency.items.values()]
			.filter((e) =>
				vaultId.value
					? e.vaultId === vaultId.value
					: vaults.value.some((v) => v.id === e.vaultId)
			)
			.sort((a, b) => a.item.title.localeCompare(b.item.title))
	);
	const selected = computed(() =>
		entries.value.find((e) => e.id === itemId.value)
	);

	onMounted(async () => {
		try {
			// The own vault is loaded first, as on the vault page.
			if (!items.vaults.length) await items.load().catch(() => {});
			await emergency.refresh();
		} catch (e) {
			error.value = errorText(e);
		} finally {
			loaded.value = true;
		}
	});
</script>

<template>
	<AppFrame>
		<div
			class="mx-auto flex w-full max-w-5xl flex-col gap-4"
			:data-loaded="loaded"
		>
			<Alert status="info" data-testid="emergency-read-only">
				{{ t('emergency.viewHint', { name: ownerName }) }}
				<template #actions>
					<Button
						size="sm"
						variant="outline"
						as-child
						data-testid="emergency-leave"
					>
						<RouterLink :to="{ name: 'emergency' }">{{
							t('emergency.leaveView')
						}}</RouterLink>
					</Button>
				</template>
			</Alert>
			<header class="flex flex-wrap items-baseline gap-2">
				<h1 class="m-0 text-2xl font-semibold tracking-tight">
					{{ t('emergency.viewTitle', { name: ownerName }) }}
				</h1>
				<span class="text-sm text-muted">{{ entries.length }}</span>
			</header>
			<Alert v-if="error" status="danger">{{ error }}</Alert>
			<Alert
				v-if="emergency.outdated.has(contactId)"
				status="warn"
				data-testid="emergency-outdated"
				>{{ t('emergency.keysOutdated', { name: ownerName }) }}</Alert
			>
			<p v-if="loaded && !vaults.length" class="m-0 text-muted">
				{{ t('emergency.viewEmpty') }}
			</p>
			<div
				v-else
				class="grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]"
			>
				<section class="flex min-w-0 flex-col gap-3">
					<div class="flex flex-wrap gap-1">
						<Button
							v-for="v in vaults"
							:key="v.id"
							size="sm"
							variant="outline"
							:data-testid="`emergency-vault-${v.id}`"
							:aria-pressed="vaultId === v.id"
							@click="vaultId = vaultId === v.id ? '' : v.id"
							>{{ v.name }}</Button
						>
					</div>
					<ul
						:aria-label="t('vault.listLabel')"
						class="m-0 flex list-none flex-col gap-0.5 p-0"
					>
						<li v-for="entry in entries" :key="entry.id">
							<button
								type="button"
								class="flex w-full min-w-0 items-center gap-3 rounded-md p-2 text-left hover:bg-bg-2 aria-[current=true]:bg-line"
								:aria-current="
									entry.id === itemId ? 'true' : undefined
								"
								data-testid="emergency-item"
								@click="itemId = entry.id"
							>
								<ItemAvatar
									:type="entry.item.type"
									:title="entry.item.title"
									:icon="itemIcon(entry.item)"
								/>
								<span class="flex min-w-0 flex-col">
									<span
										class="truncate font-medium"
										:title="entry.item.title"
										>{{
											entry.item.title ||
											t('vault.untitled')
										}}</span
									>
									<span
										class="truncate text-sm text-muted"
										:title="subtitle(entry.item)"
										>{{ subtitle(entry.item) }}</span
									>
								</span>
							</button>
						</li>
					</ul>
				</section>
				<article
					v-if="selected"
					data-testid="item-detail"
					class="flex min-w-0 flex-col gap-4 p-2"
				>
					<header class="flex items-center gap-3">
						<ItemAvatar
							:type="selected.item.type"
							:title="selected.item.title"
							:icon="itemIcon(selected.item)"
							size="lg"
						/>
						<h2
							class="m-0 min-w-0 truncate text-xl font-semibold tracking-tight"
							:title="selected.item.title"
						>
							{{ selected.item.title || t('vault.untitled') }}
						</h2>
					</header>
					<ItemFields :entry="selected">
						<template #field="{ field, label }">
							<FieldView
								:field="field"
								:label="label"
								:title="selected.item.title"
							/>
						</template>
					</ItemFields>
					<!-- Download only: no upload or delete. -->
					<AttachmentList
						:key="selected.id"
						:entry="selected"
						:writable="false"
						:source="{
							list: emergency.attachments.get(selected.id) ?? [],
							download: (id, progress) =>
								emergency.downloadAttachment(
									selected!.id,
									id,
									progress
								),
						}"
					/>
				</article>
				<p v-else class="m-0 text-muted">
					{{ t('emergency.pickItem') }}
				</p>
			</div>
		</div>
	</AppFrame>
</template>
