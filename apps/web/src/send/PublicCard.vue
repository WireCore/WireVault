<script setup lang="ts">
	// The card of the public Send pages (boards Send-oeffentlich,
	// Send-Passwort, Send-abgelaufen, Anfrage-oeffentlich): heading, a line
	// under it and the content. `wide`: 480 px instead of 420.
	defineProps<{
		title: string;
		subtitle?: string;
		wide?: boolean;
		titleTestid?: string;
		subtitleTestid?: string;
	}>();
</script>

<template>
	<section
		class="mx-auto flex w-full min-w-0 flex-col gap-5 rounded-[20px] border border-line bg-card p-7"
		:class="wide ? 'max-w-[480px]' : 'max-w-[420px]'"
	>
		<header class="flex min-w-0 flex-col gap-0.5">
			<h1
				class="m-0 text-lg font-semibold tracking-tight [overflow-wrap:anywhere]"
				:data-testid="titleTestid"
			>
				{{ title }}
			</h1>
			<p
				v-if="subtitle"
				class="m-0 text-pretty text-sm leading-normal text-muted [overflow-wrap:anywhere]"
				:data-testid="subtitleTestid"
			>
				{{ subtitle }}
			</p>
		</header>
		<slot />
	</section>
</template>
