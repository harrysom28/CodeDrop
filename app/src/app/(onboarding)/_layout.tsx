import { theme } from '@/theme';
import { Stack } from 'expo-router';

export default function OnboardingLayout() {
  return (
    <Stack
      screenOptions={{
        headerStyle: { backgroundColor: theme.bg },
        headerTintColor: theme.text,
        headerTitleStyle: { fontFamily: theme.font.uiSemi },
        contentStyle: { backgroundColor: theme.bg },
        headerShadowVisible: false,
      }}
    >
      <Stack.Screen name="age" options={{ title: 'Your age' }} />
      <Stack.Screen name="bookie" options={{ title: 'Bookies' }} />
    </Stack>
  );
}
