import { Body, Mono } from '@/components/ui';
import { betText, type SlipLeg } from '@/lib/slipText';
import { readableOn, teamColor, teamInitials } from '@/lib/teams';
import { theme } from '@/theme';
import { Text, View } from 'react-native';

function Disc({ name, size }: { name: string; size: number }) {
  const bg = teamColor(name);
  return (
    <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: bg, alignItems: 'center', justifyContent: 'center' }}>
      <Text allowFontScaling={false} style={{ color: readableOn(bg), fontFamily: theme.font.uiSemi, fontSize: size * 0.34 }}>
        {teamInitials(name)}
      </Text>
    </View>
  );
}

/** Home above away, in their colours. Decorative: the names are always written beside it. */
export function Teams({ home, away, size = 26 }: { home: string; away: string; size?: number }) {
  return (
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ gap: 3 }}>
      <Disc name={home} size={size} />
      <Disc name={away} size={size} />
    </View>
  );
}

/** One game: the bet first, then the match. `big` is for a slip with a single game. */
export function LegRow({ leg, big, plain, extra }: { leg: SlipLeg; big?: boolean; plain?: boolean; extra?: string }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
      {plain ? null : <Teams home={leg.homeTeam} away={leg.awayTeam} size={big ? 28 : 20} />}
      <View style={{ flex: 1 }}>
        <Text style={{ color: theme.text, fontFamily: theme.font.uiSemi, fontSize: big ? 19 : 15 }}>{leg.label ?? betText(leg)}</Text>
        <Body muted style={{ fontSize: 13 }}>
          {leg.homeTeam} vs {leg.awayTeam}
        </Body>
        {extra ? <Body muted style={{ fontSize: 13 }}>{extra}</Body> : null}
      </View>
      <Mono style={big ? { fontSize: 26 } : { color: theme.textSecondary }}>{leg.odds.toFixed(2)}</Mono>
    </View>
  );
}
