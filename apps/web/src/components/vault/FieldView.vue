<script setup lang="ts">
	import type { FieldJs } from '@wirevault/core-wasm';
	import SharedFieldView from '@wirevault/ui/FieldView.vue';
	import SshCertificateStatus from './SshCertificateStatus.vue';
	import SshExport from './SshExport.vue';

	// The shared field view plus the web's SSH key export and certificate
	// status.
	defineProps<{
		field: FieldJs;
		label: string;
		leak?: number;
		// Names the files of an SSH key export.
		title?: string;
	}>();
	const emit = defineEmits<{ copied: [] }>();
</script>

<template>
	<SharedFieldView
		:field="field"
		:label="label"
		:leak="leak"
		@copied="emit('copied')"
	>
		<template #ssh-certificate="{ ssh }">
			<SshCertificateStatus
				:certificate="ssh.certificate ?? ''"
				:public-key="ssh.publicKey"
			/>
		</template>
		<template #ssh-export="{ ssh }">
			<SshExport :ssh="ssh" :title="title ?? ''" />
		</template>
	</SharedFieldView>
</template>
