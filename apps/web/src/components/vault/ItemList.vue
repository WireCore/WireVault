<script setup lang="ts">
	import { useI18n } from 'vue-i18n';
	import { Badge, Button } from '@wirecore/wirelayer-vue';
	import {
		useItemsStore,
		type DecryptedItem,
	} from '@wirevault/client/stores/items';
	import { subtitle } from './model';
	import SharedOrigin from './SharedOrigin.vue';

	defineProps<{
		entries: DecryptedItem[];
		unreadable: string[];
		// The unreadable items are in the trash: they can only be deleted.
		trashed?: boolean;
		selected?: string;
		// "Shared with me": each shared item says where it comes from.
		origin?: boolean;
	}>();
	defineEmits<{ trash: [id: string]; purge: [id: string] }>();
	const { t } = useI18n();
	const store = useItemsStore();
	// With only one vault the name would say nothing.
	const vaultName = (id: string) =>
		store.vaults.length > 1
			? store.vaults.find((v) => v.id === id)?.name
			: undefined;
</script>

<template>
	<ul :aria-label="t('vault.listLabel')" class="flex flex-col gap-1">
		<li v-for="entry in entries" :key="entry.id">
			<RouterLink
				:to="{ name: 'item', params: { id: entry.id } }"
				:aria-current="entry.id === selected ? 'true' : undefined"
				class="flex flex-col rounded p-2"
			>
				<span class="flex items-center gap-2"
					><span data-testid="item-title" class="font-medium">{{
						entry.item.title || t('vault.untitled')
					}}</span
					><Badge
						v-if="store.shared.has(entry.id)"
						variant="info"
						data-testid="item-shared"
						>{{ t('itemShare.badge') }}</Badge
					></span
				>
				<span class="text-sm">{{ subtitle(entry.item) }}</span>
				<span
					v-if="vaultName(entry.vaultId)"
					data-testid="item-vault"
					class="text-sm"
					>{{ vaultName(entry.vaultId) }}</span
				>
				<SharedOrigin v-if="origin" :id="entry.id" />
			</RouterLink>
		</li>
		<li
			v-for="id in unreadable"
			:key="id"
			data-testid="unreadable-row"
			class="flex items-center justify-between gap-2 rounded p-2 text-sm"
		>
			{{ t('vault.unreadable') }}
			<Button
				v-if="trashed"
				variant="secondary"
				size="sm"
				data-testid="unreadable-purge"
				@click="$emit('purge', id)"
				>{{ t('organize.purge') }}</Button
			>
			<Button
				v-else
				variant="secondary"
				size="sm"
				data-testid="unreadable-trash"
				@click="$emit('trash', id)"
				>{{ t('organize.moveToTrash') }}</Button
			>
		</li>
	</ul>
</template>
