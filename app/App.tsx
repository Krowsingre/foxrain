// Foxrain for iPhone. Face ID unlock, then the five-destination app from
// design/approved (Krowsingre Publishing). Books stay encrypted on this device.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { StatusBar } from 'expo-status-bar';
import { ActivityIndicator, Alert, AppState, Pressable, Text, TextInput, View } from 'react-native';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import * as LocalAuthentication from 'expo-local-authentication';
import { expo as appConfig } from './app.json';
import type { AssessmentRow, Category, TxnRow } from '../shared/ledger';
import { errorText, isoDate, monthLabel, periodFor } from '../shared/format';
import type { IconName } from '../shared/format';
import { getAppToken, setAppToken } from './src/api';
import * as SecureStore from 'expo-secure-store';
import type { Profile, ProfileContext } from '../shared/ledger';
import { books, lastLinked, linkBank, onProfileChanged, loadProfile } from './src/bank';
import { Btn, C, Icon, Logo, P, s } from './src/ui';
import {
  AssessmentSheet, BanksPage, JoinProfilesSheet, LedgerPage, PrefsSheet, ProfilesSheet, ReportsPage, ReviewPage, RulesPage, TxnSheet, type Ctx, type LedgerScope, type Page,
} from './src/screens';

export default function App() {
  return (
    <SafeAreaProvider>
      <StatusBar style="dark" />
      <Gate />
    </SafeAreaProvider>
  );
}

function Gate() {
  const [unlocked, setUnlocked] = useState(false);
  const [hasToken, setHasToken] = useState<boolean | null>(null);

  const unlock = useCallback(async () => {
    const r = await LocalAuthentication.authenticateAsync({ promptMessage: 'Unlock Foxrain' });
    setUnlocked(r.success);
  }, []);

  // Lock again whenever the app goes to the background.
  useEffect(() => {
    unlock();
    getAppToken().then((t) => setHasToken(!!t));
    const sub = AppState.addEventListener('change', (st) => {
      if (st === 'background') setUnlocked(false);
    });
    return () => sub.remove();
  }, [unlock]);

  if (!unlocked) {
    return (
      <View style={[s.fill, { alignItems: 'center', justifyContent: 'center', gap: 22 }]}>
        <Logo />
        <Btn kind="primary" label="Unlock" onPress={unlock} style={{ minWidth: 160 }} />
      </View>
    );
  }
  if (hasToken === null) return <View style={s.fill} />;
  if (!hasToken) return <Setup onDone={() => setHasToken(true)} />;
  return <ProfileGate />;
}

const PROFILE_KEY = 'foxrain.profile';

/** P4: the profile this phone last used, or Master, loaded before anything asks the books. */
function ProfileGate() {
  const [state, setState] = useState<{ profile: ProfileContext; profiles: Profile[]; prefs: Record<string, string> } | null>(null);
  const load = useCallback(async (wanted?: number) => {
    const saved = wanted ?? Number(await SecureStore.getItemAsync(PROFILE_KEY));
    const profile = await loadProfile(Number.isFinite(saved) ? saved : null);
    await SecureStore.setItemAsync(PROFILE_KEY, String(profile.profile_id));
    const [profiles, prefs] = await Promise.all([books.profiles(), books.profilePrefs(profile.profile_id)]);
    setState({ profile, profiles, prefs });
  }, []);
  useEffect(() => {
    load().catch((e) => Alert.alert('Something went wrong', errorText(e)));
    return onProfileChanged(() => { load().catch(() => undefined); });
  }, [load]);
  if (!state) return <View style={s.fill} />;
  return <Shell key={`${state.profile.profile_id}:${state.profile.version}`} {...state} reload={load} />;
}

function Setup({ onDone }: { onDone: () => void }) {
  const [token, setToken] = useState('');
  const insets = useSafeAreaInsets();
  return (
    <View style={[s.fill, { paddingTop: insets.top + 40, paddingHorizontal: 22, gap: 14 }]}>
      <Logo />
      <Text style={[s.h1, { marginTop: 10 }]}>Connect to your server</Text>
      <P quiet>Paste the app token you set on your Foxrain server.</P>
      <TextInput style={s.input} value={token} onChangeText={setToken} autoCapitalize="none" autoCorrect={false} secureTextEntry
        placeholder="App token" placeholderTextColor={C.muted} accessibilityLabel="App token" />
      <Btn kind="primary" label="Save" disabled={!token.trim()} onPress={async () => { await setAppToken(token); onDone(); }} />
    </View>
  );
}

