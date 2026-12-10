<script setup lang="ts">
	import { onBeforeUnmount, onMounted, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { useRouter } from 'vue-router';
	import { Alert } from '@wirecore/wirelayer-vue';
	import AuthLayout from '../components/AuthLayout.vue';
	import Fingerprint from '../components/org/Fingerprint.vue';
	import { useErrorText } from '../components/vault/errorText';
	import { getMyKeys, type PendingKey } from '../lib/keysApi';
	import { recoveryOrgs, type RecoveryOrgDto } from '../lib/recoveryApi';

	const POLL_MS = 30_000;

	const { t } = useI18n();
	const router = useRouter();
	const errorText = useErrorText();

	const pending = ref<PendingKey | null>(null);
	const orgs = ref<RecoveryOrgDto[]>([]);
	const loaded = ref(false);
	const error = ref('');
	// The key id this page waits for, once seen as pending.
	let waitFor: number | undefined;
	let timer: ReturnType<typeof setInterval> | undefined;

	async function poll() {
		try {
			const [keys, list] = await Promise.all([
				getMyKeys(),
				recoveryOrgs(),
			]);
			error.value = '';
			if (!keys?.pending && keys?.keyId === waitFor) {
				// Approved: the new master password opens the vault now.
				clearInterval(timer);
				await router.push({
					name: 'unlock',
					query: { recovered: '1' },
				});
				return;
			}
			pending.value = keys?.pending ?? null;
			waitFor = pending.value?.keyId ?? waitFor;
			orgs.value = list;
		} catch (e) {
			error.value = errorText(e);
		} finally {
			loaded.value = true;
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
		:title="t('recovery.waitTitle')"
		:subtitle="t('recovery.waitSubtitle')"
	>
		<div class="flex flex-col gap-4">
			<Alert v-if="error" status="danger">{{ error }}</Alert>
			<template v-if="pending">
				<p>{{ t('recovery.readFingerprint') }}</p>
				<Fingerprint :public-key="pending.publicKey" />
				<ul class="flex flex-col gap-1">
					<li
						v-for="o in orgs"
						:key="o.orgId"
						data-testid="recovery-org"
					>
						{{ o.name }}:
						{{
							o.request?.userKeyId === pending.keyId
								? t('recovery.requested')
								: t('recovery.notRequested')
						}}
					</li>
				</ul>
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
