import { Loading, Screen } from '@/components/ui';
import { router } from 'expo-router';
import { useEffect } from 'react';

/**
 * Landing route for the Google/Apple redirect. The sign-in screen finishes the exchange and
 * navigates on; this only stops Android showing "unmatched route", and falls back to the start.
 */
export default function AuthCallback() {
  useEffect(() => {
    const t = setTimeout(() => router.replace('/'), 10_000);
    return () => clearTimeout(t);
  }, []);
  return (
    <Screen>
      <Loading />
    </Screen>
  );
}
