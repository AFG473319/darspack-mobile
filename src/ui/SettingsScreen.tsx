/**
 * Settings (تنظیمات): appearance (colour family, dark/light, follow
 * system), content detection toggle, library directory, backup/restore,
 * LAN sync with the desktop app, and library statistics. Sections are
 * grouped rows on one filled surface per section, separated by
 * hairlines — no card-in-card borders.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ComponentRef, JSX, ReactNode } from 'react';
import {
  ActivityIndicator,
  Animated,
  Easing,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
import { Archive, FileUp, FolderOpen, Monitor, Moon, RefreshCw } from 'lucide-react-native';
import { persianDigits } from '../core/normalize';
import { BackBar } from './BackBar';
import { ltr } from './bidi';
import { AiSettingsSection } from './AiSettingsSection';
import { ConfirmSheet } from './ConfirmSheet';
import { clampedScrollOffset } from './scrollRestore';
import { useUnsavedGuard } from './useUnsavedGuard';
import type { AiSettingsSectionProps } from './AiSettingsSection';
import { AnimatedPressable, FadeRise, usePop } from './motion';
import { useTheme } from './ThemeContext';
import { THEME_FAMILIES } from './theme';
import type { ThemeFamily, ThemeTokens } from './theme';
import { stylesForTheme } from './styleCache';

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
  /** SAF URI of the chosen Downloads/DarsPack folder, when set once. */
  downloadsUri: string | null;
  libraryBusy: string | null;
  onCancelBusy?: () => void;
  onChangeLibraryDirectory: () => void;
  onResetLibraryDirectory: () => void;
  onExportBackup: () => void;
  onRestoreBackup: () => void;
  onOpenSync: () => void;
  stats: { files: number; subjects: number; trashed: number };
  /** AI assistant section (keys/models/tier); omitted in preview harnesses. */
  aiSettings?: AiSettingsSectionProps;
  onBack: () => void;
  /**
   * Screen-local state to restore on mount (held by the app shell
   * while this screen is unmounted). All optional; omitted in previews.
   */
  initialScrollOffset?: number;
  onScrollOffsetChange?: (offset: number) => void;
  /** Optional starting discard-confirmation state for preview harnesses; omitted in the app. */
  initialConfirmDiscard?: boolean;
}

/** Screen-local UI state the app shell can hold across unmounts. */
export interface SettingsScreenUiState {
  scrollOffset: number;
}

/** Colour dot that pops when its family becomes the active one. */
function Swatch({
  active,
  swatch,
  styles,
}: {
  active: boolean;
  swatch: string;
  styles: ReturnType<typeof createStyles>;
}): JSX.Element {
  const { theme } = useTheme();
  const pop = usePop(active);
  return (
    <Animated.View
      style={[
        styles.swatch,
        pop,
        { backgroundColor: swatch, borderColor: active ? theme.accent : theme.border },
      ]}
    />
  );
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
  const { theme } = useTheme();
  const anim = useRef(new Animated.Value(active ? 1 : 0)).current;
  useEffect(() => {
    Animated.timing(anim, {
      toValue: active ? 1 : 0,
      duration: 180,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    }).start();
  }, [active, anim]);
  const backgroundColor = anim.interpolate({
    inputRange: [0, 1],
    outputRange: [theme.surface2, theme.accentDim],
  });
  return (
    <Animated.View style={[styles.segment, { backgroundColor }]}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ selected: active }}
        onPress={onPress}
        style={styles.segmentPress}
      >
        {children}
      </Pressable>
    </Animated.View>
  );
}

