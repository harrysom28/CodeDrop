import { Body, Button, FooterNote, Screen, Title } from '@/components/ui';
import { MAX_CODE, MIN_CODE, readEmailCode, resendWait } from '@/lib/emailCode';
import { useSession } from '@/lib/session';
import { sendEmailCode, verifyEmailCode } from '@/lib/auth';
import { theme } from '@/theme';
import * as Clipboard from 'expo-clipboard';
import { Redirect, router, Stack, useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { TextInput, View } from 'react-native';

export default function OtpScreen() {
  const { email } = useLocalSearchParams<{ email?: string }>();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [wait, setWait] = useState(() => resendWait(useSession.getState().codeSent));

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

  const verify = (value = code) =>
    run(async () => {
      await verifyEmailCode(email, value);
      router.dismissTo('/');
    });

  function change(text: string) {
    const next = text.replace(/\D/g, '');
    // A code that lands all at once was pasted or filled in by the phone, so it's complete.
    const whole = next.length >= MIN_CODE && next.length - code.length >= MIN_CODE - 1;
    setCode(next);
    setError(null);
    if (whole && !busy) void verify(next);
  }

  async function paste() {
    const found = readEmailCode(await Clipboard.getStringAsync().catch(() => ''));
    if (!found) return setError('No code found in what you copied.');
    setCode(found);
    void verify(found);
  }

  const resend = () =>
    run(async () => {
      await sendEmailCode(email);
      setCode('');
      setWait(resendWait(useSession.getState().codeSent));
      setNotice('New code sent. Only the latest one works.');
    });

  return (
    <Screen>
      <Stack.Screen options={{ title: 'Check your email' }} />
      <Title style={{ marginTop: 24 }}>Enter the code</Title>
      <Body style={{ marginTop: 8 }}>We sent it to {email}. Check spam if it's not there in a minute.</Body>
      <View
        style={{
          marginTop: 24,
          flexDirection: 'row',
          alignItems: 'center',
          borderRadius: 12,
          borderWidth: 1,
          borderColor: theme.borderStrong,
          backgroundColor: theme.surfaceSunken,
        }}
      >
        <TextInput
          value={code}
          onChangeText={change}
          autoFocus
          keyboardType="number-pad"
          autoComplete="one-time-code"
          textContentType="oneTimeCode"
          maxLength={MAX_CODE}
          accessibilityLabel="One-time code"
          style={{
            flex: 1,
            minHeight: 60,
            color: theme.text,
            paddingHorizontal: 16,
            fontFamily: theme.font.mono,
            fontSize: 22,
            letterSpacing: 8,
          }}
        />
        {code ? (
          <Button label="Clear" variant="ghost" disabled={busy} onPress={() => { setCode(''); setError(null); }} />
        ) : (
          <Button label="Paste" variant="ghost" disabled={busy} onPress={() => void paste()} />
        )}
      </View>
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
        <Button
          label="Use a different email"
          variant="ghost"
          disabled={busy}
          onPress={() => {
            useSession.getState().setCodeSent(null);
            router.dismissTo('/(onboarding)/email');
          }}
        />
      </View>
      <FooterNote />
    </Screen>
  );
}
