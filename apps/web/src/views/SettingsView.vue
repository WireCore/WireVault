<script setup lang="ts">
	import { computed, onMounted, ref, watch } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { useItemsStore } from '@wirevault/client/stores/items';
	import { useRoute, useRouter } from 'vue-router';
	import {
		Alert,
		Button,
		Field,
		Input,
		PasswordInput,
		SegmentedControl,
		SegmentedControlItem,
	} from '@wirecore/wirelayer-vue';
	import PasskeySettings from '../components/auth/PasskeySettings.vue';
	import ReauthPrompt from '../components/auth/ReauthPrompt.vue';
	import LockedVaults from '../components/vault/LockedVaults.vue';
	import ColorModeCard from '../components/settings/ColorModeCard.vue';
	import ConnectMobile from '../components/settings/ConnectMobile.vue';
	import SecurityMails from '../components/settings/SecurityMails.vue';
	import SessionList from '../components/settings/SessionList.vue';
	import TemplateList from '../components/types/TemplateList.vue';
	import TwoFactorSettings from '../components/auth/TwoFactorSettings.vue';
	import SettingsCard from '../components/settings/SettingsCard.vue';
	import SettingsFrame from '../components/settings/SettingsFrame.vue';
	import { useErrorText } from '@wirevault/ui/errorText';
	import { errorCode } from '@wirevault/client/lib/errors';
	import { useEmergencyStore } from '@wirevault/client/stores/emergency';
	import { useOrgsStore } from '@wirevault/client/stores/orgs';
	import { useRecoveryStore } from '@wirevault/client/stores/recovery';
	import { useSessionStore } from '@wirevault/client/stores/session';
	import {
		autoLockMinutes,
		setAutoLockMinutes,
		useVaultStore,
	} from '@wirevault/client/stores/vault';

	const { t, locale } = useI18n();
	const items = useItemsStore();
	// Opened first (a reload): the sidebar needs the vaults.
	onMounted(() => {
		if (!items.vaults.length) void items.load().catch(() => {});
	});
	const errorText = useErrorText();
	const router = useRouter();
	const route = useRoute();
	const session = useSessionStore();
	const vault = useVaultStore();
	const orgs = useOrgsStore();
	const recovery = useRecoveryStore();

	const password = ref('');
	const confirm = ref('');
	const current = ref('');
	const minutes = ref(String(autoLockMinutes()));
	const error = ref('');
	const info = ref('');
	const busy = ref(false);
	// Set when the server wants a fresh session (403 A-RA): the action waits
	// for the new sign-in and runs once more.
	const pending = ref<(() => Promise<void>) | null>(null);

	async function run(action: () => Promise<void>, retry = false) {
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
					(e as Error).message === 'WEAK_PASSWORD'
						? t('vault.weak')
						: (e as Error).message === 'RECOVERY_NOT_SAVED'
							? t('vault.recoveryNotSaved')
							: (e as Error).message === 'WRONG_PASSWORD'
								? t('vault.wrongPassword')
								: ['K-PEND', 'K-SEAL'].includes(
											(e as Error).message
									  )
									? t('settings.accountKeyBlocked')
									: errorText(e);
			}
		} finally {
			busy.value = false;
		}
	}

	async function changeMaster() {
		if (password.value !== confirm.value) {
			error.value = t('vault.mismatch');
			return;
		}
		await run(async () => {
			await vault.changeMasterPassword(password.value);
			password.value = confirm.value = '';
			info.value = t('settings.masterChanged');
		});
	}

	const newCodes = () =>
		run(async () => {
			// A lost upload that the server did not store: the old codes stay.
			await vault.regenerateRecoveryCodes().catch((e) => {
				throw e instanceof TypeError
					? new Error('RECOVERY_NOT_SAVED')
					: e;
			});
			await router.push({ name: 'recovery-codes' });
		});

	// Not while a recovery waits or older keys are sealed (the server says
	// K-PEND or K-SEAL as well).
	const keyBlocked = computed(
		() => !!recovery.pending || vault.sealed.length > 0
	);

	// A trusted person whose sealed or granted emergency keys go to the
	// current account key: after a rotation only the owner can renew them.
	const emergency = useEmergencyStore();
	onMounted(() => void emergency.load().catch(() => {}));
	const trustedBy = computed(() =>
		emergency.trusted
			.filter((c) => ['ready', 'requested', 'granted'].includes(c.state))
			.map((c) => c.owner.name || c.owner.email)
	);

	const rotateKey = () =>
		run(async () => {
			await vault.rotateAccountKey(current.value);
			current.value = '';
			await router.push({ name: 'recovery-codes' });
		});

	async function reauthDone() {
		if (pending.value) await run(pending.value, true);
	}

	watch(minutes, (value) => {
		if (Number.isFinite(Number(value)) && Number(value) > 0)
			setAutoLockMinutes(Number(value));
	});

	function setLanguage(code: 'en' | 'de') {
		locale.value = code;
		localStorage.setItem('wirevault.locale', code);
	}

	// The section of the navigation, `?tab=`; the first one without.
	const TABS = [
		'account',
		'master',
		'lock',
		'sessions',
		'types',
		'appearance',
	];
	const tab = computed(() => {
		const value = String(route.query.tab ?? '');
		return TABS.includes(value) ? value : 'account';
	});
