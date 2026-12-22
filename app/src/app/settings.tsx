import { Body, Button, Screen } from '@/components/ui';
import { useSession } from '@/lib/session';
import { Switch, View } from 'react-native';
import { theme } from '@/theme';
import { BOOKIE_LABELS, type Bookie } from '@codedrop/shared';
import { router } from 'expo-router';

const label = (b: string) => BOOKIE_LABELS[b as Bookie] ?? b;

export default function Settings() {
  const lowData = useSession((s) => s.lowData);
  const setLowData = useSession((s) => s.setLowData);
  const user = useSession((s) => s.user);

  return (
    <Screen>
      <Body style={{ marginTop: 8 }}>
        Bookies: {user?.favouriteBookies?.length ? user.favouriteBookies.map(label).join(', ') : user?.mainBookie ? label(user.mainBookie) : '—'}
      </Body>
      <Body>Unit size: ₦{(user?.unitNaira ?? 1000).toLocaleString('en-NG')}</Body>
      <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 20 }}>
        <Body style={{ flex: 1 }}>Low-data mode (text-only cards)</Body>
        <Switch value={lowData} onValueChange={setLowData} thumbColor={theme.accent} />
      </View>
      <Body muted style={{ marginTop: 24 }}>Language: English. Pidgin is planned.</Body>
      <View style={{ marginTop: 32 }}>
        <Button label="Delete account" variant="outline" onPress={() => router.push('/delete-account')} />
      </View>
    </Screen>
  );
}
