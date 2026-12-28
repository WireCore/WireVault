<script setup lang="ts">
	import { computed } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { RouterLink } from 'vue-router';
	import { Button } from '@wirecore/wirelayer-vue';
	import { useItemsStore } from '@wirevault/client/stores/items';
	import { itemIcon } from '@wirevault/client/lib/imageData';
	import ItemAvatar from '../vault/ItemAvatar.vue';

	// One finding of the security report (boards Sicherheit): tile, title and
	// vault, the detail, and the link to the item that opens it for the change.
	const props = defineProps<{ itemId: string; detail?: string }>();
	const { t } = useI18n();
	const items = useItemsStore();
	const entry = computed(() => items.items.get(props.itemId));
	const title = computed(
		() => entry.value?.item.title || t('health.untitled')
	);
	const vault = computed(
		() => items.vaults.find((v) => v.id === entry.value?.vaultId)?.name
	);
</script>

<template>
	<li
		class="flex flex-wrap items-center gap-3 border-b border-line py-2.5 last:border-b-0"
	>
		<ItemAvatar
			:type="entry?.item.type ?? 'login'"
			:title="title"
			:icon="entry && itemIcon(entry.item)"
		/>
		<div class="flex min-w-0 flex-1 flex-col">
			<span class="truncate font-semibold" :title="title">{{
				title
			}}</span>
			<span
				v-if="vault"
				class="truncate text-[13px] text-muted"
				:title="vault"
				>{{ vault }}</span
			>
		</div>
		<span
			v-if="detail"
			class="text-[13px] text-muted max-sm:order-last max-sm:basis-full max-sm:ps-[3.25rem]"
			>{{ detail }}</span
		>
		<Button as-child variant="secondary" size="sm"
			><RouterLink
				:to="{ name: 'item', params: { id: itemId } }"
				:aria-label="t('health.changeNamed', { title })"
				>{{ t('health.change') }}</RouterLink
			></Button
		>
	</li>
</template>
