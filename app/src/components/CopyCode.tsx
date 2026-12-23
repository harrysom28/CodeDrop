import { Body, TextLink } from '@/components/ui';
import { copyCode, openBookie } from '@/lib/copy';
import { useSession } from '@/lib/session';
import { theme } from '@/theme';
import { BOOKIE_LABELS, type Bookie } from '@codedrop/shared';
import { useState, type ReactNode } from 'react';
import { Pressable, Share, Text, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';

/**
 * The app's main action: one tap records the copy, puts the code on the clipboard and opens the
 * bookie. Tapping again only re-copies and reopens, so it is never counted twice.
 */
export function CopyCode({
  id,
  kind,
  code,
  bookie,
  record,
  note,
}: {
  id: string;
  kind: 'pick' | 'spotted';
  code: string;
  bookie: Bookie;
  record: () => Promise<unknown>;
  /** Shown once copied, e.g. that a bet was tracked too. */
  note?: ReactNode;
}) {
  const [state, setState] = useState<'idle' | 'busy' | 'copied'>('idle');
  const [error, setError] = useState<string | null>(null);
  const mine = useSession((s) => s.user?.favouriteBookies) as Bookie[] | undefined;
  const label = BOOKIE_LABELS[bookie];
  const other = mine?.length && !mine.includes(bookie) ? mine[0] : undefined;

  async function press() {
    setError(null);
    const first = state !== 'copied';
    try {
      if (first) {
        setState('busy');
        await record();
      }
      await copyCode(code, { id, kind, bookie });
      setState('copied');
    } catch (e) {
      setState(first ? 'idle' : 'copied');
      setError((e as Error).message);
      return;
    }
    await openBookie(bookie, code).catch(() => setError(`Couldn't open ${label}. Your code is copied.`));
  }

  return (
    <View>
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Copy code ${code} and open ${label}`}
          disabled={state === 'busy'}
          onPress={() => void press()}
          style={({ pressed }) => ({
            flex: 1,
            minHeight: 48,
            flexDirection: 'row',
            alignItems: 'center',
            gap: 8,
            paddingLeft: 14,
            paddingRight: 8,
            borderRadius: theme.radius.card,
            backgroundColor: theme.accent,
            opacity: pressed || state === 'busy' ? 0.75 : 1,
          })}
        >
          <Text numberOfLines={1} adjustsFontSizeToFit style={{ flex: 1, color: theme.accentOn, fontFamily: theme.font.uiSemi, fontSize: 16 }}>
            {state === 'copied' ? `Open ${label} again` : `Copy & open ${label}`}
          </Text>
          <View style={{ backgroundColor: theme.accentOn, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 7 }}>
            <Text style={{ color: theme.accent, fontFamily: theme.font.monoSemi, fontSize: 14 }}>{code}</Text>
          </View>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Share code"
          onPress={() => void Share.share({ message: `${label} code: ${code}` })}
          style={{
            width: 48,
            minHeight: 48,
            alignItems: 'center',
            justifyContent: 'center',
            borderRadius: theme.radius.card,
            borderWidth: 1,
            borderColor: theme.borderStrong,
          }}
        >
          <Svg width={20} height={20} viewBox="0 0 20 20" fill="none">
            <Path
              d="M10 12.5V3m0 0L6.5 6.5M10 3l3.5 3.5M4 10.5V15a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2v-4.5"
              stroke={theme.text}
              strokeWidth={1.7}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </Svg>
        </Pressable>
      </View>
      {state === 'copied' ? (
        <Body accessibilityLiveRegion="polite" style={{ marginTop: 8, color: theme.accent }}>
          {code} copied. {bookie === 'sportybet' ? "Paste it if the slip doesn't load." : `Paste it in ${label}.`} {note}
        </Body>
      ) : null}
      {error ? <Body accessibilityRole="alert" style={{ marginTop: 8, color: theme.loss }}>{error}</Body> : null}
      {other ? (
        <View style={{ marginTop: 4, marginBottom: -10, minHeight: theme.tap, justifyContent: 'center', alignSelf: 'flex-start' }}>
          <TextLink href={`/convert?code=${encodeURIComponent(code)}&from=${bookie}`}>{`Use it on ${BOOKIE_LABELS[other]} instead`}</TextLink>
        </View>
      ) : null}
    </View>
  );
}
