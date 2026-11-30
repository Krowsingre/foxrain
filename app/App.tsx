import { useCallback, useEffect, useState } from 'react';
import { StatusBar } from 'expo-status-bar';
import {
  ActivityIndicator, Alert, AppState, FlatList, Pressable, SafeAreaView,
  StyleSheet, Text, TextInput, View, useColorScheme,
} from 'react-native';
import * as LocalAuthentication from 'expo-local-authentication';
import { getAppToken, setAppToken } from './src/api';
import { linkBank, syncAll } from './src/bank';
import { recentTransactions, TxnRow } from './src/db';

export default function App() {
  const [unlocked, setUnlocked] = useState(false);
  const dark = useColorScheme() === 'dark';
  const c = dark ? colors.dark : colors.light;

  const unlock = useCallback(async () => {
    const r = await LocalAuthentication.authenticateAsync({ promptMessage: 'Unlock Foxrain' });
    setUnlocked(r.success);
  }, []);

  // Lock again whenever the app goes to the background.
  useEffect(() => {
    unlock();
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'background') setUnlocked(false);
    });
    return () => sub.remove();
  }, [unlock]);

  return (
    <SafeAreaView style={[styles.fill, { backgroundColor: c.bg }]}>
      <StatusBar style="auto" />
      {unlocked ? (
        <Home c={c} />
      ) : (
        <View style={styles.center}>
          <Text style={[styles.title, { color: c.text }]}>Foxrain</Text>
          <Pressable style={[styles.button, { backgroundColor: c.accent }]} onPress={unlock}>
            <Text style={styles.buttonText}>Unlock</Text>
          </Pressable>
        </View>
      )}
    </SafeAreaView>
  );
}

function Home({ c }: { c: Palette }) {
  const [rows, setRows] = useState<TxnRow[]>([]);
  const [busy, setBusy] = useState(false);
  const [hasToken, setHasToken] = useState<boolean | null>(null);
  const [tokenInput, setTokenInput] = useState('');

  const reload = useCallback(async () => setRows(await recentTransactions()), []);

  useEffect(() => {
    getAppToken().then((t) => setHasToken(!!t));
    reload();
  }, [reload]);

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
      await reload();
    } catch (e) {
      Alert.alert('Something went wrong', e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  if (hasToken === false) {
    return (
      <View style={styles.pad}>
        <Text style={[styles.title, { color: c.text }]}>Connect to your server</Text>
        <Text style={{ color: c.muted, marginBottom: 12 }}>
          Paste the app token you set on your Foxrain server.
        </Text>
        <TextInput
          style={[styles.input, { color: c.text, borderColor: c.border }]}
          value={tokenInput}
          onChangeText={setTokenInput}
          autoCapitalize="none"
          autoCorrect={false}
          secureTextEntry
          placeholder="App token"
          placeholderTextColor={c.muted}
        />
        <Pressable
          style={[styles.button, { backgroundColor: c.accent }]}
          onPress={async () => {
            if (!tokenInput.trim()) return;
            await setAppToken(tokenInput);
            setHasToken(true);
          }}>
          <Text style={styles.buttonText}>Save</Text>
        </Pressable>
      </View>
    );
  }

  return (
    <View style={styles.fill}>
      <View style={[styles.pad, styles.row]}>
        <Pressable style={[styles.button, { backgroundColor: c.accent }]} onPress={() => run(linkBank)}>
          <Text style={styles.buttonText}>Link bank</Text>
        </Pressable>
        <Pressable style={[styles.button, { backgroundColor: c.accent }]} onPress={() => run(syncAll)}>
          <Text style={styles.buttonText}>Sync</Text>
        </Pressable>
        {busy && <ActivityIndicator />}
      </View>
      <FlatList
        data={rows}
        keyExtractor={(r) => r.transaction_id}
        ListEmptyComponent={
          <Text style={[styles.pad, { color: c.muted }]}>No transactions yet. Link a bank to start.</Text>
        }
        renderItem={({ item }) => (
          <View style={[styles.txn, { borderColor: c.border }]}>
            <View style={styles.fill}>
              <Text style={{ color: c.text }} numberOfLines={1}>
                {item.merchant ?? item.description}
                {item.pending ? '  (pending)' : ''}
              </Text>
              <Text style={{ color: c.muted, fontSize: 12 }}>
                {item.date} · {item.account_name}
              </Text>
            </View>
            <Text style={{ color: item.amount_cents < 0 ? c.income : c.text }}>
              {formatMoney(-item.amount_cents)}
            </Text>
          </View>
        )}
      />
    </View>
  );
}

// Plaid amounts are positive for money out; show money in as positive.
function formatMoney(cents: number) {
  const sign = cents < 0 ? '-' : '+';
  return `${sign}$${(Math.abs(cents) / 100).toFixed(2)}`;
}

type Palette = typeof colors.light;
const colors = {
  light: { bg: '#ffffff', text: '#1b1b1f', muted: '#6b6b76', border: '#e4e4ea', accent: '#d9541e', income: '#1f8a4c' },
  dark: { bg: '#121214', text: '#f2f2f5', muted: '#9a9aa6', border: '#2a2a30', accent: '#e8693a', income: '#4cc07f' },
};

const styles = StyleSheet.create({
  fill: { flex: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 16 },
  pad: { padding: 16 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  title: { fontSize: 24, fontWeight: '600', marginBottom: 8 },
  button: { paddingVertical: 10, paddingHorizontal: 16, borderRadius: 8 },
  buttonText: { color: '#fff', fontWeight: '600' },
  input: { borderWidth: 1, borderRadius: 8, padding: 12, marginBottom: 12 },
  txn: {
    flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth, gap: 12,
  },
});
