import { PlayGate } from '@/components/PlayGate';
import { theme } from '@/theme';
import { startAuthSync } from '@/lib/auth';
import { useSession } from '@/lib/session';
import { focusManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  Archivo_800ExtraBold,
  useFonts as useArchivo,
} from '@expo-google-fonts/archivo';
import {
  IBMPlexSans_400Regular,
  IBMPlexSans_500Medium,
  IBMPlexSans_600SemiBold,
  useFonts as usePlex,
} from '@expo-google-fonts/ibm-plex-sans';
import {
  IBMPlexMono_500Medium,
  IBMPlexMono_600SemiBold,
  useFonts as useMono,
} from '@expo-google-fonts/ibm-plex-mono';
import { Stack } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useState } from 'react';
import { AppState, View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';

SplashScreen.preventAutoHideAsync();

const PAUSED_SCREENS = new Set(['pick/[id]', 'tipster/[id]', 'post', 'room/[id]', 'leaders', 'match/[id]', 'challenge/[id]', 'challenge/new', 'slip']);

export default function RootLayout() {
  const [client] = useState(() => new QueryClient());
  const [a] = useArchivo({ Archivo_800ExtraBold });
  const [p] = usePlex({ IBMPlexSans_400Regular, IBMPlexSans_500Medium, IBMPlexSans_600SemiBold });
  const [m] = useMono({ IBMPlexMono_500Medium, IBMPlexMono_600SemiBold });
  const hydrated = useSession((s) => s.hydrated);
  const signedIn = useSession((s) => Boolean(s.userId));
  const adult = useSession((s) => Boolean(s.userId && s.user?.over18Confirmed));
  const ready = a && p && m && hydrated;

  useEffect(() => {
    if (ready) void SplashScreen.hideAsync();
  }, [ready]);

  useEffect(() => {
    if (hydrated) return startAuthSync();
  }, [hydrated]);

  // Phones have no window focus, so tell queries when the app is open. Play time relies on this.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => focusManager.setFocused(state === 'active'));
    return () => sub.remove();
  }, []);

  if (!ready) return <View style={{ flex: 1, backgroundColor: theme.bg }} />;

  return (
    <GestureHandlerRootView style={{ flex: 1, backgroundColor: theme.bg }}>
      <QueryClientProvider client={client}>
        <StatusBar style="light" />
        {/* Guards apply to deep links too: a blocked screen falls back to index, which picks the next step. */}
        <Stack
          screenLayout={({ children, route }) =>
            PAUSED_SCREENS.has(route.name) ? <PlayGate>{children}</PlayGate> : <>{children}</>
          }
          screenOptions={{
            headerStyle: { backgroundColor: theme.bg },
            headerTintColor: theme.text,
            headerTitleStyle: { fontFamily: theme.font.uiSemi },
            contentStyle: { backgroundColor: theme.bg },
            headerShadowVisible: false,
          }}
        >
          <Stack.Screen name="index" options={{ headerShown: false }} />
          <Stack.Screen name="auth-callback" options={{ headerShown: false }} />
          <Stack.Screen name="(onboarding)" options={{ title: 'Sign in', headerShown: false }} />
          <Stack.Protected guard={signedIn}>
            <Stack.Screen name="delete-account" options={{ title: 'Delete account' }} />
          </Stack.Protected>
          <Stack.Protected guard={adult}>
            <Stack.Screen name="(tabs)" options={{ title: 'CodeDrop', headerShown: false }} />
            <Stack.Screen name="notifications" options={{ title: 'Notifications' }} />
            <Stack.Screen name="post" options={{ title: 'Post a pick' }} />
            <Stack.Screen name="pick/[id]" options={{ title: 'Slip' }} />
            <Stack.Screen name="tipster/[id]" options={{ title: 'Tipster' }} />
            <Stack.Screen name="bets" options={{ title: 'My bets' }} />
            <Stack.Screen name="claim" options={{ title: 'Claim your channel' }} />
            <Stack.Screen name="badge" options={{ title: 'Verification' }} />
            <Stack.Screen name="limits" options={{ title: 'Limits & take a break' }} />
            <Stack.Screen name="settings" options={{ title: 'Settings' }} />
            <Stack.Screen name="leaders" options={{ title: 'Leaders' }} />
            <Stack.Screen name="match/[id]" options={{ title: 'Match' }} />
            <Stack.Screen name="slip" options={{ title: 'Your slip' }} />
            <Stack.Screen name="challenge/new" options={{ title: 'New challenge' }} />
            <Stack.Screen name="challenge/[id]" options={{ title: 'Challenge' }} />
            <Stack.Screen name="wallet" options={{ title: 'Wallet' }} />
            <Stack.Screen name="withdraw" options={{ title: 'Withdraw' }} />
            <Stack.Screen name="plays" options={{ title: 'My plays' }} />
            <Stack.Screen name="room/[id]" options={{ title: 'Chat', headerBackButtonDisplayMode: 'minimal' }} />
            <Stack.Screen name="proof/[id]" options={{ title: 'Proof' }} />
          </Stack.Protected>
        </Stack>
      </QueryClientProvider>
    </GestureHandlerRootView>
  );
}
