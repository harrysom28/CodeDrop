import { Body, Button, Screen, Title } from '@/components/ui';
import { usePlayStatus } from '@/lib/play';
import { router } from 'expo-router';
import type { ReactNode } from 'react';
import { View } from 'react-native';

/** Replaces betting screens during a break or once today's time is used up. The server refuses them too. */
export function PlayGate({ children }: { children: ReactNode }) {
  const blocked = usePlayStatus().data?.blocked;
  if (!blocked) return <>{children}</>;
  const until = new Date(blocked.until).toLocaleString('en-NG', { dateStyle: 'medium', timeStyle: 'short' });
  return (
    <Screen style={{ justifyContent: 'center' }}>
      <Title style={{ fontSize: 22 }}>
        {blocked.reason === 'on_break' ? "You're taking a break" : "That's your time for today"}
      </Title>
      <Body style={{ marginTop: 8 }}>
        The feed, rooms and copying are paused until {until}. You can still see your bets and settings.
      </Body>
      <View style={{ marginTop: 24, gap: 8 }}>
        <Button label="My bets" onPress={() => router.push('/bets')} />
        <Button label="My limits" variant="outline" onPress={() => router.push('/limits')} />
      </View>
    </Screen>
  );
}
