<script setup lang="ts">
	import { useI18n } from 'vue-i18n';
	import { Banner, Button } from '@wirecore/wirelayer-vue';
	import { useItemsStore } from '@wirevault/client/stores/items';

	/// Offline edits that wait for the server, and edits that were merged with
	/// a change made elsewhere. Decrypted titles live in the store's memory
	/// only.
	const i18n = useI18n();
	const { t } = i18n;
	const items = useItemsStore();

	const title = (id: string) =>
		items.items.get(id)?.item.title || t('pending.untitled');

	// A conflict entry: a field id, a section id or `title`; a built-in
	// field has no label of its own.
	function nameOf(itemId: string, id: string) {
		if (id === 'title') return t('editor.title');
		const item = items.items.get(itemId)?.item;
		const builtin = `templates.${item?.type}.fields.${id}`;
		for (const s of item?.sections ?? []) {
			if (s.id === id) return s.label || id;
			const f = s.fields.find((x) => x.id === id);
			if (f) return f.label || (i18n.te(builtin) ? t(builtin) : id);
		}
		return id;
	}
</script>

<template>
	<div
		v-if="items.pending.length || items.conflicts.size"
		class="flex flex-col gap-2"
		data-pending-stack
	>
		<section
			v-if="items.pending.length"
			class="flex flex-col gap-3 rounded-xl border border-line bg-card p-4"
			data-testid="pending"
		>
			<header class="flex flex-wrap items-start gap-x-3 gap-y-2">
				<div class="flex min-w-0 flex-1 basis-60 flex-col gap-0.5">
					<h2 class="m-0 text-base font-semibold">
						{{
							t('pending.title', { count: items.pending.length })
						}}
					</h2>
					<p class="m-0 text-[13px] text-muted">
						{{ t('pending.hint', items.pending.length) }}
					</p>
				</div>
				<Button
					variant="secondary"
					size="sm"
					data-testid="pending-send"
					@click="items.flushPending()"
					>{{ t('pending.send') }}</Button
				>
			</header>
			<ul
				class="m-0 flex max-h-40 list-none flex-col gap-1.5 overflow-y-auto p-0"
			>
				<li
					v-for="entry in items.pending"
					:key="entry.id"
					class="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-bg-2 px-3 py-2"
					data-testid="pending-entry"
				>
					<span class="min-w-0 [overflow-wrap:anywhere]"
						><strong class="font-semibold">{{
							title(entry.itemId)
						}}</strong>
						{{ t(`pending.kinds.${entry.kind}`) }}</span
					>
					<!-- An error that may pass on its own: trying again first; one that
						keeps coming back can still be dropped. -->
					<template v-if="entry.error && entry.retryable">
						<span class="text-[13px] text-muted">{{
							t('pending.retryable')
						}}</span>
						<Button
							variant="secondary"
							size="sm"
							data-testid="pending-retry"
							@click="items.flushPending()"
							>{{ t('pending.retry') }}</Button
						>
						<Button
							variant="text"
							size="sm"
							data-testid="pending-drop"
							@click="items.discardPending(entry.id)"
							>{{ t('pending.drop') }}</Button
						>
					</template>
					<template v-else-if="entry.error">
						<span class="text-[13px] text-muted">{{
							t(
								entry.error === 'KEY_ROTATED'
									? 'pending.keyRotated'
									: 'pending.failed'
							)
						}}</span>
						<Button
							variant="secondary"
							size="sm"
							data-testid="pending-drop"
							@click="items.discardPending(entry.id)"
							>{{ t('pending.drop') }}</Button
						>
					</template>
				</li>
			</ul>
		</section>
		<Banner
			v-for="[id, fields] in items.conflicts"
			:key="id"
			variant="warn"
			:title="t('pending.conflictTitle', { title: title(id) })"
			data-testid="pending-conflict"
		>
			{{
				t('pending.conflictBody', {
					fields: fields.map((f) => nameOf(id, f)).join(', '),
				})
			}}
			<template #actions>
				<Button
					variant="secondary"
					size="sm"
					@click="items.dismissConflict(id)"
					>{{ t('pending.ok') }}</Button
				>
			</template>
		</Banner>
	</div>
</template>
