<script setup lang="ts">
	import { computed, ref, watch } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { Alert, Button } from '@wirecore/wirelayer-vue';
	import ReauthPrompt from '../auth/ReauthPrompt.vue';
	import OpenInWebApp from '../OpenInWebApp.vue';
	import { useAppHost } from '../../host';
	import { useErrorText } from '@wirevault/ui/errorText';
	import { errorCode } from '@wirevault/client/lib/errors';
	import { getMyKeys } from '@wirevault/client/lib/keysApi';
	import {
		recoveryOrgs,
		requestRecovery,
		type RecoveryOrgDto,
	} from '@wirevault/client/lib/recoveryApi';
	import { useOrgsStore } from '@wirevault/client/stores/orgs';

	// Orgs whose membership key lost its wrap (an emergency takeover): only
	// their account recovery (2c) to the active key brings it back. With
	// `orgId` only that org. The request needs a fresh session.
	const props = defineProps<{ orgId?: string }>();
	const { t } = useI18n();
	const errorText = useErrorText();
	const orgs = useOrgsStore();
	const desktop = useAppHost().kind === 'desktop';

	const list = computed(() =>
		orgs.orgs.filter(
			(o) =>
				orgs.recoveryNeeded.includes(o.id) &&
				(!props.orgId || o.id === props.orgId)
		)
	);
	// The orgs that can help (recovery on, a recovery wrap) and the active key.
	const helpers = ref<RecoveryOrgDto[]>([]);
	const keyId = ref<number>();
	const error = ref('');
	const busy = ref(false);
	const pending = ref<string | null>(null);

	async function load() {
		try {
			const [found, keys] = await Promise.all([
				recoveryOrgs(),
				getMyKeys(),
			]);
			helpers.value = found;
			keyId.value = keys?.keyId;
		} catch (e) {
			error.value = errorText(e);
		}
	}
	watch(
		() => list.value.length,
		(n) => {
			if (n) void load();
		},
		{ immediate: true }
	);

	const helper = (orgId: string) =>
		helpers.value.find((h) => h.orgId === orgId);
	const asked = (orgId: string) =>
		keyId.value !== undefined &&
		helper(orgId)?.request?.userKeyId === keyId.value;

	async function ask(orgId: string, again = false) {
		if (keyId.value === undefined) return;
		error.value = '';
		busy.value = true;
		try {
			await requestRecovery(orgId, keyId.value);
			pending.value = null;
			await load();
		} catch (e) {
			if (errorCode(e) === 'A-RA' && !again) pending.value = orgId;
			else error.value = errorText(e);
		} finally {
			busy.value = false;
		}
	}
</script>

<template>
	<Alert v-if="list.length" status="warn" data-testid="org-recovery-needed">
		<p>{{ t('orgs.recoveryNeeded') }}</p>
		<ul class="flex flex-col gap-1">
			<li
				v-for="o in list"
				:key="o.id"
				data-testid="org-recovery-org"
				class="flex flex-wrap items-center gap-2"
			>
				<span>{{ o.name }}:</span>
				<span v-if="asked(o.id)">{{ t('orgs.recoveryAsked') }}</span>
				<template v-else-if="helper(o.id)">
					<OpenInWebApp
						v-if="desktop"
						path="/"
						:label="t('orgs.recoveryAsk')"
					/>
					<Button
						v-else
						size="sm"
						variant="secondary"
						:loading="busy"
						data-testid="org-recovery-ask"
						@click="ask(o.id)"
						>{{ t('orgs.recoveryAsk') }}</Button
					>
				</template>
				<span v-else>{{ t('orgs.recoveryNoHelp') }}</span>
			</li>
		</ul>
		<p v-if="error" data-testid="org-recovery-error">{{ error }}</p>
		<ReauthPrompt
			v-if="pending"
			@done="ask(pending!, true)"
			@cancel="pending = null"
		/>
	</Alert>
</template>
