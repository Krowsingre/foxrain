// Building blocks for the iPhone screens, following design/approved
// (Krowsingre Publishing): Georgia headings, tabular numerals, 44pt targets.
import { useState, type ReactNode } from 'react';
import {
  Modal, Pressable, ScrollView, StyleSheet, Text, View, type StyleProp, type TextStyle, type ViewStyle,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Defs, LinearGradient, Path, Polygon, Polyline, Stop } from 'react-native-svg';
import type { DayTotals } from '../../shared/ledger';
import { COLORS, ICON_PATHS, LOGO_PATHS, sparkPoints, tileColor, type IconName } from '../../shared/format';

export const C = COLORS;
export const SERIF = 'Georgia';

export function Icon({ name, size = 21, color = C.ink }: { name: IconName; size?: number; color?: string }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round">
      <Path d={ICON_PATHS[name]} />
    </Svg>
  );
}

export function Logo() {
  return (
    <View style={s.brand} accessible accessibilityRole="header" accessibilityLabel="Foxrain">
      <Svg width={27} height={29} viewBox="0 0 40 40">
        {LOGO_PATHS.map((p) => <Path key={p.d} fill={p.fill} d={p.d} />)}
      </Svg>
      <Text style={s.brandText}>Foxrain</Text>
    </View>
  );
}

export function Spark({ days, from, to, pick, color, id, width, height, label }: {
  days: DayTotals[]; from: string; to: string; pick: (d: DayTotals) => number; color: string; id: string;
  width: number; height: number; label: string;
}) {
  const pts = sparkPoints(days, from, to, pick);
  if (!pts) return null;
  return (
    <View accessible accessibilityLabel={label} accessibilityRole="image">
      <Svg width={width} height={height} viewBox="0 0 120 44" preserveAspectRatio="none">
        <Defs>
          <LinearGradient id={`g${id}`} x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0" stopColor={color} stopOpacity={0.19} />
            <Stop offset="1" stopColor={color} stopOpacity={0} />
          </LinearGradient>
        </Defs>
        <Polygon points={`0,44 ${pts} 120,44`} fill={`url(#g${id})`} />
        <Polyline points={pts} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" />
      </Svg>
    </View>
  );
}

export function Tile({ name }: { name: string }) {
  const color = tileColor(name);
  return (
    <View style={[s.tile, { backgroundColor: color + '14' }]}>
      <Text style={[s.tileText, { color }]}>{(name.match(/[A-Za-z0-9]/)?.[0] ?? '?').toUpperCase()}</Text>
    </View>
  );
}

export function Dot({ color, square }: { color: string; square?: boolean }) {
  return <View style={{ width: square ? 9 : 8, height: square ? 9 : 8, borderRadius: square ? 3 : 4, backgroundColor: color }} />;
}

export function Btn({ label, onPress, kind = 'plain', icon, disabled, style, a11y }: {
  label?: string; onPress: () => void; kind?: 'plain' | 'primary' | 'danger' | 'link' | 'icon'; icon?: IconName;
  disabled?: boolean; style?: StyleProp<ViewStyle>; a11y?: string;
}) {
  const fg = kind === 'primary' || kind === 'danger' ? '#fff' : kind === 'link' ? C.muted : C.ink;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={a11y ?? label}
      accessibilityState={{ disabled: !!disabled }}
      disabled={disabled}
      onPress={onPress}
      hitSlop={kind === 'link' ? 8 : 0}
      style={({ pressed }) => [
        kind === 'link' ? s.link : s.btn,
        kind === 'primary' && s.primary,
        kind === 'danger' && s.danger,
        kind === 'icon' && s.iconBtn,
        pressed && { opacity: 0.6 },
        disabled && { opacity: 0.5 },
        style,
      ]}>
      {icon && <Icon name={icon} size={19} color={fg} />}
      {label ? <Text style={[s.btnText, { color: fg }, kind === 'link' && s.linkText]}>{label}</Text> : null}
    </Pressable>
  );
}

export function Tabs<T extends string>({ items, value, onChange }: {
  items: { id: T; label: string; count?: number }[]; value: T; onChange: (v: T) => void;
}) {
  return (
    <View style={s.tabs} accessibilityRole="tablist">
      {items.map((t) => (
        <Pressable
          key={t.id}
          accessibilityRole="tab"
          accessibilityState={{ selected: value === t.id }}
          accessibilityLabel={t.count ? `${t.label}, ${t.count}` : t.label}
          onPress={() => onChange(t.id)}
          style={[s.tab, value === t.id && s.tabOn]}>
          <Text style={[s.tabText, value === t.id && s.tabTextOn]}>{t.label}</Text>
          {!!t.count && <Text style={s.tabCount}>{t.count}</Text>}
        </Pressable>
      ))}
    </View>
  );
}

/** A native-style bottom sheet. */
export function Sheet({ visible, title, onClose, children }: { visible: boolean; title: string; onClose: () => void; children: ReactNode }) {
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <View style={s.sheet}>
        <View style={s.sheetHead}>
          <Text style={s.sheetTitle} accessibilityRole="header" numberOfLines={2}>{title}</Text>
          <Btn kind="icon" icon="close" onPress={onClose} a11y="Close" />
        </View>
        <ScrollView contentContainerStyle={{ paddingBottom: insets.bottom + 26 }} keyboardShouldPersistTaps="handled">
          {children}
        </ScrollView>
      </View>
    </Modal>
  );
}