export function SettingsScreen(props: SettingsScreenProps): JSX.Element {
  const { theme } = useTheme();
  const styles = stylesForTheme(createStyles, theme);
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
    downloadsUri,
    libraryBusy,
    onChangeLibraryDirectory,
    onResetLibraryDirectory,
    onCancelBusy,
    onExportBackup,
    onRestoreBackup,
    onOpenSync,
    stats,
    aiSettings,
    onBack,
    initialScrollOffset,
    onScrollOffsetChange,
    initialConfirmDiscard,
  } = props;

  const [aiDraftDirty, setAiDraftDirty] = useState(false);
  const unsaved = useUnsavedGuard(aiDraftDirty, onBack, initialConfirmDiscard);

  // Scroll restore: jump once layout and content sizes are both
  // known, clamped to the rendered content; a user drag before the
  // jump cancels the restore instead of fighting it.
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const scrollOffsetRef = useRef(initialScrollOffset ?? 0);
  const restoreTargetRef = useRef(initialScrollOffset ?? 0);
  const pendingRestoreRef = useRef((initialScrollOffset ?? 0) > 0);
  const layoutHeightRef = useRef(0);
  const contentHeightRef = useRef(0);
  const scrollNotifyRef = useRef(onScrollOffsetChange);
  scrollNotifyRef.current = onScrollOffsetChange;
  const tryRestoreScroll = useCallback((): void => {
    if (!pendingRestoreRef.current) return;
    if (layoutHeightRef.current <= 0 || contentHeightRef.current <= 0) return;
    pendingRestoreRef.current = false;
    scrollRef.current?.scrollTo({
      y: clampedScrollOffset(restoreTargetRef.current, contentHeightRef.current, layoutHeightRef.current),
      animated: false,
    });
  }, []);
  const handleScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>): void => {
    if (pendingRestoreRef.current) return;
    scrollOffsetRef.current = event.nativeEvent.contentOffset.y;
    scrollNotifyRef.current?.(scrollOffsetRef.current);
  }, []);
  useEffect(
    () => () => {
      scrollNotifyRef.current?.(scrollOffsetRef.current);
    },
    [],
  );

  return (
    <View style={styles.root}>
      <BackBar title="تنظیمات" onBack={unsaved.requestBack} />

      <ScrollView
        ref={scrollRef}
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
        scrollEventThrottle={16}
        onScroll={handleScroll}
        onScrollBeginDrag={() => {
          pendingRestoreRef.current = false;
        }}
        onLayout={(event) => {
          layoutHeightRef.current = event.nativeEvent.layout.height;
          tryRestoreScroll();
        }}
        onContentSizeChange={(_width, height) => {
          contentHeightRef.current = height;
          tryRestoreScroll();
        }}
      >
        {downloadsUri ? (
          <FadeRise>
            <View style={styles.card}>
              <Text style={styles.rowTitle}>پوشهٔ ذخیرهٔ فایل‌ها</Text>
              <Text style={styles.rowHint}>
                وقتی «ذخیره در دانلودها» می‌زنی، فایل در پوشهٔ {ltr('DarsPack')} داخل دانلودها قرار می‌گیرد؛
                همچنین آن را می‌تونی از برنامهٔ فایل‌ها هم پیدا کنی.
              </Text>
            </View>
          </FadeRise>
        ) : null}

        <FadeRise>
        <Text style={styles.sectionTitle}>تم رنگی</Text>
        <View style={styles.card}>
          <View style={styles.segmentRow}>
            {(Object.entries(THEME_FAMILIES) as Array<[ThemeFamily, (typeof THEME_FAMILIES)[ThemeFamily]]>).map(
              ([key, entry]) => {
                const active = family === key;
                return (
                  <Segment key={key} active={active} onPress={() => onFamilyChange(key)} styles={styles}>
                    <Swatch active={active} swatch={entry.swatch} styles={styles} />
                    <Text style={[styles.segmentText, active ? styles.segmentTextActive : null]}>
                      {entry.label}
                    </Text>
                  </Segment>
                );
              },
            )}
          </View>
        </View>
        </FadeRise>

        <FadeRise delay={60}>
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
        </FadeRise>

        <FadeRise delay={120}>
        <Text style={styles.sectionTitle}>تشخیص خودکار</Text>
        <View style={styles.card}>
          <View style={styles.switchRow}>
            <View style={styles.rowTextWrap}>
              <Text style={styles.rowTitle}>تشخیص از متن فایل</Text>
              <Text style={styles.rowHint}>
                درس، فصل و نوع از چند صفحهٔ اول فایل پیشنهاد داده می‌شود؛ فصل و نوع با اطمینان بالا از همان ابتدا ذخیره می‌شوند و بقیه تنها پس از تأیید شما در صفحهٔ دسته‌بندی ذخیره می‌شوند. توجه: روشن بودن آن خواندن چند صفحهٔ اول هر فایل را به افزودن اضافه می‌کند و واردات را کندتر می‌کند؛ به همین دلیل پیش‌فرض خاموش است.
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
        </FadeRise>

        {libraryBusy ? (
          <FadeRise delay={150}>
            <View style={styles.card}>
              <View style={[styles.busyRow, styles.busyRowStandalone]}>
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
            </View>
          </FadeRise>
        ) : null}

        <FadeRise delay={180}>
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
          <View style={styles.buttonRow}>
            <AnimatedPressable
              onPress={onChangeLibraryDirectory}
              style={styles.actionButton}
              innerStyle={styles.actionButtonInner}
            >
              <FolderOpen size={18} color={theme.text} strokeWidth={2} />
              <Text style={styles.actionText}>تغییر پوشه</Text>
            </AnimatedPressable>
            {libraryUri ? (
              <AnimatedPressable
                onPress={onResetLibraryDirectory}
                style={styles.actionButton}
                innerStyle={styles.actionButtonInner}
              >
                <Text style={styles.actionText}>بازگشت به فضای داخلی</Text>
              </AnimatedPressable>
            ) : null}
          </View>
        </View>
        </FadeRise>

        <FadeRise delay={240}>
        <Text style={styles.sectionTitle}>پشتیبان</Text>
        <View style={styles.card}>
          <Text style={styles.rowHint}>
            یک فایل ZIP از همهٔ فایل‌ها و فهرست کتابخانه ساخته و مستقیم روی گوشی، در پوشه‌ای که انتخاب می‌کنی، ذخیره می‌شود.
          </Text>
          <View style={styles.buttonRow}>
            <AnimatedPressable
              onPress={onExportBackup}
              style={styles.actionButton}
              innerStyle={styles.actionButtonInner}
            >
              <Archive size={18} color={theme.text} strokeWidth={2} />
              <Text style={styles.actionText}>ساخت پشتیبان</Text>
            </AnimatedPressable>
            <AnimatedPressable
              onPress={onRestoreBackup}
              style={styles.actionButton}
              innerStyle={styles.actionButtonInner}
            >
              <FileUp size={18} color={theme.text} strokeWidth={2} />
              <Text style={styles.actionText}>بازیابی پشتیبان</Text>
            </AnimatedPressable>
          </View>
        </View>
        </FadeRise>

        <FadeRise delay={300}>
        <Text style={styles.sectionTitle}>همگام‌سازی</Text>
        <View style={styles.card}>
          <Text style={styles.rowHint}>
            کتابخانهٔ گوشی و رایانه روی وای‌فای یکی می‌شوند: فایل‌های تازهٔ هر دو طرف ردوبدل
            می‌شود و اطلاعات خالی کامل می‌شود. حذف‌ها همگام نمی‌شوند.
          </Text>
          <View style={styles.buttonRow}>
            <AnimatedPressable
              onPress={onOpenSync}
              style={styles.actionButton}
              innerStyle={styles.actionButtonInner}
            >
              <RefreshCw size={18} color={theme.text} strokeWidth={2} />
              <Text style={styles.actionText}>همگام‌سازی با رایانه</Text>
            </AnimatedPressable>
          </View>
        </View>
        </FadeRise>

        {aiSettings ? <AiSettingsSection {...aiSettings} onDraftDirtyChange={setAiDraftDirty} /> : null}

        <FadeRise delay={360}>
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
        </FadeRise>

        <FadeRise delay={400}>
          <Text style={styles.about}>درس‌پک موبایل — کتابخانهٔ درسی روی گوشی، آفلاین و فارسی.</Text>
        </FadeRise>
      </ScrollView>

      <ConfirmSheet
        visible={unsaved.confirmOpen}
        title="تغییرات ذخیره نشده‌اند"
        message="متن واردشده (کلید یا شناسهٔ مدل) ذخیره نشده است؛ با برگشتن از دست می‌رود."
        confirmLabel="دور انداختن تغییرات"
        cancelLabel="ادامهٔ ویرایش"
        onConfirm={unsaved.discardNow}
        onClose={unsaved.cancel}
      />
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
      borderRadius: theme.radius.md,
      overflow: 'hidden',
    },
    segmentPress: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      gap: theme.spacing.xs + 2,
      paddingVertical: theme.spacing.sm,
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
    busyRowStandalone: {
      marginTop: 0,
    },
    busyText: {
      flex: 1,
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
      borderRadius: theme.radius.md,
      backgroundColor: theme.surface2,
      minHeight: 48,
    },
    actionButtonInner: {
      flexDirection: 'row-reverse',
      alignItems: 'center',
      justifyContent: 'center',
      gap: theme.spacing.sm,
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
