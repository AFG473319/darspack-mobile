/**
 * Settings (تنظیمات): appearance (colour family, dark/light, follow
 * system), content detection toggle, library directory, backup/restore,
 * and library statistics. Sections are grouped rows on one filled
 * surface per section, separated by hairlines — no card-in-card borders.
 */
import { useMemo } from 'react';
import type { JSX, ReactNode } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  View,
} from 'react-native';
import { Archive, FileUp, FolderOpen, Monitor, Moon } from 'lucide-react-native';
import { persianDigits } from '../core/normalize';
import { BackBar } from './BackBar';
import { useTheme } from './ThemeContext';
import { THEME_FAMILIES } from './theme';
import type { ThemeFamily, ThemeTokens } from './theme';

export interface SettingsScreenProps {
  family: ThemeFamily;
  onFamilyChange: (family: ThemeFamily) => void;
  darkMode: boolean;
  onDarkModeChange: (dark: boolean) => void;
  followSystem: boolean;
  onFollowSystemChange: (follow: boolean) => void;
  detectFromContent: boolean;
  onDetectFromContentChange: (enabled: boolean) => void;
  libraryUri: string | null;
  libraryBusy: string | null;
  onCancelBusy?: () => void;
  onChangeLibraryDirectory: () => void;
  onResetLibraryDirectory: () => void;
  onExportBackup: () => void;
  onRestoreBackup: () => void;
  stats: { files: number; subjects: number; trashed: number };
  onBack: () => void;
}

function fa(n: number): string {
  return persianDigits(String(n));
}

function Segment({
  active,
  onPress,
  styles,
  children,
}: {
  active: boolean;
  onPress: () => void;
  styles: ReturnType<typeof createStyles>;
  children: ReactNode;
}): JSX.Element {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      onPress={onPress}
      style={({ pressed }) => [
        styles.segment,
        active ? styles.segmentActive : null,
        pressed ? styles.segmentPressed : null,
      ]}
    >
      {children}
    </Pressable>
  );
}

