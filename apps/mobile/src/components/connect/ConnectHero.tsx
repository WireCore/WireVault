import { Text } from '@wirecore/wirelayer-native';
import { View } from 'react-native';
import Svg, {
	Circle,
	Defs,
	G,
	LinearGradient,
	Path,
	Rect,
	Stop,
} from 'react-native-svg';
import { t } from '../../i18n';
import { Logo } from '../ui/Logo';

// The art of M-Verbinden: wires into a dial with the logo in its middle,
// dark in both modes. Still: the board's animations (pulses along the
// wires, the slowly turning dial) are not drawn.

const WIRES =
	'M-1000 -512H-590L-182 -104H-60M-1000 -402H-526L-202 -78H-60M-1000 -256H-426L-222 -52H-60M-1000 -146H-362L-242 -26H-60M-1000 0H-60M-1000 146H-362L-242 26H-60M-1000 256H-426L-222 52H-60M-1000 402H-526L-202 78H-60M-1000 512H-590L-182 104H-60M1000 -512H590L182 -104H60M1000 -402H526L202 -78H60M1000 -256H426L222 -52H60M1000 -146H362L242 -26H60M1000 0H60M1000 146H362L242 26H60M1000 256H426L222 52H60M1000 402H526L202 78H60M1000 512H590L182 104H60M-52 -900V-60M0 -900V-60M52 -900V-60M-52 900V60M0 900V60M52 900V60';

/// `count` ticks around (500, 500) from `inner` (every `every`th from
/// `long`) to `outer`; equal to the board's paths.
function ticks(
	count: number,
	every: number,
	long: number,
	inner: number,
	outer: number
) {
	const p = (v: number) => v.toFixed(1);
	return Array.from({ length: count }, (_, i) => {
		const a = (i * 2 * Math.PI) / count;
		const [c, s] = [Math.cos(a), Math.sin(a)];
		const r = i % every ? inner : long;
		return `M${p(500 + r * c)} ${p(500 + r * s)}L${p(500 + outer * c)} ${p(500 + outer * s)}`;
	}).join('');
}
const OUTER_TICKS = ticks(100, 10, 432, 446, 464);
const INNER_TICKS = ticks(48, 4, 358, 372, 386);
// Six arms between radius 190 and 312.
const ARMS = Array.from({ length: 6 }, (_, i) => {
	const a = (i * Math.PI) / 3;
	return [
		500 + 190 * Math.cos(a),
		500 + 190 * Math.sin(a),
		500 + 312 * Math.cos(a),
		500 + 312 * Math.sin(a),
	];
});

/// `tagline`: only M-Verbinden has it (not its error state, not M-Entsperren).
export function ConnectHero({ tagline = true }: { tagline?: boolean }) {
	return (
		<View
			className="flex-1 overflow-hidden"
			style={{ marginBottom: -24 }}
			accessibilityElementsHidden
			importantForAccessibility="no-hide-descendants"
		>
			<Svg
				width={1240}
				height={1240}
				viewBox="-1000 -1000 2000 2000"
				style={{
					position: 'absolute',
					left: '50%',
					top: '43%',
					marginLeft: -620,
					marginTop: -620,
				}}
			>
				<Path
					d={WIRES}
					stroke="#263044"
					strokeWidth={3}
					fill="none"
					strokeLinecap="round"
					strokeLinejoin="round"
				/>
			</Svg>
			<Svg
				width={300}
				height={300}
				viewBox="0 0 1000 1000"
				style={{
					position: 'absolute',
					left: '50%',
					top: '43%',
					marginLeft: -150,
					marginTop: -150,
				}}
			>
				<Circle
					cx={500}
					cy={500}
					r={478}
					fill="#10141D"
					stroke="#1D2430"
					strokeWidth={3}
				/>
				<Path
					d={OUTER_TICKS}
					stroke="#56617A"
					strokeWidth={3}
					strokeLinecap="round"
				/>
				<Path
					d="M500 36L500 76"
					stroke="#E33BFF"
					strokeWidth={7}
					strokeLinecap="round"
				/>
				<Circle
					cx={500}
					cy={500}
					r={404}
					fill="#141925"
					stroke="#262F3E"
					strokeWidth={3}
				/>
				<Path
					d={INNER_TICKS}
					stroke="#3A4457"
					strokeWidth={3}
					strokeLinecap="round"
				/>
				<G>
					{ARMS.map(([x1, y1, x2, y2]) => (
						<G key={`${x2},${y2}`}>
							<Path
								d={`M${x1} ${y1}L${x2} ${y2}`}
								stroke="#343D4E"
								strokeWidth={26}
								strokeLinecap="round"
							/>
							<Circle cx={x2} cy={y2} r={27} fill="#343D4E" />
							<Circle cx={x2} cy={y2} r={10} fill="#0B0E14" />
						</G>
					))}
				</G>
				<Circle
					cx={500}
					cy={500}
					r={204}
					fill="none"
					stroke="#343D4E"
					strokeWidth={26}
				/>
				<Circle
					cx={500}
					cy={500}
					r={176}
					fill="#0B0E14"
					stroke="#262F3E"
					strokeWidth={3}
				/>
			</Svg>
			<View
				className="absolute inset-x-0 items-center"
				style={{ top: '43%', marginTop: -39 }}
			>
				<Logo size={78} />
			</View>
			<Svg
				width="100%"
				height={190}
				style={{ position: 'absolute', bottom: 0 }}
			>
				<Defs>
					<LinearGradient id="fade" x1="0" y1="0" x2="0" y2="1">
						<Stop offset="0" stopColor="#0B0E14" stopOpacity={0} />
						<Stop offset="0.45" stopColor="#0B0E14" />
					</LinearGradient>
				</Defs>
				<Rect width="100%" height="100%" fill="url(#fade)" />
			</Svg>
			{tagline && (
				<Text
					className="absolute inset-x-6 bottom-12 text-center font-sans-semibold text-[26px] leading-[30px] tracking-[-1.04px]"
					style={{ color: '#F4F4F4' }}
				>
					{t('connect.tagline')}
				</Text>
			)}
		</View>
	);
}
