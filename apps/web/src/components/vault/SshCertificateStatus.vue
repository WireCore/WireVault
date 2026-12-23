<script setup lang="ts">
	import { computed, ref, watch } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { Alert } from '@wirecore/wirelayer-vue';
	import type { SshCertificate } from '@wirevault/core-wasm';
	import { cryptoApi } from '@wirevault/client/crypto/cryptoApi';

	// What the SSH agents make of a key's certificate: the core's check, so
	// the reason it is not offered is the agents' own.
	const props = defineProps<{ certificate: string; publicKey: string }>();
	const { t } = useI18n();

	const cert = ref<SshCertificate | null>(null);
	const unreadable = ref(false);
	let latest = 0;
	watch(
		() => [props.certificate, props.publicKey],
		async ([certificate, publicKey]) => {
			const run = ++latest;
			try {
				const read = await cryptoApi.sshCertificate(
					certificate,
					publicKey,
					Math.floor(Date.now() / 1000)
				);
				if (run !== latest) return;
				cert.value = read;
				unreadable.value = false;
			} catch {
				if (run !== latest) return;
				cert.value = null;
				unreadable.value = true;
			}
		},
		{ immediate: true }
	);

	const date = (seconds: number | null) =>
		seconds === null ? '' : new Date(seconds * 1000).toLocaleDateString();
	const notOffered = computed(() => {
		if (unreadable.value) return t('sshCertificate.unreadable');
		const c = cert.value;
		if (!c || c.status === 'valid') return '';
		return t(`sshCertificate.${c.status}`, {
			date: date(
				c.status === 'notYetValid' ? c.validAfter : c.validBefore
			),
		});
	});
</script>

<template>
	<Alert
		v-if="notOffered"
		status="warn"
		data-testid="ssh-certificate-status"
		>{{ notOffered }}</Alert
	>
	<span v-else-if="cert" data-testid="ssh-certificate-status">{{
		cert.validBefore === null
			? t('sshCertificate.validForever')
			: t('sshCertificate.validUntil', { date: date(cert.validBefore) })
	}}</span>
	<span v-if="cert?.principals.length" class="text-sm break-all">{{
		t('sshCertificate.principals', {
			principals: cert.principals.join(', '),
		})
	}}</span>
</template>