export function SettingsScreen(props: SettingsScreenProps): JSX.Element {
  const { theme } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const {
    family,
    onFamilyChange,
    darkMode,
    onDarkModeChange,
    followSystem,
    onFollowSystemChange,
    detectFromContent,
    onDetectFromContentChange,
    libraryUri,
    libraryBusy,
    onChangeLibraryDirectory,
    onResetLibraryDirectory,
    onCancelBusy,
    onExportBackup,
    onRestoreBackup,
    stats,
    onBack,
  } = props;

  return (
    <View style={styles.root}>
      <BackBar title="تنظیمات" onBack={onBack} />

      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        <Text style={styles.sectionTitle}>تم رنگی</Text>
        <View style={styles.card}>
          <View style={styles.segmentRow}>
            {(Object.entries(THEME_FAMILIES) as Array<[ThemeFamily, (typeof THEME_FAMILIES)[ThemeFamily]]>).map(
              ([key, entry]) => {
                const active = family === key;
                return (
                  <Segment key={key} active={active} onPress={() => onFamilyChange(key)} styles={styles}>
                    <View
                      style={[
                        styles.swatch,
                        {
                          backgroundColor: entry.swatch,
                          borderColor: active ? theme.accent : theme.border,
                        },
                      ]}
                    />
                    <Text style={[styles.segmentText, active ? styles.segmentTextActive : null]}>
                      {entry.label}
                    </Text>
                  </Segment>
                );
              },
            )}
          </View>
        </View>

        <Text style={styles.sectionTitle}>حالت نمایش</Text>
        <View style={styles.card}>
          <View style={[styles.switchRow, followSystem ? styles.switchRowDimmed : null]}>
            <Moon size={19} color={theme.muted} strokeWidth={2} />
            <View style={styles.rowTextWrap}>
              <Text style={styles.rowTitle}>حالت تیره</Text>
            </View>
            <Switch
              value={darkMode}
              disabled={followSystem}
              onValueChange={onDarkModeChange}
              trackColor={{ false: theme.border, true: theme.accent }}
              thumbColor="#fffdf7"
            />
          </View>
          <View style={styles.divider} />
          <View style={styles.switchRow}>
            <Monitor size={19} color={theme.muted} strokeWidth={2} />
            <View style={styles.rowTextWrap}>
              <Text style={styles.rowTitle}>پیروی از سیستم</Text>
              <Text style={styles.rowHint}>روشن/تیره از تنظیمات گوشی خوانده می‌شود.</Text>
            </View>
            <Switch
              value={followSystem}
              onValueChange={onFollowSystemChange}
              trackColor={{ false: theme.border, true: theme.accent }}
              thumbColor="#fffdf7"
            />
          </View>
        </View>

        <Text style={styles.sectionTitle}>تشخیص خودکار</Text>
        <View style={styles.card}>
          <View style={styles.switchRow}>
            <View style={styles.rowTextWrap}>
              <Text style={styles.rowTitle}>تشخیص از متن فایل</Text>
              <Text style={styles.rowHint}>
                درس، فصل و نوع از چند صفحهٔ اول فایل پیشنهاد داده می‌شود؛ هیچ‌چیز بدون تأیید شما ذخیره نمی‌شود.
              </Text>
            </View>
            <Switch
              value={detectFromContent}
              onValueChange={onDetectFromContentChange}
              trackColor={{ false: theme.border, true: theme.accent }}
              thumbColor="#fffdf7"
            />
          </View>
        </View>

        <Text style={styles.sectionTitle}>پوشهٔ کتابخانه</Text>
        <View style={styles.card}>
          <Text style={styles.rowTitle}>
            {libraryUri ? 'پوشهٔ انتخابی شما' : 'فضای داخلی برنامه'}
          </Text>
          <Text style={styles.rowHint}>
            {libraryUri
              ? 'فایل‌های کتابخانه در این پوشه نگه‌داری می‌شوند.'
              : 'فایل‌های کتابخانه در فضای خصوصی برنامه نگه‌داری می‌شوند.'}
          </Text>
          {libraryBusy ? (
            <View style={styles.busyRow}>
              <ActivityIndicator color={theme.accent} />
              <Text style={styles.busyText}>{libraryBusy}</Text>
              {onCancelBusy ? (
                <Pressable
                  accessibilityRole="button"
                  onPress={onCancelBusy}
                  style={({ pressed }) => [styles.busyCancel, pressed ? styles.busyCancelPressed : null]}
                >
                  <Text style={styles.busyCancelText}>لغو</Text>
                </Pressable>
              ) : null}
            </View>
          ) : (
            <View style={styles.buttonRow}>
              <Pressable
                accessibilityRole="button"
                onPress={onChangeLibraryDirectory}
                style={({ pressed }) => [styles.actionButton, pressed ? styles.actionPressed : null]}
              >
                <FolderOpen size={18} color={theme.text} strokeWidth={2} />
                <Text style={styles.actionText}>تغییر پوشه</Text>
              </Pressable>
              {libraryUri ? (
                <Pressable
                  accessibilityRole="button"
                  onPress={onResetLibraryDirectory}
                  style={({ pressed }) => [styles.actionButton, pressed ? styles.actionPressed : null]}
                >
                  <Text style={styles.actionText}>بازگشت به فضای داخلی</Text>
                </Pressable>
              ) : null}
            </View>
          )}
        </View>

        <Text style={styles.sectionTitle}>پشتیبان</Text>
        <View style={styles.card}>
          <Text style={styles.rowHint}>
            یک فایل ZIP از همهٔ فایل‌ها و فهرست کتابخانه ساخته می‌شود؛ آن را جایی امن نگه دارید.
          </Text>
          <View style={styles.buttonRow}>
            <Pressable
              accessibilityRole="button"
              onPress={onExportBackup}
              style={({ pressed }) => [styles.actionButton, pressed ? styles.actionPressed : null]}
            >
              <Archive size={18} color={theme.text} strokeWidth={2} />
              <Text style={styles.actionText}>ساخت پشتیبان</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              onPress={onRestoreBackup}
              style={({ pressed }) => [styles.actionButton, pressed ? styles.actionPressed : null]}
            >
              <FileUp size={18} color={theme.text} strokeWidth={2} />
              <Text style={styles.actionText}>بازیابی پشتیبان</Text>
            </Pressable>
          </View>
        </View>

        <Text style={styles.sectionTitle}>کتابخانه</Text>
        <View style={styles.card}>
          <View style={styles.statRow}>
            <Text style={styles.rowTitle}>فایل‌ها</Text>
            <Text style={styles.statValue}>{fa(stats.files)}</Text>
          </View>
          <View style={styles.statRow}>
            <Text style={styles.rowTitle}>درس‌ها</Text>
            <Text style={styles.statValue}>{fa(stats.subjects)}</Text>
          </View>
          <View style={styles.statRowLast}>
            <Text style={styles.rowTitle}>در سطل زباله</Text>
            <Text style={styles.statValue}>{fa(stats.trashed)}</Text>
          </View>
        </View>

        <Text style={styles.about}>درس‌پک موبایل — کتابخانهٔ درسی روی گوشی، آفلاین و فارسی.</Text>
      </ScrollView>
    </View>
  );
}