/** A tappable field that opens a list of choices, in place of a native select. */
export function Choice<T extends string | number | null>({ label, value, options, onChange }: {
  label: string; value: T; options: { value: T; label: string; group?: string }[]; onChange: (v: T) => void;
}) {
  const [open, setOpen] = useState(false);
  const current = options.find((o) => o.value === value)?.label ?? '';
  let lastGroup: string | undefined;
  return (
    <>
      <Text style={s.label}>{label}</Text>
      <Pressable accessibilityRole="button" accessibilityLabel={`${label}: ${current}`} onPress={() => setOpen(true)} style={s.select}>
        <Text style={s.selectText} numberOfLines={1}>{current}</Text>
        <Text style={s.chev}>⌄</Text>
      </Pressable>
      <Sheet visible={open} title={label} onClose={() => setOpen(false)}>
        {options.map((o) => {
          const head = o.group && o.group !== lastGroup ? o.group : null;
          lastGroup = o.group;
          return (
            <View key={String(o.value)}>
              {head && <Text style={s.groupHead}>{head}</Text>}
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ selected: o.value === value }}
                onPress={() => { onChange(o.value); setOpen(false); }}
                style={s.option}>
                <Text style={[s.optionText, o.value === value && { color: C.rust, fontWeight: '600' }]}>{o.label}</Text>
                {o.value === value && <Text style={{ color: C.rust }}>✓</Text>}
              </Pressable>
            </View>
          );
        })}
      </Sheet>
    </>
  );
}

export function P({ children, style, quiet, small }: { children: ReactNode; style?: StyleProp<TextStyle>; quiet?: boolean; small?: boolean }) {
  return <Text style={[s.p, quiet && s.quiet, small && s.small, style]}>{children}</Text>;
}

export const s = StyleSheet.create({
  fill: { flex: 1, backgroundColor: C.canvas },
  brand: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  brandText: { fontFamily: SERIF, fontWeight: '700', fontSize: 22, letterSpacing: -1, color: C.ink },
  h1: { fontFamily: SERIF, fontSize: 30, letterSpacing: -1, color: C.ink },
  h2: { fontFamily: SERIF, fontSize: 25, letterSpacing: -0.6, color: C.ink },
  h3: { fontSize: 15, fontWeight: '600', color: C.ink },
  p: { color: C.ink, fontSize: 14, lineHeight: 20 },
  quiet: { color: C.muted, fontSize: 13, lineHeight: 19 },
  small: { color: C.muted, fontSize: 12, lineHeight: 17 },
  num: { fontVariant: ['tabular-nums'] },
  tile: { width: 36, height: 36, borderRadius: 11, alignItems: 'center', justifyContent: 'center' },
  tileText: { fontFamily: SERIF, fontWeight: '600', fontSize: 17 },
  btn: {
    minHeight: 44, borderRadius: 10, borderWidth: 1, borderColor: '#dedfd6', backgroundColor: C.canvas, paddingHorizontal: 14,
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8,
  },
  primary: { backgroundColor: C.ink, borderColor: C.ink },
  danger: { backgroundColor: '#9f2f1a', borderColor: '#9f2f1a' },
  iconBtn: { width: 44, paddingHorizontal: 0, borderRadius: 12 },
  btnText: { fontSize: 15, fontWeight: '600' },
  link: { minHeight: 32, justifyContent: 'center' },
  linkText: { textDecorationLine: 'underline', fontWeight: '400', fontSize: 13 },
  tabs: { flexDirection: 'row', gap: 2, flexShrink: 1 },
  tab: { minHeight: 44, paddingHorizontal: 10, borderRadius: 10, flexDirection: 'row', alignItems: 'center', gap: 6 },
  tabOn: { backgroundColor: '#eeeee6' },
  tabText: { color: C.muted, fontSize: 13, fontWeight: '500' },
  tabTextOn: { color: C.ink, fontWeight: '600' },
  tabCount: { color: C.rust, fontSize: 12, backgroundColor: '#fae8d9', borderRadius: 6, paddingHorizontal: 6, overflow: 'hidden' },
  sheet: { flex: 1, backgroundColor: C.canvas, paddingHorizontal: 22, paddingTop: 22 },
  sheetHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginBottom: 12 },
  sheetTitle: { fontFamily: SERIF, fontSize: 25, letterSpacing: -0.6, color: C.ink, flex: 1 },
  label: { color: C.muted, fontSize: 13, marginTop: 16, marginBottom: 6 },
  select: {
    minHeight: 44, borderWidth: 1, borderColor: '#dedfd6', borderRadius: 10, paddingHorizontal: 16, flexDirection: 'row',
    alignItems: 'center', justifyContent: 'space-between', backgroundColor: C.canvas,
  },
  selectText: { fontSize: 16, fontWeight: '500', color: C.ink, flex: 1 },
  chev: { fontSize: 18, color: C.ink, marginLeft: 8, marginTop: -6 },
  groupHead: { color: C.muted, fontSize: 12, fontWeight: '600', marginTop: 18, marginBottom: 4, textTransform: 'uppercase' },
  option: { minHeight: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', borderBottomWidth: 1, borderBottomColor: C.line },
  optionText: { fontSize: 16, color: C.ink },
  input: { minHeight: 44, borderWidth: 1, borderColor: '#dedfd6', borderRadius: 10, paddingHorizontal: 14, fontSize: 16, color: C.ink, backgroundColor: C.canvas },
  warn: { color: C.warnText, backgroundColor: C.warnBg, borderRadius: 6, paddingHorizontal: 6, fontSize: 11, overflow: 'hidden' },
  box: { borderWidth: 1, borderColor: C.line, borderRadius: 15, paddingHorizontal: 18, backgroundColor: '#fff', marginTop: 14 },
  line: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, minHeight: 56, paddingVertical: 10 },
  lineSep: { borderTopWidth: 1, borderTopColor: C.line },
});
