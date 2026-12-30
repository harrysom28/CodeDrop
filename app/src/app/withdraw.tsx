import { NumberField } from '@/components/Field';
import { Outcome } from '@/components/Points';
import { Sheet, SheetAction } from '@/components/Sheet';
import { Body, Button, Chip, ErrorState, Loading, Mono, Screen } from '@/components/ui';
import { apiGet, apiPost } from '@/lib/api';
import { amount } from '@/lib/matchText';
import { useWallet } from '@/lib/wallet';
import { theme } from '@/theme';
import type { ApiUser } from '@codedrop/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, ScrollView, Text, TextInput, View } from 'react-native';

const MIN = 500;
const naira = (n: number) => amount(n, 'naira');

export default function Withdraw() {
  const me = useQuery({ queryKey: ['me'], queryFn: () => apiGet<ApiUser>('/me') });
  if (me.isLoading) return <Loading />;
  if (!me.data) return <ErrorState message={(me.error as Error).message} onRetry={() => void me.refetch()} />;
  return (
    <Screen style={{ paddingHorizontal: 0 }}>
      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 40, gap: 16 }} keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets>
        {me.data.idVerified ? <BankForm /> : <IdForm />}
      </ScrollView>
    </Screen>
  );
}

function IdForm() {
  const qc = useQueryClient();
  const [idType, setIdType] = useState<'nin' | 'bvn'>('nin');
  const [idNumber, setIdNumber] = useState('');
  const verify = useMutation({
    mutationFn: () => apiPost('/me/id-verify', { idType, idNumber }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['me'] }),
  });
  return (
    <>
      <Body>Before your first withdrawal we check who you are, so your money only ever goes to you.</Body>
      <View style={{ flexDirection: 'row', gap: 6 }}>
        <Chip label="NIN" on={idType === 'nin'} onPress={() => setIdType('nin')} />
        <Chip label="BVN" on={idType === 'bvn'} onPress={() => setIdType('bvn')} />
      </View>
      <NumberField label={`Your ${idType.toUpperCase()}`} value={idNumber} max={11} onChange={setIdNumber} autoComplete="off" />
      <Body muted style={{ fontSize: 13 }}>We keep only the result of the check, not the number.</Body>
      <Button label={verify.isPending ? 'Checking' : 'Verify'} disabled={idNumber.length !== 11 || verify.isPending} onPress={() => verify.mutate()} />
      <Outcome error={verify.error} />
    </>
  );
}

function BankForm() {
  const qc = useQueryClient();
  const wallet = useWallet();
  const banks = useQuery({ queryKey: ['banks'], queryFn: () => apiGet<{ items: Array<{ name: string; code: string }> }>('/me/wallet/banks'), staleTime: Infinity });
  const [choosing, setChoosing] = useState(false);
  const [search, setSearch] = useState('');
  const [bank, setBank] = useState<{ name: string; code: string } | null>(null);
  const [number, setNumber] = useState('');
  const [sum, setSum] = useState(0);
  const ready = Boolean(bank && number.length === 10);
  const owner = useQuery({
    queryKey: ['account-name', bank?.code, number],
    queryFn: () => apiPost<{ accountName: string }>('/me/wallet/account-name', { accountNumber: number, bankCode: bank!.code }),
    enabled: ready,
    retry: false,
  });
  const send = useMutation({
    mutationFn: () => apiPost('/me/wallet/withdraw', { amountNaira: sum, accountNumber: number, bankCode: bank!.code }),
    onSettled: () => {
      for (const key of ['wallet', 'points']) void qc.invalidateQueries({ queryKey: [key] });
    },
  });
  const balance = wallet.data?.balanceNaira ?? 0;
  const problem = !sum ? null : sum < MIN ? `The smallest withdrawal is ${naira(MIN)}` : sum > balance ? `You have ${naira(balance)}` : null;

  if (send.isSuccess) {
    return (
      <>
        <Outcome done={`${naira(sum)} is on its way to ${owner.data?.accountName}. We check each withdrawal before it goes to your bank, and you can follow it in your wallet.`} />
        <Button label="Back to wallet" onPress={() => router.back()} />
      </>
    );
  }
  return (
    <>
      <View>
        <Mono style={{ fontSize: 28 }}>{naira(balance)}</Mono>
        <Body muted>In your wallet</Body>
      </View>
      <View style={{ gap: 6 }}>
        <Text style={{ color: theme.text, fontFamily: theme.font.uiMed, fontSize: 14 }}>Bank</Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={bank ? `Bank, ${bank.name}` : 'Choose your bank'}
          onPress={() => setChoosing(true)}
          style={{ minHeight: 48, justifyContent: 'center', paddingHorizontal: 14, borderRadius: theme.radius.card, borderWidth: 1, borderColor: theme.borderStrong, backgroundColor: theme.surface }}
        >
          <Text style={{ color: bank ? theme.text : theme.textMuted, fontFamily: theme.font.uiMed, fontSize: 16 }}>{bank?.name ?? 'Choose your bank'}</Text>
        </Pressable>
      </View>
      <NumberField label="Account number" value={number} max={10} onChange={setNumber} />
      {ready ? (
        <Body accessibilityLiveRegion="polite" style={{ color: owner.isError ? theme.warn : theme.text }}>
          {owner.isError ? (owner.error as Error).message : owner.data ? owner.data.accountName : 'Checking the account'}
        </Body>
      ) : null}
      <NumberField label="Amount (₦)" value={sum ? String(sum) : ''} max={7} onChange={(t) => setSum(Number(t))} />
      {problem ? <Body style={{ color: theme.warn }}>{problem}</Body> : null}
      <Button
        label={send.isPending ? 'Sending' : owner.data && sum && !problem ? `Withdraw ${naira(sum)} to ${owner.data.accountName}` : 'Withdraw'}
        disabled={!owner.data || !ready || !sum || Boolean(problem) || send.isPending}
        onPress={() => send.mutate()}
      />
      <Outcome error={send.error ?? (banks.error as Error | null)} />
      <Sheet open={choosing} onClose={() => setChoosing(false)}>
        <TextInput
          accessibilityLabel="Search banks"
          value={search}
          onChangeText={setSearch}
          placeholder="Search banks"
          placeholderTextColor={theme.textMuted}
          style={{ minHeight: 48, color: theme.text, fontFamily: theme.font.ui, fontSize: 16 }}
        />
        {(banks.data?.items ?? []).filter((b) => b.name.toLowerCase().includes(search.trim().toLowerCase())).map((b) => (
          <SheetAction
            key={`${b.code}${b.name}`}
            label={b.name}
            onPress={() => {
              setBank(b);
              setChoosing(false);
            }}
          />
        ))}
      </Sheet>
    </>
  );
}
