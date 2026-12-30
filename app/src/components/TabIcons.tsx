import { theme } from '@/theme';
import Svg, { Circle, Path, Rect } from 'react-native-svg';

const SIZE = 24;

export function TabIcon({
  name,
  focused,
}: {
  name: 'feed' | 'rooms' | 'play' | 'convert' | 'me';
  focused: boolean;
}) {
  const c = focused ? theme.accent : theme.textMuted;
  const props = { width: SIZE, height: SIZE, viewBox: '0 0 24 24', fill: 'none' as const };
  const stroke = { stroke: c, strokeWidth: 1.8, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };

  if (name === 'feed') {
    return (
      <Svg {...props} accessibilityLabel="Feed">
        <Rect x="4" y="4" width="16" height="16" rx="2.5" {...stroke} />
        <Path d="M8 9h8M8 12.5h8M8 16h5" {...stroke} />
      </Svg>
    );
  }
  if (name === 'rooms') {
    return (
      <Svg {...props} accessibilityLabel="Rooms">
        <Path d="M5 16.5V8.5A2.5 2.5 0 0 1 7.5 6h9A2.5 2.5 0 0 1 19 8.5v5A2.5 2.5 0 0 1 16.5 16H9l-4 3v-2.5Z" {...stroke} />
      </Svg>
    );
  }
  if (name === 'play') {
    return (
      <Svg {...props} accessibilityLabel="Play">
        <Circle cx="12" cy="12" r="8" {...stroke} />
        <Path d="m12 8.8 3.1 2.2-1.2 3.6h-3.8L8.9 11 12 8.8ZM12 8.8V4M15.1 11l4.5-1.5M13.9 14.6l2.8 3.9M10.1 14.6l-2.8 3.9M8.9 11 4.4 9.5" {...stroke} />
      </Svg>
    );
  }
  if (name === 'convert') {
    return (
      <Svg {...props} accessibilityLabel="Convert">
        <Path d="M7 8h11l-3-3M17 16H6l3 3" {...stroke} />
      </Svg>
    );
  }
  return (
    <Svg {...props} accessibilityLabel="Me">
      <Circle cx="12" cy="9" r="3.2" {...stroke} />
      <Path d="M6.5 19c.8-3 3-4.5 5.5-4.5s4.7 1.5 5.5 4.5" {...stroke} />
    </Svg>
  );
}
