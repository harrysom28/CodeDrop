import { BookieGrid } from '@/components/BookieGrid';
import { Body, Button, FooterNote, Screen, Tick, Title } from '@/components/ui';
import { apiPost } from '@/lib/api';
import { track } from '@/lib/analytics';
import { signOut } from '@/lib/auth';
import { useSession } from '@/lib/session';
import { usePoints } from '@/lib/matches';
import { theme } from '@/theme';
import type { ApiUser, Bookie } from '@codedrop/shared';
import { useMutation } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';

/** The only step after signing in: confirm your age and say which bookies you use. */
export default function SetupScreen() {
  // Only true while bets here are in free points, so say it only once that is known.
  const pointsOnly = usePoints().data?.currency === 'points';
  const [over18, setOver18] = useState(false);
  const [bookies, setBookies] = useState<Bookie[]>(['sportybet']);
  const email = useSession((s) => s.user?.email);
  const save = useMutation({
    mutationFn: () => apiPost<ApiUser>('/me/onboarding', { over18Confirmed: over18, favouriteBookies: bookies }),
    onSuccess: (user) => {
      useSession.getState().setSession({ user });
      track('onboarding_completed');
      router.replace('/(tabs)');
    },
  });

  return (
    <Screen style={{ paddingHorizontal: 0 }}>
      <ScrollView contentContainerStyle={{ paddingHorizontal: theme.gutter, paddingBottom: 32 }}>
        <Title style={{ marginTop: 24 }}>Which bookies do you use?</Title>
        <Body style={{ marginTop: 8, marginBottom: 20 }}>
          {pointsOnly ? 'We never take a stake — you' : 'You'} copy codes into them yourself. You can change these in Settings.
        </Body>
        <BookieGrid value={bookies} onChange={setBookies} />
        <Pressable
          accessibilityRole="checkbox"
          accessibilityState={{ checked: over18 }}
          onPress={() => setOver18((v) => !v)}
          style={{
            marginTop: 24,
            minHeight: 56,
            borderRadius: 12,
            borderWidth: 1,
            borderColor: over18 ? theme.accentBorder : theme.borderStrong,
            backgroundColor: over18 ? theme.accentSurface : theme.surface,
            paddingHorizontal: 14,
            flexDirection: 'row',
            alignItems: 'center',
            gap: 12,
          }}
        >
          <Tick on={over18} />
          <Text style={{ flex: 1, fontFamily: theme.font.uiMed, color: theme.text }}>I confirm I am 18 or older</Text>
        </Pressable>
        {save.isError ? (
          <Body accessibilityRole="alert" style={{ color: theme.loss, marginTop: 12 }}>
            {(save.error as Error).message}
          </Body>
        ) : null}
        <View style={{ marginTop: 16, gap: 4 }}>
          <Button
            label={save.isPending ? 'Saving' : over18 ? 'Show my feed' : 'Confirm your age to continue'}
            disabled={!over18 || save.isPending || save.isSuccess}
            onPress={() => save.mutate()}
          />
          <Button
            label={email ? `Not ${email}?` : 'Use a different email'}
            variant="ghost"
            disabled={save.isPending || save.isSuccess}
            onPress={() => void signOut().then(() => router.replace('/(onboarding)/email'))}
          />
        </View>
        <FooterNote />
      </ScrollView>
    </Screen>
  );
}
