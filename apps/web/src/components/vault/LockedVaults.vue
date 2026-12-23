<script setup lang="ts">
	import { computed, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { Building2, Lock } from '@lucide/vue';
	import {
		Alert,
		Button,
		Field,
		FormatDateTime,
		PasswordInput,
		confirm,
	} from '@wirecore/wirelayer-vue';
	import ReauthPrompt from '../auth/ReauthPrompt.vue';
	import OpenInWebApp from '../OpenInWebApp.vue';
	import { useAppHost } from '../../host';
	import { errorCode } from '@wirevault/client/lib/errors';
	import {
		useItemsStore,
		type LockedVault,
	} from '@wirevault/client/stores/items';
	import { useOrgsStore } from '@wirevault/client/stores/orgs';
	import { useVaultStore } from '@wirevault/client/stores/vault';
	import { useErrorText } from '@wirevault/ui/errorText';

	// Shown while an older account key is sealed (after an account recovery):
	// what only it opens is listed here and can be restored or given up.
	const { t, locale } = useI18n();
	const errorText = useErrorText();
	const vault = useVaultStore();
	const items = useItemsStore();
	const orgs = useOrgsStore();
	// Giving up needs a fresh cookie session.
	const desktop = useAppHost().kind === 'desktop';

	const secret = ref('');
	const error = ref('');
	const info = ref('');
	const busy = ref(false);
	// Set when the server wants a fresh session (403 A-RA): the action runs
	// again after the login password.
	const pending = ref<(() => Promise<void>) | null>(null);
	const lockedOrgs = computed(() =>
		orgs.orgs.filter((o) => orgs.locked.includes(o.id))
	);
	// The own data vault is not shown; giving up the last key deletes it too.
	const lockedVaults = computed(() => items.locked.filter((v) => !v.data));

	// The date of an old key, in the language of the page.
	const day = (iso: string) => new Date(iso).toLocaleDateString(locale.value);

	async function act(action: () => Promise<void>, retry = false) {
		error.value = '';
		info.value = '';
		busy.value = true;
		try {
			await action();
			pending.value = null;
		} catch (e) {
			if (errorCode(e) === 'A-RA' && !retry) pending.value = action;
			else {
				pending.value = null;
				error.value =
					// Only the sealed key itself not opening is a wrong secret.
					(e as Error).message === 'WRONG_SECRET'
						? t('locked.wrongSecret')
						: (e as Error).message === 'changed'
							? t('locked.changed')
							: errorText(e);
			}
		} finally {
			busy.value = false;
		}
	}

	// Something the restore re-wraps was deleted or rotated on another
	// device meanwhile: a new run collects afresh.
	const CHANGED = ['VA-NF', 'F-NF', 'IT-NF', 'K-NF', 'K-SET', 'S-CF'];

	const restore = (keyId: number) =>
		act(async () => {
			await vault
				.restoreSealed(keyId, secret.value)
				.catch((e: unknown) => {
					const code = errorCode(e) ?? (e as Error).message;
					throw CHANGED.includes(code) ? new Error('changed') : e;
				});
			secret.value = '';
			info.value = t('locked.restored');
		});

	async function giveUp(keyId: number) {
		// Giving up the last sealed key deletes the locked private vaults,
		// the own data vault (types and collections) among them.
		const last = vault.sealed.length === 1;
		const vaults = last
			? lockedVaults.value
					.map((v) => t('locked.privateVault', { count: v.items }))
					.join(', ')
			: '';
		const sure = await confirm({
			title: t('locked.giveUpTitle'),
			description: [
				vaults && t('locked.giveUpVaults', { vaults }),
				last &&
					items.locked.some((v) => v.data) &&
					t('locked.giveUpData'),
				t('locked.giveUpBody'),
			]
				.filter(Boolean)
				.join(' '),
			confirmLabel: t('locked.giveUp'),
			cancelLabel: t('locked.cancel'),
			status: 'danger',
		});
		if (sure) await act(() => vault.dropSealed(keyId));
	}

	async function deleteVault(v: LockedVault) {
		const sure = await confirm({
			title: t('locked.deleteTitle'),
			description: t('locked.deleteBody', { count: v.items }),
			confirmLabel: t('locked.delete'),
			cancelLabel: t('locked.cancel'),
			status: 'danger',
		});
		if (sure) await act(() => items.deleteLockedVault(v.id));
	}
</script>

<template>
	<section
		v-if="vault.sealed.length"
		data-testid="locked-vaults"
		class="flex flex-col gap-4 rounded-xl border border-line bg-card p-5"
	>
		<header class="flex flex-col gap-1">
			<h2 class="m-0 text-lg font-semibold tracking-tight">
				{{ t('locked.title') }}
			</h2>
			<p class="m-0 text-sm text-muted">{{ t('locked.hint') }}</p>
		</header>
		<Alert v-if="info" status="success">{{ info }}</Alert>
		<Alert v-if="error" status="danger">{{ error }}</Alert>
		<ReauthPrompt
			v-if="pending"
			@done="act(pending!, true)"
			@cancel="pending = null"
		/>
		<ul class="m-0 flex list-none flex-col gap-2 p-0 text-sm">
			<li
				v-for="v in lockedVaults"
				:key="v.id"
				data-testid="locked-vault"
				class="flex items-center gap-3 rounded-lg border border-line px-3.5 py-3"
			>
				<Lock aria-hidden="true" class="size-4 shrink-0 text-muted" />
				<div class="flex min-w-0 flex-1 flex-col">
					<span class="font-semibold">{{
						t('locked.vaultName')
					}}</span>
					<span class="text-[13px] text-muted">{{
						vault.sealed.length === 1
							? t('locked.entries', {
									count: v.items,
									date: day(vault.sealed[0]!.createdAt),
								})
							: t('locked.entryCount', { count: v.items })
					}}</span>
				</div>
				<span class="text-xs text-muted">{{ t('locked.locked') }}</span>
				<Button
					variant="secondary"
					size="sm"
					:loading="busy"
					@click="deleteVault(v)"
					>{{ t('locked.deleteVault') }}</Button
				>
			</li>
			<li
				v-for="o in lockedOrgs"
				:key="o.id"
				data-testid="locked-org"
				class="flex items-center gap-3 rounded-lg border border-line px-3.5 py-3"
			>
				<Building2
					aria-hidden="true"
					class="size-4 shrink-0 text-muted"
				/>
				<div class="flex min-w-0 flex-1 flex-col">
					<span class="truncate font-semibold" :title="o.name">{{
						o.name
					}}</span>
					<span class="text-[13px] text-muted">{{
						t('locked.orgNote')
					}}</span>
				</div>
				<span class="text-xs text-muted">{{ t('locked.locked') }}</span>
			</li>
		</ul>
		<form
			v-for="k in vault.sealed"
			:key="k.keyId"
			data-testid="locked-restore"
			class="flex flex-col gap-4"
			@submit.prevent="restore(k.keyId)"
		>
			<p v-if="vault.sealed.length > 1" class="m-0 text-sm text-muted">
				{{ t('locked.oldKey') }} <FormatDateTime :value="k.createdAt" />
			</p>
			<Field :label="t('locked.secret')">
				<PasswordInput v-model="secret" autocomplete="off" required />
			</Field>
			<Button type="submit" size="lg" block :loading="busy">{{
				t('locked.restore')
			}}</Button>
			<div class="flex flex-col gap-2 border-t border-line pt-4 text-sm">
				<span class="font-semibold">{{
					t('locked.bothLostTitle')
				}}</span>
				<span class="text-muted">{{ t('locked.bothLost') }}</span>
				<OpenInWebApp
					v-if="desktop"
					path="/"
					:label="t('host.giveUp')"
				/>
				<Button
					v-else
					variant="outline"
					color="danger"
					class="self-start"
					:loading="busy"
					data-testid="locked-give-up"
					@click="giveUp(k.keyId)"
					>{{ t('locked.giveUp') }}</Button
				>
			</div>
		</form>
	</section>
</template>
