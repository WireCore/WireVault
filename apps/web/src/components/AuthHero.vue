<script setup lang="ts">
	import { computed } from 'vue';
	import { useI18n } from 'vue-i18n';
	import WvLogo from '@wirevault/ui/Logo.vue';

	// The dark brand panel beside the sign-in screens (boards "Anmelden" and
	// the rest): a wheel with wires. Its colours are the brand's, the same in
	// light and dark, like the logo. `unlock` has its own tagline, `wrong`
	// shakes the wheel once, `down` stops the pulses. The movement is plain
	// CSS and off with `prefers-reduced-motion`.
	const props = withDefaults(
		defineProps<{ scene?: 'login' | 'unlock' | 'wrong' | 'down' }>(),
		{ scene: 'login' }
	);
	const { t } = useI18n();
	const unlock = computed(
		() => props.scene === 'unlock' || props.scene === 'wrong'
	);

	// The wires of the left half; the right half is its mirror image.
	const wires = [
		'M-1000 -512H-590L-182 -104H-60',
		'M-1000 -402H-526L-202 -78H-60',
		'M-1000 -256H-426L-222 -52H-60',
		'M-1000 -146H-362L-242 -26H-60',
		'M-1000 0H-60',
		'M-1000 146H-362L-242 26H-60',
		'M-1000 256H-426L-222 52H-60',
		'M-1000 402H-526L-202 78H-60',
		'M-1000 512H-590L-182 104H-60',
	];
	const arms = [0, 60, 120, 180, 240, 300];
	// Every other wire carries a pulse, at its own speed and phase.
	const pulses = wires
		.filter((_, i) => i % 2 === 0)
		.map((d, n) => ({
			d,
			style: {
				animationDuration: `${5 + (n % 3) * 1.6}s`,
				animationDelay: `-${n * 2.6}s`,
			},
		}));
</script>

<template>
	<aside
		class="auth-hero relative min-w-0 flex-1 basis-[58%] flex-col justify-end overflow-hidden bg-[#0B0E14] p-12 text-[#F4F4F4]"
		:data-scene="scene"
	>
		<div aria-hidden="true" class="absolute inset-0">
			<svg
				viewBox="-1000 -1000 2000 2000"
				fill="none"
				stroke-linecap="round"
				stroke-linejoin="round"
				class="absolute left-1/2 top-[41%] size-[2000px] -ms-[1000px] -mt-[1000px]"
			>
				<g v-for="m in [1, -1]" :key="m" :transform="`scale(${m} 1)`">
					<g stroke="#263044" stroke-width="3">
						<path v-for="d in wires" :key="d" :d="d" />
						<path d="M-52 -900V-60M0 -900V-60M52 -900V-60" />
						<path d="M-52 900V60M0 900V60M52 900V60" />
					</g>
					<g class="pulses" stroke="#E33BFF" stroke-width="4">
						<path
							v-for="p in pulses"
							:key="p.d"
							class="pulse"
							:d="p.d"
							pathLength="100"
							stroke-dasharray="6 300"
							:style="p.style"
						/>
					</g>
				</g>
			</svg>
			<div
				class="wheel absolute left-1/2 top-[41%] size-[580px] -ms-[290px] -mt-[290px]"
			>
				<svg viewBox="0 0 1000 1000" fill="none" class="size-full">
					<circle
						cx="500"
						cy="500"
						r="478"
						fill="#10141D"
						stroke="#1D2430"
						stroke-width="3"
					/>
					<g class="turn">
						<circle
							cx="500"
							cy="500"
							r="446"
							stroke="#56617A"
							stroke-width="18"
							stroke-dasharray="3 25.9"
						/>
						<path
							d="M500 36L500 76"
							stroke="#E33BFF"
							stroke-width="7"
							stroke-linecap="round"
						/>
					</g>
					<circle
						cx="500"
						cy="500"
						r="404"
						fill="#141925"
						stroke="#262F3E"
						stroke-width="3"
					/>
					<g class="shake">
						<circle
							cx="500"
							cy="500"
							r="372"
							stroke="#3A4457"
							stroke-width="28"
							stroke-dasharray="3 41.2"
						/>
						<g
							v-for="a in arms"
							:key="a"
							:transform="`rotate(${a} 500 500)`"
						>
							<path
								d="M690 500L812 500"
								stroke="#343D4E"
								stroke-width="26"
								stroke-linecap="round"
							/>
							<circle cx="812" cy="500" r="27" fill="#343D4E" />
							<circle cx="812" cy="500" r="10" fill="#0B0E14" />
						</g>
						<circle
							cx="500"
							cy="500"
							r="204"
							stroke="#343D4E"
							stroke-width="26"
						/>
					</g>
					<circle
						cx="500"
						cy="500"
						r="176"
						fill="#0B0E14"
						stroke="#262F3E"
						stroke-width="3"
					/>
				</svg>
			</div>
			<div
				class="absolute inset-x-0 top-[41%] flex -translate-y-1/2 justify-center"
			>
				<WvLogo :size="150" />
			</div>
			<div
				class="absolute inset-x-0 bottom-0 h-[300px] bg-linear-to-b from-transparent to-[#0B0E14] to-60%"
			/>
		</div>
		<div class="relative flex flex-col gap-3">
			<p
				class="m-0 text-[40px] font-semibold leading-[1.1] tracking-tight"
			>
				<template v-if="unlock">
					{{ t('auth.heroUnlock1') }}<br />{{ t('auth.heroUnlock2') }}
				</template>
				<template v-else>
					{{ t('auth.hero1') }}<br />{{ t('auth.hero2') }}
				</template>
			</p>
			<p class="m-0 text-base text-[#C9CED8]">
				{{ unlock ? t('auth.heroUnlockBody') : t('auth.heroBody') }}
			</p>
		</div>
	</aside>
</template>

<style scoped>
	.turn,
	.shake {
		transform-origin: 500px 500px;
	}
	.turn {
		animation: turn 120s linear infinite;
	}
	.pulse {
		stroke-dashoffset: -40;
		animation: pulse 6s linear infinite;
	}
	.wheel {
		animation: wheel-in 0.9s cubic-bezier(0.3, 0, 0.1, 1);
	}
	[data-scene='wrong'] .shake {
		animation: wrong 0.8s ease-in-out 0.9s;
	}
	[data-scene='down'] .pulses {
		display: none;
	}
	@keyframes turn {
		to {
			transform: rotate(360deg);
		}
	}
	@keyframes pulse {
		from {
			stroke-dashoffset: 6;
		}
		to {
			stroke-dashoffset: -100;
		}
	}
	@keyframes wheel-in {
		from {
			transform: rotate(-90deg);
		}
	}
	@keyframes wrong {
		25% {
			transform: rotate(-15deg);
		}
		50% {
			transform: rotate(6deg);
		}
		75% {
			transform: rotate(-3deg);
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.turn,
		.pulse,
		.wheel,
		.shake {
			animation: none !important;
		}
	}
</style>
