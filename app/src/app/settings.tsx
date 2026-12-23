import { BookieGrid } from '@/components/BookieGrid';
import { NameForm } from '@/components/NameForm';
import { Body, Button, Screen } from '@/components/ui';
import { apiDelete, apiPatch } from '@/lib/api';
import { useSession } from '@/lib/session';
import { ScrollView, Switch, View } from 'react-native';
import { theme } from '@/theme';
import type { ApiUser, Bookie } from '@codedrop/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { router } from 'expo-router';

export default function Settings() {
  const lowData = useSession((s) => s.lowData);
  const setLowData = useSession((s) => s.setLowData);
  const user = useSession((s) => s.user);
  const qc = useQueryClient();
  const unblock = useMutation({
    mutationFn: () => apiDelete('/me/blocks'),
    onSuccess: () => {
      for (const key of ['rooms', 'room-messages']) void qc.invalidateQueries({ queryKey: [key] });
    },
  });

  const bookies = useMutation({
    mutationFn: (favouriteBookies: Bookie[]) => apiPatch<ApiUser>('/me', { favouriteBookies }),
    // One at a time, so two quick taps are saved in the order they were made.
    scope: { id: 'bookies' },
    onSuccess: (next) => useSession.getState().setSession({ user: next }),
  });
  const chosen = (bookies.isPending ? bookies.variables : user?.favouriteBookies) as Bookie[] | undefined;

  return (
    <Screen style={{ paddingHorizontal: 0 }}>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingHorizontal: theme.gutter, paddingBottom: 32 }}>
        <Body style={{ marginTop: 8, marginBottom: 6 }}>Your name in chats and challenges</Body>
        <NameForm />
        <Body style={{ marginTop: 20, marginBottom: 8 }}>Bookies you use</Body>
        <BookieGrid value={chosen ?? []} onChange={(next) => bookies.mutate(next)} />
        {bookies.isError ? <Body style={{ color: theme.loss, marginTop: 6 }}>{(bookies.error as Error).message}</Body> : null}
        <Body style={{ marginTop: 20 }}>Unit size: ₦{(user?.unitNaira ?? 1000).toLocaleString('en-NG')}</Body>
        <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 20 }}>
          <Body style={{ flex: 1 }}>Low-data mode (text-only cards)</Body>
          <Switch value={lowData} onValueChange={setLowData} thumbColor={theme.accent} />
        </View>
        <Body muted style={{ marginTop: 24 }}>Language: English. Pidgin is planned.</Body>
        <View style={{ marginTop: 32, gap: 10 }}>
          <Button
            label={unblock.isSuccess ? 'Everyone unblocked' : 'Unblock everyone'}
            variant="outline"
            disabled={unblock.isPending || unblock.isSuccess}
            onPress={() => unblock.mutate()}
          />
          {unblock.isError ? <Body style={{ color: theme.loss }}>{(unblock.error as Error).message}</Body> : null}
          <Button label="Delete account" variant="outline" onPress={() => router.push('/delete-account')} />
        </View>
      </ScrollView>
    </Screen>
  );
}
