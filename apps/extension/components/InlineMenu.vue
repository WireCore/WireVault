<script lang="ts" setup>
	import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { Alert, Avatar, Button, Input } from '@wirecore/wirelayer-vue';
	import { fold } from '@wirevault/ui/itemText';
	import type { Candidate } from '@@/utils/candidates';
	import type { View } from '@@/entrypoints/inline-menu.content';
	import { useClickGate } from '@@/utils/clickGate';
	import PasskeyDialog from './PasskeyDialog.vue';
	import SaveDialog from './SaveDialog.vue';

	// The overlay on a page's sign-in form, in the extension's shadow root
	// (entrypoints/inline-menu.content): fixed to the field's place.
	const props = defineProps<{ view: View }>();
	const emit = defineEmits<{
		icon: [];
		pick: [id: string];
		generate: [];
		close: [];
		save: [vault: string];
		never: [];
		dismiss: [];
		passkey: [id: string];
		passkeyOff: [];
		passkeyBrowser: [];
	}>();
	const { t } = useI18n();
	const query = ref('');
	// The https entry picked on an http page, until the user confirms.
	const asking = ref<Candidate | null>(null);
	// A click refused because the page hides or alters the overlay.
	const refused = ref(false);
	const root = ref<HTMLElement | null>(null);
	const field = ref<DOMRect | null>(null);
	const hint = ref<DOMRect | null>(null);
	const media = matchMedia('(prefers-color-scheme: dark)');
	const dark = ref(media.matches);
	const followMode = (e: MediaQueryListEvent) => (dark.value = e.matches);

	const shown = computed(() => {
		const needle = fold(query.value.trim());
		return (props.view.candidates ?? []).filter((c) =>
			fold(`${c.title}\n${c.user}`).includes(needle)
		);
	});

	function measure() {
		const at = props.view.field;
		const below = props.view.hint?.field;
		field.value = at?.isConnected ? at.getBoundingClientRect() : null;
		hint.value = below?.isConnected ? below.getBoundingClientRect() : null;
	}
	watch(() => [props.view.field, props.view.hint], measure, {
		immediate: true,
	});
	watch(
		() => props.view.field,
		() => (refused.value = false)
	);
	watch(
		() => props.view.candidates,
		() => {
			query.value = '';
			asking.value = null;
			refused.value = false;
			measure();
		}
	);
	// From the keyboard (arrow down in the field): into the list, on its
	// first entry, or onto the generator.
	watch(
		() => props.view.enter,
		() => {
			const first = (id: string) =>
				root.value?.querySelector<HTMLElement>(`[data-testid="${id}"]`);
			(
				first('menu-item') ??
				first('menu-generate') ??
				first('menu-search')
			)?.focus();
		},
		{ flush: 'post' }
	);
	// Arrow keys between the entries.
	function step(event: KeyboardEvent, by: number) {
		const entries = [
			...(root.value?.querySelectorAll<HTMLElement>(
				'[data-testid="menu-item"]'
			) ?? []),
		];
		const at = entries.indexOf(event.target as HTMLElement);
		entries[at + by]?.focus();
	}
	// Escape: the list closes, the focus goes back to the field.
	function close() {
		emit('close');
		props.view.field?.focus();
	}
	onMounted(() => {
		addEventListener('scroll', measure, { capture: true, passive: true });
		addEventListener('resize', measure, { passive: true });
		media.addEventListener('change', followMode);
	});
	onBeforeUnmount(() => {
		removeEventListener('scroll', measure, { capture: true });
		removeEventListener('resize', measure);
		media.removeEventListener('change', followMode);
	});

	const trusted = useClickGate(
		root,
		() => props.view.field,
		() => (refused.value = true)
	);
	function icon(event: MouseEvent) {
		if (trusted(event)) emit('icon');
	}
	function choose(entry: Candidate, event: MouseEvent) {
		if (!trusted(event)) return;
		if (entry.downgrade) asking.value = entry;
		else emit('pick', entry.id);
	}
	function confirm(event: MouseEvent) {
		if (trusted(event) && asking.value) emit('pick', asking.value.id);
	}
	function generate(event: MouseEvent) {
		if (trusted(event)) emit('generate');
	}
	const px = (n: number) => `${Math.round(n)}px`;
	// The 360 px cards stay inside the window.
	const clampLeft = (left: number) =>
		Math.max(8, Math.min(left, innerWidth - 368));
</script>

