<script setup lang="ts">
	// The brand mark of the boards (hexagon with a wheel): its colours are the
	// brand's, the same in light and dark.
	defineOptions({ name: 'WvLogo' });
	withDefaults(defineProps<{ size?: number }>(), { size: 32 });
</script>

<template>
	<svg
		aria-hidden="true"
		:width="size"
		:height="size"
		viewBox="-6 0 112 112"
		class="shrink-0"
	>
		<polygon
			points="50,6 93.3,31 93.3,81 50,106 6.7,81 6.7,31"
			fill="#0B0E14"
			stroke="#1A1F2A"
			stroke-width="8"
			stroke-linejoin="round"
		/>
		<g
			fill="none"
			stroke="#E33BFF"
			stroke-width="6"
			stroke-linecap="round"
			stroke-linejoin="round"
		>
			<polygon
				points="50,15 85.5,35.5 85.5,76.5 50,97 14.5,76.5 14.5,35.5"
			/>
			<path
				d="M37 56 a13 13 0 1 0 26 0 a13 13 0 1 0 -26 0 M63 56 L72 56 M37 56 L28 56 M56.5 44.74 L61 36.95 M43.5 44.74 L39 36.95 M43.5 67.26 L39 75.05 M56.5 67.26 L61 75.05"
			/>
		</g>
		<g fill="#E33BFF">
			<circle cx="50" cy="56" r="5.5" />
			<circle cx="72" cy="56" r="5.5" />
			<circle cx="28" cy="56" r="5.5" />
			<circle cx="61" cy="36.95" r="5.5" />
			<circle cx="39" cy="36.95" r="5.5" />
			<circle cx="39" cy="75.05" r="5.5" />
			<circle cx="61" cy="75.05" r="5.5" />
		</g>
	</svg>
</template>