const NAV: { id: Page; label: string; icon: IconName }[] = [
  { id: 'ledger', label: 'Ledger', icon: 'ledger' },
  { id: 'review', label: 'Review', icon: 'review' },
  { id: 'reports', label: 'Reports', icon: 'reports' },
  { id: 'rules', label: 'Rules', icon: 'rules' },
  { id: 'banks', label: 'Banks', icon: 'banks' },
];

type Toast = { text: string; undo?: () => Promise<void> };

function Shell({ profile, profiles, prefs: profilePrefs, reload }: {
  profile: ProfileContext; profiles: Profile[]; prefs: Record<string, string>; reload: (id?: number) => Promise<void>;
}) {
  const insets = useSafeAreaInsets();
  const [switching, setSwitching] = useState(false);
  const [joining, setJoining] = useState<typeof lastLinked | null>(null);
  const [page, setPage] = useState<Page>('ledger');
  const [scope, setScope] = useState<LedgerScope>({});
  const [periodId, setPeriodId] = useState(() => (profilePrefs.period && profilePrefs.period !== 'latest' ? profilePrefs.period : isoDate(new Date()).slice(0, 7)));
  const [months, setMonths] = useState<string[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [review, setReview] = useState<Ctx['review']>({ uncategorized: 0, duplicates: 0, decision: 0, transfers: 0, refunds: 0, currency: 0, type: 0, scope: 0, incoming: 0, total: 0 });
  const [assessment, setAssessment] = useState<AssessmentRow[]>([]);
  useEffect(() => { books.currencyAssessment().then(setAssessment).catch(() => setAssessment([])); }, []);
  const [lastSync, setLastSync] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const [busy, setBusy] = useState('');
  const [toast, setToast] = useState<Toast | null>(null);
  const [openRow, setOpenRow] = useState<TxnRow | null>(null);
  const [prefs, setPrefs] = useState(false);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const period = useMemo(() => periodFor(periodId), [periodId]);

  const showToast = useCallback((t: Toast | string) => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
    const v = typeof t === 'string' ? { text: t } : t;
    setToast(v);
    toastTimer.current = setTimeout(() => setToast(null), v.undo ? 6000 : 3500);
  }, []);

  const refresh = useCallback(async () => {
    const [m, c, r, l] = await Promise.all([books.months(), books.categories(), books.reviewCounts(period.from, period.to), books.lastSynced()]);
    setMonths(m);
    setCategories(c);
    setReview(r);
    setLastSync(l);
    setVersion((v) => v + 1);
  }, [period.from, period.to]);

  useEffect(() => { refresh().catch((e) => showToast(errorText(e))); }, [refresh, showToast]);

  const run = useCallback(async (label: string, fn: () => Promise<void>) => {
    setBusy(label || 'Working');
    try {
      await fn();
      await refresh();
    } catch (e) {
      Alert.alert('Something went wrong', errorText(e));
    } finally {
      setBusy('');
    }
  }, [refresh]);

  const sync = useCallback(() => run('Syncing', async () => {
    const r = await books.syncAll();
    if (r.failed.length) showToast(`${r.failed.map((f) => f.institution_name ?? 'A bank').join(', ')} failed to sync. See Banks.`);
    else showToast(r.changes ? `${r.changes} new or changed` : 'Up to date');
  }), [run, showToast]);

  const link = useCallback(() => run('Linking', async () => {
    if (await linkBank()) {
      showToast('Bank linked');
      if (profiles.some((p) => p.kind === 'custom' && p.status === 'active') && lastLinked.length) setJoining(lastLinked);
    }
  }), [run, showToast, profiles]);

  const periodIds = useMemo(() => {
    const ids = months.includes(periodId) || !/^\d{4}-\d{2}$/.test(periodId) ? months : [periodId, ...months];
    return [
      ...ids.map((m) => ({ id: m, label: monthLabel(m) })),
      { id: 'this-year', label: 'This year' },
      { id: 'last-year', label: 'Last year' },
      { id: 'all', label: 'All time' },
    ];
  }, [months, periodId]);

  const ctx: Ctx = {
    profile, profiles, prefs: profilePrefs, reloadProfile: () => reload(profile.profile_id), switchProfile: (id: number) => { reload(id); },
    period, periodIds, setPeriod: setPeriodId, categories, version, review, lastSync, refresh,
    toast: showToast, open: setOpenRow, scope, setScope,
    go: (p, sc) => { if (sc) setScope(sc); setPage(p); },
    busy, run, sync, linkBank: link,
  };

  const Screen = { ledger: LedgerPage, review: ReviewPage, reports: ReportsPage, rules: RulesPage, banks: BanksPage }[page];
  const appVersion = appConfig.version;

  return (
    <View style={[s.fill, { paddingTop: insets.top }]}>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 19, paddingTop: 8 }}>
        <Logo />
        <Pressable accessibilityRole="button" accessibilityLabel={`Profile: ${profile.name}. Change profile`} onPress={() => setSwitching(true)}
          style={{ flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44, paddingHorizontal: 10, borderRadius: 10, borderWidth: 1, borderColor: profilePrefs.color ?? C.line }}>
          <Text style={{ fontSize: 14, fontWeight: '600', color: C.ink }} numberOfLines={1}>{profile.name}</Text>
        </Pressable>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          {busy ? <ActivityIndicator style={{ width: 44 }} accessibilityLabel={busy} /> : <Btn kind="icon" icon="sync" a11y="Sync all banks" onPress={sync} style={{ borderWidth: 0 }} />}
          <Btn kind="icon" icon="settings" a11y="Preferences" onPress={() => setPrefs(true)} style={{ borderWidth: 0 }} />
        </View>
      </View>

      <View style={{ flex: 1 }}>
        <Screen ctx={ctx} />
      </View>

      {toast && (
        <View style={{ position: 'absolute', left: 19, right: 19, bottom: insets.bottom + 76, backgroundColor: '#202c26', borderRadius: 12, paddingHorizontal: 18, paddingVertical: 13, flexDirection: 'row', alignItems: 'center', gap: 12 }}
          accessibilityLiveRegion="polite">
          <Text style={{ color: '#fff', flex: 1, fontSize: 14 }}>{toast.text}</Text>
          {toast.undo && (
            <Pressable accessibilityRole="button" hitSlop={10} onPress={() => { const u = toast.undo!; setToast(null); run('', u); }}>
              <Text style={{ color: '#fff', textDecorationLine: 'underline', fontWeight: '600' }}>Undo</Text>
            </Pressable>
          )}
        </View>
      )}

      <View style={{ flexDirection: 'row', borderTopWidth: 1, borderTopColor: C.line, backgroundColor: C.canvas, paddingBottom: Math.max(insets.bottom, 8), paddingTop: 6 }}
        accessibilityRole="tablist">
        {NAV.map((n) => {
          const on = page === n.id;
          const color = on ? C.rust : '#555950';
          return (
            <Pressable key={n.id} accessibilityRole="tab" accessibilityState={{ selected: on }}
              accessibilityLabel={n.id === 'review' && review.total ? `${n.label}, ${review.total} to review` : n.label}
              onPress={() => { if (n.id === 'ledger' && page === 'ledger') setScope({}); setPage(n.id); }}
              style={{ flex: 1, alignItems: 'center', justifyContent: 'center', minHeight: 50, gap: 3 }}>
              <View>
                <Icon name={n.icon} size={22} color={color} />
                {n.id === 'review' && review.total > 0 && (
                  <View style={{ position: 'absolute', top: -6, right: -10, minWidth: 17, height: 17, borderRadius: 9, backgroundColor: '#b4441c', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 4 }}>
                    <Text style={{ color: '#fff', fontSize: 11, fontWeight: '700' }}>{review.total > 99 ? '99+' : review.total}</Text>
                  </View>
                )}
              </View>
              <Text style={{ fontSize: 11, fontWeight: on ? '600' : '500', color }}>{n.label}</Text>
            </Pressable>
          );
        })}
      </View>

      <TxnSheet ctx={ctx} row={openRow} onClose={() => setOpenRow(null)} />
      <PrefsSheet ctx={ctx} open={prefs} onClose={() => setPrefs(false)} version={appVersion} />
      <ProfilesSheet ctx={ctx} open={switching} onClose={() => setSwitching(false)} />
      {joining && <JoinProfilesSheet ctx={ctx} accounts={joining} onClose={() => setJoining(null)} />}
      <AssessmentSheet rows={assessment} onClose={() => { setAssessment([]); books.markAssessmentSeen().catch(() => undefined); }} />
    </View>
  );
}
