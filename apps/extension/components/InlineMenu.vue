<script lang="ts" setup>
	import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { Alert, Button, Input } from '@wirecore/wirelayer-vue';
	import { fold } from '@wirevault/ui/itemText';
	import type { Candidate } from '@@/utils/candidates';
	import type { View } from '@@/entrypoints/inline-menu.content';

	// The overlay on a page's sign-in form, in the extension's shadow root
	// (entrypoints/inline-menu.content): fixed to the field's place.
	const props = defineProps<{ view: View }>();
	const emit = defineEmits<{ icon: []; pick: [id: string]; close: [] }>();
	const { t } = useI18n();
	const query = ref('');
	// The https entry picked on an http page, until the user confirms.
	const asking = ref<Candidate | null>(null);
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
		const { field: at, hint: below } = props.view;
		field.value = at?.isConnected ? at.getBoundingClientRect() : null;
		hint.value = below?.isConnected ? below.getBoundingClientRect() : null;
	}
	watch(() => [props.view.field, props.view.hint], measure, {
		immediate: true,
	});
	watch(
		() => props.view.candidates,
		() => {
			query.value = '';
			asking.value = null;
			measure();
		}
	);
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

	// Hides nothing of the overlay: the page can style the host element and
	// its ancestors (or move it) to lure clicks onto an invisible overlay.
	function plain(el: Element) {
		const s = getComputedStyle(el);
		return (
			s.opacity === '1' &&
			s.visibility === 'visible' &&
			s.filter === 'none' &&
			s.clipPath === 'none' &&
			s.maskImage === 'none' &&
			s.mixBlendMode === 'normal'
		);
	}
	// A page element's shadow root, a closed one too (content scripts may
	// see it: Chrome's `dom` API, Firefox's property).
	function shadowOf(el: Element): ShadowRoot | null {
		try {
			return (
				el.shadowRoot ??
				browser.dom?.openOrClosedShadowRoot?.(el as HTMLElement) ??
				(el as { openOrClosedShadowRoot?: ShadowRoot | null })
					.openOrClosedShadowRoot ??
				null
			);
		} catch {
			return null;
		}
	}
	// One step up the flat tree, as the overlay is drawn: into the slot of
	// a page's shadow host, out of a shadow root to its host. Not slotted
	// anywhere: not drawn (checkVisibility says so).
	function up(el: Element): Element | null {
		const parent = el.parentElement;
		const shadow = parent && shadowOf(parent);
		if (shadow)
			return (
				[...shadow.querySelectorAll('slot')].find((slot) =>
					slot.assignedElements().includes(el)
				) ?? null
			);
		return parent ?? (el.getRootNode() as Partial<ShadowRoot>).host ?? null;
	}
	const ownRoot = () => root.value?.getRootNode() as ShadowRoot | undefined;
	function inPlainView(host: Element) {
		if (
			host.checkVisibility?.({
				opacityProperty: true,
				visibilityProperty: true,
			}) === false
		)
			return false;
		for (let at: Element | null = host; at; at = up(at))
			if (!plain(at)) return false;
		return true;
	}

	// Since when the overlay has been in plain view and unmoved: sampled
	// every frame while it is shown, so a page cannot reveal it or move it
	// under the cursor just before a click.
	let since = 0;
	let drawn = '';
	let frame = 0;
	const place = () =>
		[...(root.value?.querySelectorAll('button') ?? [])]
			.map((b) => {
				const r = b.getBoundingClientRect();
				return `${r.x},${r.y},${r.width},${r.height}`;
			})
			.join(';');
	function sample() {
		const host = ownRoot()?.host;
		const now = place();
		if (!host || !inPlainView(host) || now !== drawn)
			since = performance.now();
		drawn = now;
		if (props.view.field) frame = requestAnimationFrame(sample);
	}
	watch(
		() => props.view.field,
		(shown) => {
			cancelAnimationFrame(frame);
			since = performance.now();
			if (shown) frame = requestAnimationFrame(sample);
		},
		{ immediate: true }
	);
	onBeforeUnmount(() => cancelAnimationFrame(frame));

	// Only the user's own clicks on the overlay as it is shown fill: a
	// trusted event (page scripts cannot reach a closed shadow root, and
	// synthetic events do not count either), after 300 ms in plain view at
	// the same place, nothing that makes it transparent, and on top at the
	// click; from the keyboard (Enter, Space: no pointer) at the button's
	// middle, with the focus in the overlay.
	// shortcut: an element with `pointer-events: none` over the overlay is
	// not seen (accepted for Phase 3); an extension-origin iframe would be.
	function trusted(event: MouseEvent) {
		const host = ownRoot()?.host;
		// Moved since the last frame: the click came first.
		if (
			!event.isTrusted ||
			!host ||
			performance.now() - since < 300 ||
			place() !== drawn
		)
			return false;
		if (!inPlainView(host)) return false;
		const keyboard = event.detail === 0;
		if (keyboard && !ownRoot()?.activeElement) return false;
		const r = (event.currentTarget as Element).getBoundingClientRect();
		const [x, y] = keyboard
			? [r.left + r.width / 2, r.top + r.height / 2]
			: [event.clientX, event.clientY];
		return document.elementsFromPoint(x, y)[0] === host;
	}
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
	const px = (n: number) => `${Math.round(n)}px`;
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
			class="fixed z-[2147483647] flex w-72 flex-col gap-2 rounded-md border border-line bg-card p-2 shadow-lg"
			:style="{ left: px(field.left), top: px(field.bottom + 4) }"
			data-testid="menu-list"
			@keydown.esc="emit('close')"
		>
			<Input
				v-model="query"
				type="search"
				:aria-label="t('search')"
				:placeholder="t('search')"
				data-testid="menu-search"
			/>
			<template v-if="asking">
				<Alert status="warn" data-testid="menu-downgrade">{{
					t('menu.downgrade', { title: asking.title })
				}}</Alert>
				<Button data-testid="menu-confirm" @click="confirm">{{
					t('menu.fillAnyway')
				}}</Button>
			</template>
			<ul class="flex max-h-64 flex-col gap-1 overflow-auto">
				<li v-for="c in shown" :key="c.id">
					<button
						type="button"
						class="flex w-full flex-col items-start rounded p-2 text-left hover:bg-bg-2"
						data-testid="menu-item"
						@click="choose(c, $event)"
					>
						<span class="font-medium">{{
							c.title || t('vault.untitled')
						}}</span>
						<span class="text-muted">{{ c.user }}</span>
					</button>
				</li>
			</ul>
			<p v-if="!shown.length" class="p-2" data-testid="menu-empty">
				{{ t('menu.none') }}
			</p>
		</div>
		<p
			v-if="hint"
			role="status"
			class="fixed z-[2147483647] rounded-md border border-line bg-card p-2 shadow-lg"
			:style="{ left: px(hint.left), top: px(hint.bottom + 4) }"
			data-testid="menu-hint"
		>
			{{ t('menu.copied') }}
		</p>
	</div>
</template>
