/**
 * Settings (تنظیمات): appearance (system/dark/light/green), content
 * detection toggle, library directory, backup/restore, and library
 * statistics. Rows follow the modern settings-list pattern: grouped
 * sections, 56px rows, switches and segmented controls.
 */
import { useMemo } from 'react';
import type { JSX } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  View,
} from 'react-native';
import { Archive, FileUp, FolderOpen, Leaf, Monitor, Moon, Sun } from 'lucide-react-native';
import { persianDigits } from '../core/normalize';
import { BackBar } from './BackBar';
import { useTheme } from './ThemeContext';
import type { ThemeMode } from './ThemeContext';
import type { ThemeTokens } from './theme';

export interface SettingsScreenProps {
  themeMode: ThemeMode;
  onThemeModeChange: (mode: ThemeMode) => void;
  detectFromContent: boolean;
  onDetectFromContentChange: (enabled: boolean) => void;
  libraryUri: string | null;
  libraryBusy: string | null;
  onChangeLibraryDirectory: () => void;
  onResetLibraryDirectory: () => void;
  onExportBackup: () => void;
  onRestoreBackup: () => void;
  stats: { files: number; subjects: number; trashed: number };
  onBack: () => void;
}

const THEME_OPTIONS: Array<{ value: ThemeMode; label: string; Icon: typeof Sun }> = [
  { value: 'system', label: 'خودکار', Icon: Monitor },
  { value: 'dark', label: 'تیره', Icon: Moon },
  { value: 'light', label: 'روشن', Icon: Sun },
  { value: 'green', label: 'سبز', Icon: Leaf },
];

function fa(n: number): string {
  return persianDigits(String(n));
}

export function SettingsScreen(props: SettingsScreenProps): JSX.Element {
  const { theme } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const {
    themeMode,
    onThemeModeChange,
    detectFromContent,
    onDetectFromContentChange,
    libraryUri,
    libraryBusy,
    onChangeLibraryDirectory,
    onResetLibraryDirectory,
    onExportBackup,
    onRestoreBackup,
    stats,
    onBack,
  } = props;

  return (
    <View style={styles.root}>
      <BackBar title="تنظیمات" onBack={onBack} />

      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        {/* Appearance */}
        <Text style={styles.sectionTitle}>ظاهر برنامه</Text>
        <View style={styles.card}>
          <View style={styles.segmentRow}>
            {THEME_OPTIONS.map(({ value, label, Icon }) => {
              const active = themeMode === value;
              return (
                <Pressable
                  key={value}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  onPress={() => onThemeModeChange(value)}
                  style={[styles.segment, active ? styles.segmentActive : null]}
                >
                  <Icon size={19} color={active ? theme.onAccent : theme.muted} strokeWidth={2} />
                  <Text style={[styles.segmentText, active ? styles.segmentTextActive : null]}>
                    {label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
          <Text style={styles.rowHint}>«خودکار» همان حالت روشن/تیرهٔ سیستم گوشی را دنبال می‌کند.</Text>
        </View>

        {/* Detection */}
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
              thumbColor={theme.surface}
            />
          </View>
        </View>

        {/* Library directory */}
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

        {/* Backup */}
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

        {/* Stats / about */}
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

        <Text style={styles.about}>درسپک موبایل — کتابخانهٔ درسی روی گوشی، آفلاین و فارسی.</Text>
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
      paddingTop: theme.spacing.md,
      paddingBottom: theme.spacing.xl,
    },
    sectionTitle: {
      color: theme.muted,
      fontFamily: theme.font.semiBold,
      fontSize: 13,
      lineHeight: 22,
      textAlign: 'right',
      marginTop: theme.spacing.lg,
      marginBottom: theme.spacing.sm,
    },
    card: {
      backgroundColor: theme.surface,
      borderColor: theme.border,
      borderWidth: 1,
      borderRadius: theme.radius.lg,
      padding: theme.spacing.md,
    },
    segmentRow: {
      flexDirection: 'row-reverse',
      gap: theme.spacing.sm,
    },
    segment: {
      flex: 1,
      minHeight: 56,
      alignItems: 'center',
      justifyContent: 'center',
      gap: theme.spacing.xs + 2,
      backgroundColor: theme.surface2,
      borderColor: theme.border,
      borderWidth: 1,
      borderRadius: theme.radius.md,
      paddingVertical: theme.spacing.sm,
    },
    segmentActive: {
      backgroundColor: theme.accent,
      borderColor: theme.accent,
    },
    segmentText: {
      color: theme.muted,
      fontFamily: theme.font.medium,
      fontSize: 12.5,
      lineHeight: 21,
      textAlign: 'center',
    },
    segmentTextActive: {
      color: theme.onAccent,
      fontFamily: theme.font.semiBold,
    },
    switchRow: {
      flexDirection: 'row-reverse',
      alignItems: 'center',
      gap: theme.spacing.md,
      minHeight: 56,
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
      borderColor: theme.border,
      borderWidth: 1,
      borderRadius: theme.radius.md,
      backgroundColor: theme.surface2,
      minHeight: 48,
      paddingHorizontal: theme.spacing.md,
      paddingVertical: theme.spacing.sm,
    },
    actionPressed: {
      backgroundColor: theme.chipActive,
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
      color: theme.accent,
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
