import { Body, Button, FooterNote, Screen, Title } from '@/components/ui';
import { OAUTH_LABELS, oauthProviders, sendEmailCode, signInWithProvider, type OAuthProvider } from '@/lib/auth';
import { authMode } from '@/lib/supabase';
import { theme } from '@/theme';
import { router, Stack } from 'expo-router';
import { useState } from 'react';
import { TextInput, View } from 'react-native';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export default function EmailScreen() {
  const [email, setEmail] = useState('');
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
    <Screen>
      <Stack.Screen options={{ title: 'Sign in' }} />
      <Title style={{ marginTop: 24 }}>Your email</Title>
      <Body style={{ marginTop: 8 }}>
        {authMode === 'dev'
          ? 'Dev build: any email signs in, no code needed.'
          : "We'll email you a code. No password to remember."}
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
          marginTop: 24,
          minHeight: 44,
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
      <View style={{ marginTop: 24, gap: 12 }}>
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
    </Screen>
  );
}