<template>
	<div
		ref="root"
		:data-mode="dark ? 'dark' : 'light'"
		class="font-sans text-sm text-fg"
	>
		<button
			v-if="field"
			type="button"
			class="fixed z-[2147483647] flex size-5 items-center justify-center rounded text-primary"
			:style="{
				left: px(field.right - 26),
				top: px(field.top + (field.height - 20) / 2),
			}"
			:aria-label="t('menu.open')"
			:title="t('menu.open')"
			data-testid="menu-icon"
			@mousedown.prevent
			@click="icon"
		>
			<!-- lucide "key-round" -->
			<svg
				viewBox="0 0 24 24"
				class="size-4"
				fill="none"
				stroke="currentColor"
				stroke-width="2"
				stroke-linecap="round"
				stroke-linejoin="round"
				aria-hidden="true"
			>
				<path
					d="M2.586 17.414A2 2 0 0 0 2 18.828V21a1 1 0 0 0 1 1h3a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h1a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h.172a2 2 0 0 0 1.414-.586l.814-.814a6.5 6.5 0 1 0-4-4z"
				/>
				<circle cx="16.5" cy="7.5" r=".5" fill="currentColor" />
			</svg>
		</button>
		<div
			v-if="field && view.candidates"
			role="dialog"
			:aria-label="t('menu.title')"
			class="fixed z-[2147483647] flex w-[360px] max-w-[calc(100vw-1rem)] flex-col gap-2 rounded-[14px] border border-line-2 bg-card p-2 shadow-lg"
			:style="{
				left: px(clampLeft(field.left)),
				top: px(field.bottom + 4),
			}"
			data-testid="menu-list"
			@keydown.esc="close"
		>
			<Input
				v-model="query"
				type="search"
				:aria-label="t('search')"
				:placeholder="t('search')"
				data-testid="menu-search"
			/>
			<p v-if="refused" role="status" data-testid="menu-refused">
				{{ t('menu.refused') }}
			</p>
			<template v-if="asking">
				<Alert status="warn" data-testid="menu-downgrade">{{
					t(
						asking.downgrade === 'regex'
							? 'menu.downgradeRegex'
							: asking.downgrade === 'http'
								? 'menu.insecure'
								: 'menu.downgrade',
						{ title: asking.title }
					)
				}}</Alert>
				<Button data-testid="menu-confirm" @click="confirm">{{
					t('menu.fillAnyway')
				}}</Button>
			</template>
			<ul
				v-if="shown.length"
				class="flex max-h-64 flex-col gap-0.5 overflow-auto"
			>
				<li v-for="c in shown" :key="c.id">
					<button
						type="button"
						class="flex min-h-[54px] w-full items-center gap-2.5 rounded-[10px] px-2.5 text-left hover:bg-line focus-visible:outline-2 focus-visible:outline-fg"
						data-testid="menu-item"
						@click="choose(c, $event)"
						@keydown.down.prevent="step($event, 1)"
						@keydown.up.prevent="step($event, -1)"
					>
						<Avatar
							aria-hidden="true"
							shape="square"
							:name="c.title || t('vault.untitled')"
							class="shrink-0"
						/>
						<span class="flex min-w-0 flex-1 flex-col">
							<span
								class="truncate text-sm font-semibold"
								:title="c.title"
								>{{ c.title || t('vault.untitled') }}</span
							>
							<span
								class="truncate text-xs text-muted"
								:title="c.user"
								>{{ c.user }}</span
							>
						</span>
					</button>
				</li>
			</ul>
			<p
				v-if="!shown.length"
				class="p-2 text-muted"
				data-testid="menu-empty"
			>
				{{ t('menu.none') }}
			</p>
		</div>
		<div
			v-if="field && view.generate"
			role="dialog"
			:aria-label="t('menu.generator')"
			class="fixed z-[2147483647] flex w-[360px] max-w-[calc(100vw-1rem)] flex-col gap-2 rounded-[14px] border border-line-2 bg-card p-2 shadow-lg"
			:style="{
				left: px(clampLeft(field.left)),
				top: px(field.bottom + 4),
			}"
			@keydown.esc="close"
		>
			<p v-if="refused" role="status" data-testid="menu-refused">
				{{ t('menu.refused') }}
			</p>
			<Button data-testid="menu-generate" @click="generate">{{
				t('menu.generate')
			}}</Button>
		</div>
		<p
			v-if="field && refused && !view.candidates && !view.generate"
			role="status"
			class="fixed z-[2147483647] w-[360px] max-w-[calc(100vw-1rem)] rounded-[14px] border border-line-2 bg-card p-3 shadow-lg"
			:style="{
				left: px(clampLeft(field.left)),
				top: px(field.bottom + 4),
			}"
			data-testid="menu-refused"
		>
			{{ t('menu.refused') }}
		</p>
		<div
			v-if="hint && view.hint"
			role="status"
			class="fixed z-[2147483647] flex w-[360px] max-w-[calc(100vw-1rem)] flex-col gap-1 rounded-[14px] border border-line-2 bg-card p-3 shadow-lg"
			:style="{
				left: px(clampLeft(hint.left)),
				top: px(hint.bottom + 4),
			}"
			data-testid="menu-hint"
		>
			<p v-for="h in view.hint.hints" :key="h">
				{{ t(`menu.${h}`) }}
			</p>
		</div>
		<SaveDialog
			v-if="view.offer"
			:offer="view.offer"
			@save="emit('save', $event)"
			@never="emit('never')"
			@dismiss="emit('dismiss')"
		/>
		<PasskeyDialog
			v-if="view.passkey"
			:ask="view.passkey"
			@pick="emit('passkey', $event)"
			@off="emit('passkeyOff')"
			@browser="emit('passkeyBrowser')"
		/>
	</div>
</template>
