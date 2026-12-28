<script setup lang="ts">
	import { computed } from 'vue';
	import { Avatar } from '@wirecore/wirelayer-vue';
	import { useSessionStore } from '@wirevault/client/stores/session';

	// The signed-in account (avatar, name, address): the unlock and connect
	// screens show whom they act for. Accounts are created with the address as
	// the name, so the second line shows the address only when it differs.
	// A host that knows where the account lives (`user.host`, the desktop
	// app) puts that there instead.
	// `card`: with a border, on the connect pages.
	defineProps<{ card?: boolean }>();
	const session = useSessionStore();
	const email = computed(() => session.user?.email ?? '');
	const name = computed(() => session.user?.name || email.value);
	const second = computed(
		() =>
			session.user?.host ||
			(name.value !== email.value ? email.value : '')
	);
</script>

<template>
	<div
		v-if="session.user"
		:class="card && 'rounded-xl border border-line px-3.5 py-3'"
		class="flex min-w-0 items-center gap-3"
		data-testid="account-row"
	>
		<Avatar :name="name" :src="session.user.image ?? undefined" />
		<div class="flex min-w-0 flex-1 flex-col">
			<span class="truncate font-semibold" :title="name">{{ name }}</span>
			<span
				v-if="second"
				class="truncate text-[13px] text-muted"
				:title="second"
				>{{ second }}</span
			>
		</div>
		<slot />
	</div>
</template>
