<script setup lang="ts">
	import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { useRouter } from 'vue-router';
	import { Alert, Button } from '@wirecore/wirelayer-vue';
	import AuthLayout from '../components/AuthLayout.vue';
	import ReauthPrompt from '../components/auth/ReauthPrompt.vue';
	import Fingerprint from '../components/org/Fingerprint.vue';
	import { useErrorText } from '@wirevault/ui/errorText';
	import { errorCode } from '@wirevault/client/lib/errors';
	import { getMyKeys, type PendingKey } from '@wirevault/client/lib/keysApi';
	import {
		recoveryOrgs,
		type RecoveryOrgDto,
	} from '@wirevault/client/lib/recoveryApi';
	import { toB64 } from '@wirevault/client/lib/vaultApi';
	import { useRecoveryStore } from '@wirevault/client/stores/recovery';

	const POLL_MS = 30_000;

	const { t } = useI18n();
	const router = useRouter();
	const errorText = useErrorText();
	const recovery = useRecoveryStore();

	// The key this device generated: only its fingerprint is read out.
	const own = recovery.ownPendingKey();
	const pending = ref<PendingKey | null>(null);
	const orgs = ref<RecoveryOrgDto[]>([]);
	// The server's key is not the one this device generated.
	const substituted = ref(false);
	const loaded = ref(false);
	const error = ref('');
	const busy = ref(false);
	// The org to ask again after the login password (403 A-RA).
	const needLogin = ref<string | null>(null);
	// The key id this page waits for.
	let waitFor = own?.keyId;
	let timer: ReturnType<typeof setInterval> | undefined;

	const verified = computed(
		() =>
			!!own &&
			pending.value?.keyId === own.keyId &&
			pending.value.publicKey === own.publicKey
	);

	async function poll() {
		try {
			const [keys, list] = await Promise.all([
				getMyKeys(),
				recoveryOrgs(),
			]);
			// Keys gone for a moment (404): no reason to forget the own key;
			// the last state stays, with the error.
			if (!keys) throw new Error('K-NF');
			error.value = '';
			orgs.value = list;
			pending.value = keys.pending ?? null;
			if (pending.value) {
				waitFor ??= pending.value.keyId;
				substituted.value = !!own && !verified.value;
				return;
			}
			if (waitFor !== undefined && keys.keyId === waitFor) {
				// Approved, but for another key than this device's: warn.
				substituted.value =
					!!own && toB64(keys.publicKey) !== own.publicKey;
				if (substituted.value) return;
				// The new master password opens the vault now.
				clearInterval(timer);
				recovery.forgetPendingKey();
				await router.push({
					name: 'unlock',
					query: { recovered: '1' },
				});
				return;
			}
			// Cancelled: nothing waits for this device's key any more.
			substituted.value = false;
			if (own) recovery.forgetPendingKey();
		} catch (e) {
			error.value = errorText(e);
		} finally {
			loaded.value = true;
		}
	}

	async function retry(orgId: string, again = false) {
		error.value = '';
		busy.value = true;
		try {
			await recovery.retryRequest(orgId);
			needLogin.value = null;
			await poll();
		} catch (e) {
			needLogin.value = errorCode(e) === 'A-RA' && !again ? orgId : null;
		} finally {
			busy.value = false;
		}
	}

	onMounted(() => {
		void poll();
		timer = setInterval(() => void poll(), POLL_MS);
	});
	onBeforeUnmount(() => clearInterval(timer));
</script>

<template>
	<AuthLayout
		:width="440"
		:title="t('recovery.waitTitle')"
		:subtitle="t('recovery.waitSubtitle')"
	>
		<div class="flex flex-col gap-4">
			<Alert v-if="error" status="danger">{{ error }}</Alert>
			<Alert
				v-if="substituted"
				status="danger"
				data-testid="key-mismatch"
				>{{ t('recovery.keyMismatch') }}</Alert
			>
			<template v-else-if="pending">
				<template v-if="verified">
					<p>{{ t('recovery.readFingerprint') }}</p>
					<Fingerprint :public-key="own!.publicKey" />
				</template>
				<Alert
					v-else-if="recovery.keyNotStored"
					status="warn"
					data-testid="key-not-stored"
					>{{ t('recovery.keyNotStored') }}</Alert
				>
				<Alert v-else status="info" data-testid="other-device">{{
					t('recovery.otherDevice')
				}}</Alert>
				<ReauthPrompt
					v-if="needLogin"
					@done="retry(needLogin!, true)"
					@cancel="needLogin = null"
				/>
				<ul class="m-0 flex list-none flex-col gap-2 p-0">
					<li
						v-for="o in orgs"
						:key="o.orgId"
						class="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-xl border border-line px-3.5 py-3 [overflow-wrap:anywhere]"
						data-testid="recovery-org"
					>
						{{ o.name }}:
						<template
							v-if="o.request?.userKeyId === pending.keyId"
							>{{ t('recovery.requested') }}</template
						>
						<template v-else>
							{{ t('recovery.notRequested') }}
							<span v-if="recovery.requestErrors.has(o.orgId)">
								({{
									errorText(
										recovery.requestErrors.get(o.orgId)
									)
								}})
							</span>
							<Button
								v-if="verified"
								variant="secondary"
								size="sm"
								:loading="busy"
								@click="retry(o.orgId)"
								>{{ t('recovery.retry') }}</Button
							>
						</template>
					</li>
				</ul>
				<Alert status="info" :title="t('recovery.waitLockedTitle')">{{
					t('recovery.waitLockedBody')
				}}</Alert>
				<p class="m-0 text-[13px] text-muted">
					{{ t('recovery.waitPoll') }}
				</p>
			</template>
			<Alert v-else-if="loaded && !error" status="info">{{
				t('recovery.noPending')
			}}</Alert>
		</div>
		<template #footer>
			<RouterLink :to="{ name: 'unlock' }">{{
				t('vault.backToUnlock')
			}}</RouterLink>
		</template>
	</AuthLayout>
</template>
