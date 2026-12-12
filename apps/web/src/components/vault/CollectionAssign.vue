<script setup lang="ts">
	import { computed, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { Alert, Button } from '@wirecore/wirelayer-vue';
	import { useDataStore } from '@wirevault/client/stores/data';
	import {
		useItemsStore,
		type DecryptedItem,
	} from '@wirevault/client/stores/items';
	import { useOrgsStore } from '@wirevault/client/stores/orgs';
	import { useErrorText } from '@wirevault/ui/errorText';
	import { canWrite } from './model';

	const props = defineProps<{ entry: DecryptedItem }>();
	const { t } = useI18n();
	const items = useItemsStore();
	const data = useDataStore();
	const orgs = useOrgsStore();
	const errorText = useErrorText();
	const error = ref('');

	const orgId = computed(
		() => items.vaults.find((v) => v.id === props.entry.vaultId)?.orgId
	);
	// Own collections for every item; the org's only for its vaults' items,
	// changed only with write right. Unknown ids are not shown.
	const groups = computed(() => {
		const id = props.entry.id;
		const own = items.metas.get(id)?.collections ?? [];
		const list = [
			{
				id: 'user',
				name: t('collections.personal'),
				entries: data.collections({ kind: 'user' }),
				assigned: own,
				writable: true,
			},
		];
		const org = orgId.value;
		if (org)
			list.push({
				id: org,
				name: orgs.orgs.find((o) => o.id === org)?.name ?? '',
				entries: data.collections({ kind: 'org', orgId: org }),
				assigned: items.orgMetas.get(id)?.collections ?? [],
				writable: canWrite(items.vaults, props.entry.vaultId),
			});
		return list.filter((g) =>
			g.entries.some((e) => g.writable || g.assigned.includes(e.id))
		);
	});

	async function toggle(collectionId: string, on: boolean) {
		error.value = '';
		try {
			await items.setCollection(props.entry.id, collectionId, on);
		} catch (e) {
			error.value = errorText(e);
		}
	}
</script>

<template>
	<div
		v-if="groups.length"
		class="flex flex-col gap-1"
		data-testid="item-collections"
	>
		<h3 class="text-sm font-medium">{{ t('collections.title') }}</h3>
		<div
			v-for="group in groups"
			:key="group.id"
			role="group"
			:aria-label="group.name"
			:data-testid="`item-collections-${group.id}`"
			class="flex flex-wrap items-center gap-1"
		>
			<span class="text-sm">{{ group.name }}:</span>
			<template v-if="group.writable">
				<Button
					v-for="c in group.entries"
					:key="c.id"
					size="sm"
					variant="secondary"
					:data-testid="`assign-${c.id}`"
					:aria-pressed="group.assigned.includes(c.id)"
					@click="toggle(c.id, !group.assigned.includes(c.id))"
					>{{ c.def.name }}</Button
				>
			</template>
			<template v-else>
				<span
					v-for="c in group.entries.filter((e) =>
						group.assigned.includes(e.id)
					)"
					:key="c.id"
					class="text-sm"
					:data-testid="`assigned-${c.id}`"
					>{{ c.def.name }}</span
				>
			</template>
		</div>
		<Alert v-if="error" status="danger" data-testid="collection-error">{{
			error
		}}</Alert>
	</div>
</template>
