import { Body, Button, FooterNote, Screen, Title } from '@/components/ui';
import { OAUTH_LABELS, oauthProviders, sendEmailCode, signInWithProvider, type OAuthProvider } from '@/lib/auth';
import { waitingFor } from '@/lib/emailCode';
import { useSession } from '@/lib/session';
import { authMode } from '@/lib/supabase';
import { theme } from '@/theme';
import { router, Stack } from 'expo-router';
import { useState } from 'react';
import { ScrollView, TextInput, View } from 'react-native';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export default function EmailScreen() {
  const [email, setEmail] = useState(() => waitingFor(useSession.getState().codeSent) ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const valid = EMAIL_RE.test(email.trim());

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const next = () =>
    run(async () => {
      const out = await sendEmailCode(email);
      if (out === 'signed_in') router.replace('/');
      else router.push({ pathname: '/(onboarding)/otp', params: { email: email.trim().toLowerCase() } });
    });

  const oauth = (provider: OAuthProvider) =>
    run(async () => {
      if (await signInWithProvider(provider)) router.replace('/');
    });

  return (
    <Screen style={{ paddingHorizontal: 0 }}>
      <Stack.Screen options={{ title: 'Sign in' }} />
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingHorizontal: theme.gutter, paddingBottom: 32 }}>
        <Title style={{ marginTop: 24 }}>Booking codes with a record you can check</Title>
        <Body style={{ marginTop: 8 }}>
          See every tipster's real results, copy their codes into your bookie, and talk about the match.
        </Body>
        <Body style={{ marginTop: 24, color: theme.text, fontFamily: theme.font.uiSemi }}>Your email</Body>
        <Body style={{ marginTop: 4 }}>
          {authMode === 'dev'
            ? 'Dev build: any email signs in, no code needed.'
            : "New or coming back, we'll email you a code. No password to remember."}
        </Body>
        <TextInput
          value={email}
          onChangeText={setEmail}
          keyboardType="email-address"
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="email"
          textContentType="emailAddress"
          returnKeyType="send"
          onSubmitEditing={() => {
            if (valid && !busy) void next();
          }}
          placeholder="you@example.com"
          placeholderTextColor={theme.textMuted}
          accessibilityLabel="Email address"
          style={{
            marginTop: 12,
            minHeight: 52,
            borderRadius: 12,
            borderWidth: 1,
            borderColor: theme.borderStrong,
            backgroundColor: theme.surfaceSunken,
            color: theme.text,
            paddingHorizontal: 16,
            fontFamily: theme.font.ui,
            fontSize: 16,
          }}
        />
        {error ? <Body style={{ color: theme.loss, marginTop: 8 }}>{error}</Body> : null}
        <View style={{ marginTop: 16, gap: 12 }}>
          <Button
            label={busy ? 'Please wait' : authMode === 'dev' ? 'Continue' : 'Email me a code'}
            disabled={busy || !valid}
            onPress={() => void next()}
          />
          {oauthProviders.map((p) => (
            <Button key={p} label={OAUTH_LABELS[p]} variant="outline" disabled={busy} onPress={() => void oauth(p)} />
          ))}
        </View>
        <FooterNote />
      </ScrollView>
    </Screen>
  );
}
