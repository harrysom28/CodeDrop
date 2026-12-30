import { Body, Button, Title } from '@/components/ui';
import { apiPost } from '@/lib/api';
import { useCurrency } from '@/lib/matches';
import { PLAY_STATUS, usePlayStatus, type PlayStatus } from '@/lib/play';
import { theme } from '@/theme';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { TextInput, View } from 'react-native';

const BREAKS = [
  { days: 1, label: '24 hours' },
  { days: 7, label: '7 days' },
  { days: 30, label: '30 days' },
];

const when = (iso: string) => new Date(iso).toLocaleString('en-NG', { dateStyle: 'medium', timeStyle: 'short' });
const naira = (n: number) => `₦${n.toLocaleString('en-NG')}`;

function LimitField({
  first,
  title,
  about,
  label,
  current,
  pending,
  format,
  onSave,
}: {
  first?: boolean;
  title: string;
  about: string;
  label: string;
  current: number | null;
  pending: { value: number | null; at: string } | null;
  format: (n: number) => string;
  onSave: (value: number | null) => Promise<void>;
}) {
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => setText(current === null ? '' : String(current)), [current]);

  async function save() {
    const value = text.trim() === '' ? null : Number(text);
    if (value !== null && !Number.isInteger(value)) {
      setError('Enter a whole number, or leave it empty for no limit.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onSave(value);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <View style={{ marginTop: first ? 0 : 28 }}>
      <Title style={{ fontSize: 18 }}>{title}</Title>
      <Body style={{ marginTop: 4 }}>{about}</Body>
      {pending ? (
        <Body style={{ color: theme.warn, marginTop: 8 }}>
          Changes to {pending.value === null ? 'no limit' : format(pending.value)} on {when(pending.at)}.
        </Body>
      ) : null}
      <TextInput
        value={text}
        onChangeText={setText}
        keyboardType="number-pad"
        placeholder="No limit"
        placeholderTextColor={theme.textMuted}
        accessibilityLabel={label}
        style={{
          marginTop: 12,
          minHeight: theme.tap,
          borderRadius: 12,
          borderWidth: 1,
          borderColor: theme.borderStrong,
          color: theme.text,
          paddingHorizontal: 12,
          fontFamily: theme.font.mono,
          backgroundColor: theme.surfaceSunken,
        }}
      />
      {error ? <Body style={{ color: theme.loss, marginTop: 8 }}>{error}</Body> : null}
      <View style={{ marginTop: 8 }}>
        <Button label={busy ? 'Saving' : 'Save'} variant="outline" accessibilityLabel={`Save ${label}`} disabled={busy} onPress={() => void save()} />
      </View>
    </View>
  );
}

export function PlayLimits() {
  const qc = useQueryClient();
  const status = usePlayStatus();
  const { currency } = useCurrency();
  const [confirming, setConfirming] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const s = status.data;
  if (!s) return status.isError ? <Body style={{ color: theme.loss, marginTop: 24 }}>{(status.error as Error).message}</Body> : null;

  const post = async (path: string, body: unknown) => {
    qc.setQueryData(PLAY_STATUS, await apiPost<PlayStatus>(path, body));
  };

  return (
    <>
      <LimitField
        first
        title="Weekly stake limit"
        about={`${currency === 'naira' ? 'Counts naira you stake here and bets you track.' : 'Counts stakes you track here, not bets you place without tracking.'} ${naira(s.stakedThisWeekNaira)} in the last 7 days.`}
        label="weekly stake limit in naira"
        current={s.weeklyStakeNaira}
        pending={s.pending.weeklyStakeNaira}
        format={naira}
        onSave={(weeklyStakeNaira) => post('/me/play-limits', { weeklyStakeNaira })}
      />
      <LimitField
        title="Daily time limit"
        about={`Minutes a day in the app, 5 or more. ${s.minutesToday} used today. The feed, rooms and copying stop when it runs out.`}
        label="daily time limit in minutes"
        current={s.dailyMinutes}
        pending={s.pending.dailyMinutes}
        format={(n) => `${n} minutes`}
        onSave={(dailyMinutes) => post('/me/play-limits', { dailyMinutes })}
      />
      <View style={{ marginTop: 28 }}>
        <Title style={{ fontSize: 18 }}>Take a break</Title>
        <Body style={{ marginTop: 4 }}>
          Pauses the feed, rooms, copying and tip alerts on all your devices. You can make a break longer but you can't end it early.
        </Body>
        {s.breakUntil ? <Body style={{ color: theme.warn, marginTop: 8 }}>On a break until {when(s.breakUntil)}.</Body> : null}
        <View style={{ marginTop: 12, gap: 8 }}>
          {BREAKS.map((b) => (
            <Button
              key={b.days}
              label={confirming === b.days ? `Tap again to start ${b.label}` : b.label}
              variant={confirming === b.days ? 'primary' : 'outline'}
              onPress={() => {
                if (confirming !== b.days) return setConfirming(b.days);
                setConfirming(null);
                setError(null);
                post('/me/break', { days: b.days }).catch((e: Error) => setError(e.message));
              }}
            />
          ))}
        </View>
        {error ? <Body style={{ color: theme.loss, marginTop: 8 }}>{error}</Body> : null}
      </View>
    </>
  );
}
