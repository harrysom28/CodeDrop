import { Body, Button } from '@/components/ui';
import { apiPatch } from '@/lib/api';
import { useSession } from '@/lib/session';
import { theme } from '@/theme';
import type { ApiUser } from '@codedrop/shared';
import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { TextInput, View } from 'react-native';

/** Choose or change the name other people see. */
export function NameForm({ label = 'Save', onDone }: { label?: string; onDone?: () => void }) {
  const current = useSession((s) => s.user?.handle ?? '');
  const [name, setName] = useState(current);
  const clean = name.trim().toLowerCase().replace(/^@/, '');
  const save = useMutation({
    mutationFn: () => apiPatch<ApiUser>('/me', { handle: clean }),
    onSuccess: (user) => {
      useSession.getState().setSession({ user });
      onDone?.();
    },
  });
  const ok = /^[a-z0-9_]{3,20}$/.test(clean) && clean !== current;
  return (
    <View>
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <TextInput
          accessibilityLabel="Your name"
          value={name}
          onChangeText={(v) => {
            setName(v);
            save.reset();
          }}
          placeholder="e.g. ada_lagos"
          placeholderTextColor={theme.textMuted}
          autoCapitalize="none"
          autoCorrect={false}
          maxLength={21}
          style={{
            flex: 1,
            minHeight: theme.tap,
            borderRadius: theme.radius.card,
            borderWidth: 1,
            borderColor: theme.borderStrong,
            backgroundColor: theme.surfaceSunken,
            color: theme.text,
            fontFamily: theme.font.ui,
            fontSize: 15,
            paddingHorizontal: 12,
          }}
        />
        <Button label={save.isPending ? 'Saving' : label} disabled={!ok || save.isPending} onPress={() => save.mutate()} />
      </View>
      <Body muted={!save.isError} style={{ fontSize: 13, marginTop: 6, ...(save.isError ? { color: theme.loss } : {}) }}>
        {save.isError ? (save.error as Error).message : save.isSuccess ? 'Saved.' : '3 to 20 letters, numbers or underscores.'}
      </Body>
    </View>
  );
}
