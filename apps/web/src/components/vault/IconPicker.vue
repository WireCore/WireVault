<script setup lang="ts">
	import { ref, useTemplateRef, type Component } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { ImagePlus, X } from '@lucide/vue';
	import {
		Avatar,
		Button,
		IconButton,
		Popover,
		PopoverContent,
		PopoverTrigger,
	} from '@wirecore/wirelayer-vue';
	import { ICON_NAMES, ICON_PREFIX } from '@wirevault/client/lib/imageData';
	import { avatarIcon, lucideIcon } from '@wirevault/ui/icons';
	import { useFileDrop } from '../../lib/fileDrop';
	import { vaultIcon } from '../../lib/vaultIcon';

	/// The icon of a vault, folder, collection or entry: one of the set or an
	/// uploaded picture. The slot replaces the preview.
	const props = defineProps<{
		// The start of the test ids.
		name: string;
		fallback?: Component;
		// A folder's: its vault's folders are stored as one record.
		small?: boolean;
	}>();
	const icon = defineModel<string | null>({ required: true });
	const emit = defineEmits<{ unreadable: [] }>();
	const { t } = useI18n();
	const open = ref(false);
	const file = useTemplateRef('file');

	function choose(value: string | null) {
		icon.value = value;
		open.value = false;
	}
	function pick(event: Event) {
		const input = event.target as HTMLInputElement;
		const chosen = input.files?.[0];
		// The same file can be chosen again.
		input.value = '';
		if (chosen) void upload(chosen);
	}
	async function upload(chosen: File) {
		try {
			choose(await vaultIcon(chosen, props.small));
		} catch {
			open.value = false;
			emit('unreadable');
		}
	}
	const { dragging, on } = useFileDrop((dropped) => void upload(dropped));
</script>

<template>
	<div class="flex flex-col gap-1" :data-testid="`${name}-drop`" v-on="on">
		<span class="text-sm font-medium" aria-hidden="true">{{
			t('editor.icon')
		}}</span>
		<div class="flex items-center">
			<Popover v-model:open="open" placement="bottom-start">
				<PopoverTrigger>
					<button
						type="button"
						class="group relative cursor-pointer rounded-lg outline-offset-2 outline-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fg"
						:class="{ 'outline-2 outline-dashed': dragging }"
						:aria-label="t('editor.iconChoose')"
						:title="t('editor.iconChoose')"
						:data-testid="name"
					>
						<slot>
							<Avatar
								aria-hidden="true"
								shape="square"
								:src="avatarIcon(icon ?? undefined).src"
								:icon="lucideIcon(icon) ?? fallback"
								class="shrink-0"
							/>
						</slot>
						<span
							class="absolute -end-1.5 -bottom-1.5 flex size-5 items-center justify-center rounded-full border border-line bg-bg text-muted group-hover:text-fg"
							><ImagePlus class="size-3" aria-hidden="true"
						/></span>
					</button>
				</PopoverTrigger>
				<PopoverContent
					:title="t('editor.iconChoose')"
					class="w-[22rem] max-w-[calc(100vw-2rem)]"
				>
					<div class="flex flex-col gap-3">
						<div
							class="grid max-h-[40dvh] grid-cols-8 gap-1 overflow-y-auto p-0.5"
						>
							<IconButton
								v-for="one in ICON_NAMES"
								:key="one"
								size="sm"
								:variant="
									icon === ICON_PREFIX + one
										? 'secondary'
										: 'text'
								"
								:icon="lucideIcon(ICON_PREFIX + one)!"
								:label="t(`icons.${one}`)"
								:title="t(`icons.${one}`)"
								:aria-pressed="icon === ICON_PREFIX + one"
								:data-testid="`${name}-${one}`"
								@click="choose(ICON_PREFIX + one)"
							/>
						</div>
						<div
							class="flex flex-col items-center gap-1.5 rounded-lg border border-dashed p-3"
							:class="
								dragging
									? 'border-primary bg-line/60'
									: 'border-line-2'
							"
							v-on="on"
						>
							<Button
								variant="secondary"
								size="sm"
								:leading-icon="ImagePlus"
								:data-testid="`${name}-upload`"
								@click="file?.click()"
								>{{ t('editor.iconUpload') }}</Button
							>
							<span class="text-xs text-muted">{{
								t('editor.iconDrop')
							}}</span>
						</div>
					</div>
				</PopoverContent>
			</Popover>
			<IconButton
				v-if="icon"
				variant="text"
				size="sm"
				class="ms-2"
				:icon="X"
				:label="t('editor.iconRemove')"
				:title="t('editor.iconRemove')"
				:data-testid="`${name}-remove`"
				@click="choose(null)"
			/>
		</div>
		<input
			ref="file"
			type="file"
			accept="image/png,image/jpeg,image/webp"
			class="hidden"
			:data-testid="`${name}-file`"
			@change="pick"
		/>
	</div>
</template>