</script>

<template>
	<SettingsFrame :current="tab">
		<Alert v-if="info" status="success">{{ info }}</Alert>
		<Alert v-if="error" status="danger">{{ error }}</Alert>

		<ReauthPrompt
			v-if="pending"
			@done="reauthDone"
			@cancel="pending = null"
		/>

		<template v-if="tab === 'account'">
			<!-- `wirecloud` mode: the sign-in and its factors are WireCloud's. -->
			<template v-if="!session.wirecloud">
				<SettingsCard><TwoFactorSettings /></SettingsCard>
				<SettingsCard><PasskeySettings /></SettingsCard>
			</template>
			<SettingsCard><SecurityMails /></SettingsCard>
		</template>

		<template v-else-if="tab === 'master'">
			<SettingsCard
				:title="t('settings.masterTitle')"
				:hint="t('settings.masterNote')"
			>
				<form
					data-testid="master-form"
					class="flex flex-col gap-4"
					@submit.prevent="changeMaster"
				>
					<Field :label="t('vault.newMasterPassword')">
						<PasswordInput
							v-model="password"
							autocomplete="new-password"
							required
						/>
					</Field>
					<Field :label="t('vault.masterConfirm')">
						<PasswordInput
							v-model="confirm"
							autocomplete="new-password"
							required
						/>
					</Field>
					<div>
						<Button type="submit" :loading="busy">{{
							t('settings.changeMaster')
						}}</Button>
					</div>
				</form>
			</SettingsCard>

			<SettingsCard
				:title="t('settings.codesTitle')"
				:hint="t('settings.codesNote')"
			>
				<div>
					<Button
						variant="secondary"
						:loading="busy"
						@click="newCodes"
						>{{ t('settings.newCodes') }}</Button
					>
				</div>
			</SettingsCard>

			<SettingsCard
				:title="t('settings.accountKeyTitle')"
				:hint="t('settings.accountKeyNote')"
			>
				<form
					data-testid="account-key-form"
					class="flex flex-col gap-4"
					@submit.prevent="rotateKey"
				>
					<Alert v-if="keyBlocked" status="warn">{{
						t('settings.accountKeyBlocked')
					}}</Alert>
					<Alert
						v-if="trustedBy.length"
						status="warn"
						data-testid="account-key-emergency"
						>{{
							t('settings.accountKeyEmergency', {
								names: trustedBy.join(', '),
							})
						}}</Alert
					>
					<Field :label="t('vault.masterPassword')">
						<PasswordInput
							v-model="current"
							autocomplete="current-password"
							required
						/>
					</Field>
					<div>
						<Button
							type="submit"
							variant="secondary"
							:loading="busy"
							:disabled="keyBlocked"
							>{{ t('settings.rotateAccountKey') }}</Button
						>
					</div>
				</form>
			</SettingsCard>

			<LockedVaults />
		</template>

		<template v-else-if="tab === 'lock'">
			<SettingsCard :title="t('settings.autoLockTitle')">
				<Field
					:label="t('settings.autoLockLabel')"
					:helper-text="t('settings.autoLockHelper')"
				>
					<Input
						v-model="minutes"
						type="number"
						min="1"
						max="240"
						class="max-w-40"
					/>
				</Field>
				<div>
					<Button variant="secondary" @click="vault.lock()">{{
						t('settings.lock')
					}}</Button>
				</div>
			</SettingsCard>
		</template>

		<template v-else-if="tab === 'sessions'">
			<SettingsCard><ConnectMobile /></SettingsCard>
			<SettingsCard><SessionList /></SettingsCard>
		</template>

		<SettingsCard
			v-else-if="tab === 'types'"
			:title="t('types.title')"
			:hint="t('types.hint')"
		>
			<TemplateList
				:scope="{ kind: 'user' }"
				:create="route.query.new === '1'"
				:edit="String(route.query.edit ?? '')"
				:from="String(route.query.from ?? '')"
				@closed="router.replace({ query: { tab } })"
			/>
			<template v-if="orgs.orgs.length">
				<h3 class="m-0 mt-3 font-semibold">
					{{ t('types.ofOrgs') }}
				</h3>
				<ul class="m-0 flex list-none flex-col gap-1 p-0">
					<li v-for="o in orgs.orgs" :key="o.id">
						<RouterLink
							:to="{
								name: 'org',
								params: { orgId: o.id },
								query: { tab: 'types' },
							}"
							:data-testid="`org-types-${o.id}`"
							class="text-primary underline"
							>{{ t('types.ofOrg', { org: o.name }) }}</RouterLink
						>
					</li>
				</ul>
			</template>
		</SettingsCard>

		<template v-else>
			<ColorModeCard />
			<SettingsCard :title="t('settings.languageTitle')">
				<SegmentedControl
					:model-value="locale"
					required
					:label="t('settings.languageTitle')"
					class="self-start"
					@update:model-value="setLanguage($event as 'en' | 'de')"
				>
					<SegmentedControlItem value="de"
						>Deutsch</SegmentedControlItem
					>
					<SegmentedControlItem value="en"
						>English</SegmentedControlItem
					>
				</SegmentedControl>
			</SettingsCard>
		</template>
	</SettingsFrame>
</template>
