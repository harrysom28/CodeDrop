import { waitingFor } from '@/lib/emailCode';
import { useSession } from '@/lib/session';
import { Redirect } from 'expo-router';

export default function Index() {
  const user = useSession((s) => s.user);
  const userId = useSession((s) => s.userId);
  const email = useSession((s) => waitingFor(s.codeSent));
  if (!userId && email) return <Redirect href={{ pathname: '/(onboarding)/otp', params: { email } }} />;
  if (!userId) return <Redirect href="/(onboarding)/email" />;
  if (!user?.over18Confirmed) return <Redirect href="/(onboarding)/age" />;
  return <Redirect href="/(tabs)" />;
}
