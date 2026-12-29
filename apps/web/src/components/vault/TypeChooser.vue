<script setup lang="ts">
	import { computed, ref, watch } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { useRouter } from 'vue-router';
	import { Search, Shapes } from '@lucide/vue';
	import {
		Button,
		Dialog,
		DialogContent,
		Input,
	} from '@wirecore/wirelayer-vue';
	import { useDataStore } from '@wirevault/client/stores/data';
	import { useItemsStore } from '@wirevault/client/stores/items';
	import { useOrgsStore } from '@wirevault/client/stores/orgs';
	import { BUILTIN_TYPES } from '@wirevault/ui/itemTypes';
	import { useAppHost } from '../../host';
	import { typeIcon } from './typeIcons';

	// The type for a new item in vault `vaultId`: the built-in types, then
	// the own templates and those of the vault's org.
	const props = defineProps<{ vaultId?: string }>();
	const open = defineModel<boolean>('open', { required: true });
	const emit = defineEmits<{ choose: [type: string] }>();
	const i18n = useI18n();
	const { t } = i18n;
	const router = useRouter();
	const data = useDataStore();
	const items = useItemsStore();
	const orgs = useOrgsStore();

	// The order of the board; a type it does not list comes last.
	const BOARD_ORDER = [
		'login',
		'sshKey',
		'apiCredential',
		'card',
		'identity',
		'note',
	];
	const rank = (type: string) => {
		const at = BOARD_ORDER.indexOf(type);
		return at < 0 ? BOARD_ORDER.length : at;
	};

	type Card = { value: string; name: string; hint: string; icon: string };
	const query = ref('');
	watch(open, () => (query.value = ''));

	const fieldCount = (def: { sections: { fields: unknown[] }[] }) =>
		def.sections.reduce((n, s) => n + s.fields.length, 0);
	// The org of the vault, none for a private one.
	const org = computed(() => {
		const vault = items.vaults.find((v) => v.id === props.vaultId);
		return orgs.orgs.find((o) => o.id === vault?.orgId);
	});
	const groups = computed(() => {
		const orgId = org.value?.id;
		const template = (
			e: ReturnType<typeof data.templates>[number]
		): Card => ({
			value: `t:${e.id}`,
			name: e.def.name,
			icon: e.def.icon,
			hint: t(
				'typeChooser.fields',
				{ count: fieldCount(e.def) },
				fieldCount(e.def)
			),
		});
		return [
			{
				key: 'builtin',
				title: '',
				cards: [...BUILTIN_TYPES]
					.sort((x, y) => rank(x) - rank(y))
					.map((value): Card => ({
						value,
						name: t(`templates.${value}.name`),
						icon: '',
						hint: i18n.te(`typeChooser.hints.${value}`)
							? t(`typeChooser.hints.${value}`)
							: '',
					})),
			},
			{
				key: 'own',
				title: t('typeChooser.own'),
				cards: data.templates({ kind: 'user' }).map(template),
			},
			{
				key: 'org',
				title: org.value
					? t('typeChooser.ofOrg', { org: org.value.name })
					: '',
				cards: orgId
					? data.templates({ kind: 'org', orgId }).map(template)
					: [],
			},
		]
			.map((g) => ({
				...g,
				cards: g.cards.filter((c) =>
					c.name
						.toLowerCase()
						.includes(query.value.trim().toLowerCase())
				),
			}))
			.filter((g) => g.cards.length);
	});

	function choose(value: string) {
		open.value = false;
		emit('choose', value);
	}
	// A new type belongs to the owner of the vault: to its org, on the org's
	// page, or to the user, in the web settings (the desktop has no editor
	// there).
	const desktop = useAppHost().kind === 'desktop';
	const canCreate = computed(() =>
		org.value
			? data.canEdit({ kind: 'org', orgId: org.value.id })
			: !desktop
	);
	function createType() {
		const query = { tab: 'types', new: '1' };
		open.value = false;
		void router.push(
			org.value
				? { name: 'org', params: { orgId: org.value.id }, query }
				: { name: 'settings', query }
		);
	}
</script>

<template>
	<Dialog v-model:open="open">
		<DialogContent :title="t('editor.newItem')" size="lg">
			<div class="flex flex-col gap-4" data-testid="type-chooser">
				<Input
					v-model="query"
					type="search"
					:leading-icon="Search"
					:aria-label="t('typeChooser.search')"
					:placeholder="t('typeChooser.search')"
					data-testid="chooser-search"
				/>
				<section
					v-for="group in groups"
					:key="group.key"
					class="flex flex-col gap-2"
				>
					<h3
						v-if="group.title"
						class="mt-1 truncate text-sm font-semibold text-muted"
						:title="group.title"
					>
						{{ group.title }}
					</h3>
					<ul class="grid gap-2 sm:grid-cols-2">
						<li v-for="card in group.cards" :key="card.value">
							<button
								type="button"
								:data-testid="`type-${card.value}`"
								class="flex h-full w-full min-w-0 items-start gap-3 rounded-lg border border-line bg-card p-3 text-start hover:bg-line focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fg"
								@click="choose(card.value)"
							>
								<span
									class="flex size-9 shrink-0 items-center justify-center rounded-md bg-line"
									aria-hidden="true"
								>
									<component
										:is="typeIcon(card.value, card.icon)"
										class="size-4"
									/>
								</span>
								<span class="flex min-w-0 flex-col">
									<span
										class="truncate text-sm font-semibold"
										:title="card.name"
										>{{ card.name }}</span
									>
									<span class="text-xs text-muted">{{
										card.hint
									}}</span>
								</span>
							</button>
						</li>
					</ul>
				</section>
				<p v-if="!groups.length" class="text-sm text-muted">
					{{ t('typeChooser.none') }}
				</p>
			</div>
			<template #footer>
				<div class="flex w-full items-center justify-between gap-2">
					<Button
						v-if="canCreate"
						variant="text"
						:leading-icon="Shapes"
						data-testid="chooser-create"
						@click="createType"
						>{{
							org
								? t('typeChooser.createOrg', { org: org.name })
								: t('typeChooser.create')
						}}</Button
					>
					<span v-else class="text-xs text-muted">{{
						org && t('typeChooser.adminsOnly', { org: org.name })
					}}</span>
					<Button
						variant="secondary"
						data-testid="chooser-cancel"
						@click="open = false"
						>{{ t('editor.cancel') }}</Button
					>
				</div>
			</template>
		</DialogContent>
	</Dialog>
</template>