function createStyles(theme: ThemeTokens) {
  return StyleSheet.create({
    root: {
      flex: 1,
      backgroundColor: theme.background,
    },
    content: {
      paddingHorizontal: theme.spacing.lg,
      paddingTop: theme.spacing.sm,
      paddingBottom: theme.spacing.xl,
    },
    sectionTitle: {
      color: theme.muted,
      fontFamily: theme.font.semiBold,
      fontSize: 13,
      lineHeight: 22,
      textAlign: 'right',
      marginTop: theme.spacing.xl,
      marginBottom: theme.spacing.sm,
    },
    card: {
      backgroundColor: theme.surface,
      borderRadius: theme.radius.lg,
      padding: theme.spacing.md,
    },
    segmentRow: {
      flexDirection: 'row-reverse',
      gap: theme.spacing.sm,
    },
    segment: {
      flex: 1,
      minHeight: 64,
      backgroundColor: theme.surface2,
      borderRadius: theme.radius.md,
      alignItems: 'center',
      justifyContent: 'center',
      gap: theme.spacing.xs + 2,
      paddingVertical: theme.spacing.sm,
    },
    segmentActive: {
      backgroundColor: theme.accentDim,
    },
    segmentPressed: {
      opacity: 0.75,
    },
    segmentText: {
      color: theme.muted,
      fontFamily: theme.font.medium,
      fontSize: 12.5,
      lineHeight: 21,
      textAlign: 'center',
    },
    segmentTextActive: {
      color: theme.text,
      fontFamily: theme.font.semiBold,
    },
    switchRow: {
      flexDirection: 'row-reverse',
      alignItems: 'center',
      gap: theme.spacing.md,
      minHeight: 56,
    },
    switchRowDimmed: {
      opacity: 0.45,
    },
    divider: {
      height: 1,
      backgroundColor: theme.borderSoft,
      marginVertical: theme.spacing.sm,
      marginHorizontal: -theme.spacing.md,
      paddingHorizontal: theme.spacing.md,
    },
    swatch: {
      width: 22,
      height: 22,
      borderRadius: 999,
      borderWidth: 2,
    },
    rowTextWrap: {
      flex: 1,
    },
    rowTitle: {
      color: theme.text,
      fontFamily: theme.font.semiBold,
      fontSize: 14.5,
      lineHeight: 25,
      textAlign: 'right',
    },
    rowHint: {
      color: theme.muted,
      fontFamily: theme.font.regular,
      fontSize: 12.5,
      lineHeight: 21,
      textAlign: 'right',
      marginTop: theme.spacing.xs,
    },
    busyRow: {
      flexDirection: 'row-reverse',
      alignItems: 'center',
      gap: theme.spacing.sm,
      marginTop: theme.spacing.md,
      minHeight: 48,
    },
    busyText: {
      color: theme.muted,
      fontFamily: theme.font.regular,
      fontSize: 13,
      lineHeight: 22,
      textAlign: 'right',
    },
    busyCancel: {
      minHeight: 40,
      justifyContent: 'center',
      paddingHorizontal: theme.spacing.sm,
      marginStart: theme.spacing.md,
    },
    busyCancelPressed: {
      backgroundColor: theme.dangerBg,
    },
    busyCancelText: {
      color: theme.danger,
      fontFamily: theme.font.medium,
      fontSize: 13,
      lineHeight: 22,
    },
    buttonRow: {
      flexDirection: 'row-reverse',
      flexWrap: 'wrap',
      gap: theme.spacing.sm,
      marginTop: theme.spacing.md,
    },
    actionButton: {
      flexDirection: 'row-reverse',
      alignItems: 'center',
      gap: theme.spacing.sm,
      borderRadius: theme.radius.md,
      backgroundColor: theme.surface2,
      minHeight: 48,
      paddingHorizontal: theme.spacing.md,
      paddingVertical: theme.spacing.sm,
    },
    actionPressed: {
      opacity: 0.75,
    },
    actionText: {
      color: theme.text,
      fontFamily: theme.font.medium,
      fontSize: 13.5,
      lineHeight: 23,
    },
    statRow: {
      flexDirection: 'row-reverse',
      alignItems: 'center',
      justifyContent: 'space-between',
      minHeight: 52,
      borderBottomColor: theme.borderSoft,
      borderBottomWidth: 1,
    },
    statRowLast: {
      flexDirection: 'row-reverse',
      alignItems: 'center',
      justifyContent: 'space-between',
      minHeight: 52,
    },
    statValue: {
      color: theme.text,
      fontFamily: theme.font.semiBold,
      fontSize: 15,
      lineHeight: 25,
    },
    about: {
      color: theme.faint,
      fontFamily: theme.font.regular,
      fontSize: 12,
      lineHeight: 20,
      textAlign: 'center',
      marginTop: theme.spacing.xl,
    },
  });
}
