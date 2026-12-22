import { Body, Button, FooterNote, Screen, Title } from '@/components/ui';
import { sendEmailCode, verifyEmailCode } from '@/lib/auth';
import { theme } from '@/theme';
import { Redirect, router, Stack, useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { TextInput, View } from 'react-native';

const RESEND_SECONDS = 60;
/** Supabase lets you set the code length from 6 to 10 digits. */
const MIN_CODE = 6;
const MAX_CODE = 10;

export default function OtpScreen() {
  const { email } = useLocalSearchParams<{ email?: string }>();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [wait, setWait] = useState(RESEND_SECONDS);

  useEffect(() => {
    if (wait <= 0) return;
    const t = setTimeout(() => setWait((w) => w - 1), 1000);
    return () => clearTimeout(t);
  }, [wait]);

  if (!email) return <Redirect href="/(onboarding)/email" />;

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const verify = () =>
    run(async () => {
      await verifyEmailCode(email, code);
      router.dismissTo('/');
    });

  const resend = () =>
    run(async () => {
      await sendEmailCode(email);
      setCode('');
      setWait(RESEND_SECONDS);
      setNotice('New code sent. Only the latest one works.');
    });

  return (
    <Screen>
      <Stack.Screen options={{ title: 'Check your email' }} />
      <Title style={{ marginTop: 24 }}>Enter the code</Title>
      <Body style={{ marginTop: 8 }}>We sent it to {email}. Check spam if it's not there in a minute.</Body>
      <TextInput
        value={code}
        onChangeText={(t) => setCode(t.replace(/\D/g, ''))}
        keyboardType="number-pad"
        autoComplete="one-time-code"
        textContentType="oneTimeCode"
        maxLength={MAX_CODE}
        accessibilityLabel="One-time code"
        style={{
          marginTop: 24,
          minHeight: 44,
          borderRadius: 12,
          borderWidth: 1,
          borderColor: theme.borderStrong,
          backgroundColor: theme.surfaceSunken,
          color: theme.text,
          paddingHorizontal: 16,
          fontFamily: theme.font.mono,
          fontSize: 22,
          letterSpacing: 8,
        }}
      />
      {error ? <Body style={{ color: theme.loss, marginTop: 8 }}>{error}</Body> : null}
      {notice ? <Body style={{ color: theme.accent, marginTop: 8 }}>{notice}</Body> : null}
      <View style={{ marginTop: 24, gap: 12 }}>
        <Button
          label={busy ? 'Please wait' : 'Continue'}
          disabled={busy || code.length < MIN_CODE}
          onPress={() => void verify()}
        />
        <Button
          label={wait > 0 ? `Resend code in ${wait}s` : 'Resend code'}
          variant="ghost"
          disabled={busy || wait > 0}
          onPress={() => void resend()}
        />
      </View>
      <FooterNote />
    </Screen>
  );
}
