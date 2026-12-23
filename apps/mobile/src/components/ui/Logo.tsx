import Svg, { Circle, G, Path, Polygon } from 'react-native-svg';

const DOTS: [number, number][] = [
	[50, 56],
	[72, 56],
	[28, 56],
	[61, 36.95],
	[39, 36.95],
	[39, 75.05],
	[61, 75.05],
];

/// The WireVault logo of M-Verbinden (also assets/logo.svg), decorative.
export function Logo({ size }: { size: number }) {
	return (
		<Svg
			width={size}
			height={size}
			viewBox="-6 0 112 112"
			accessibilityElementsHidden
			importantForAccessibility="no-hide-descendants"
		>
			<Polygon
				points="50,6 93.3,31 93.3,81 50,106 6.7,81 6.7,31"
				fill="#0B0E14"
				stroke="#1A1F2A"
				strokeWidth={8}
				strokeLinejoin="round"
			/>
			<G
				fill="none"
				stroke="#E33BFF"
				strokeWidth={6}
				strokeLinecap="round"
				strokeLinejoin="round"
			>
				<Polygon points="50,15 85.5,35.5 85.5,76.5 50,97 14.5,76.5 14.5,35.5" />
				<Path d="M37 56 a13 13 0 1 0 26 0 a13 13 0 1 0 -26 0 M63 56 L72 56 M37 56 L28 56 M56.5 44.74 L61 36.95 M43.5 44.74 L39 36.95 M43.5 67.26 L39 75.05 M56.5 67.26 L61 75.05" />
			</G>
			<G fill="#E33BFF">
				{DOTS.map(([cx, cy]) => (
					<Circle key={`${cx},${cy}`} cx={cx} cy={cy} r={5.5} />
				))}
			</G>
		</Svg>
	);
}
