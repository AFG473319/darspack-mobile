/**
 * First-launch walkthrough: what DarsPack does, in plain language.
 *
 * Six short pages in RTL. Each page answers one question a student
 * actually has — how do I add files, does it read Persian, will it
 * lose my files — and the whole thing can be skipped. Everything is
 * animated: pages slide in the arrow's direction, and every
 * button scales toward the finger.
 */
import { useEffect, useRef, useState } from 'react';
import type { JSX } from 'react';
import {
  Animated,
  Easing,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import {
  Archive,
  BookOpen,
  Check,
  ChevronLeft,
  ChevronRight,
  FileUp,
  FolderOpen,
  Moon,
  Palette,
  RefreshCw,
  Search,
  Share2,
  SlidersHorizontal,
  Sparkles,
} from 'lucide-react-native';
import { Image } from 'react-native';
import { AnimatedPressable, FadeRise } from './motion';
import { useTheme } from './ThemeContext';
import type { ThemeTokens } from './theme';
import { stylesForTheme } from './styleCache';

export interface OnboardingScreenProps {
  onFinish: () => void;
}

interface Page {
  key: string;
  Icon: typeof BookOpen;
  title: string;
  body: string;
  points: string[];
}

const PAGES: readonly Page[] = [
  {
    key: 'welcome',
    Icon: BookOpen,
    title: 'کتابخانهٔ درسی تو، روی گوشی',
    body: 'همهٔ جزوه‌ها، نمونه\u200cسوال‌ها و کاربرگ\u200cهایت را یکجا پیدا کن. بدون حساب کاربری و بدون اینترنت — حتی وقتی آنلاین نیستی.',
    points: ['کاملاً فارسی و آفلاین', 'هیچ فایلی از گوشی بیرون نمی\u200cرود مگر خودت بفرستی'],
  },
  {
    key: 'add',
    Icon: FileUp,
    title: 'فایل\u200cها را هر طور که دلت خواست وارد کن',
    body: 'از دکمهٔ «فایل» یک یا چند فایل انتخاب کن، یک پوشهٔ کامل وارد کن، یا از برنامه\u200cهای دیگه مثل پیام\u200cرسان با «اشتراک\u200cگذاری» بفرست.',
    points: ['انتخاب چند فایل با هم', 'انتخاب پوشه و اشتراک\u200cگذاری از برنامه\u200cهای دیگه'],
  },
  {
    key: 'classify',
    Icon: Sparkles,
    title: 'درس و فصل را خودت هم می\u200cتونی مشخص کنی',
    body: 'بعد از وارد کردن، درس، فصل، درس کتاب و نوع فایل پیشنهاد داده می\u200cشود. موارد با اطمینان بالا ذخیره می\u200cشوند و بقیه تنها بعد از تأیید تو در صفحهٔ دسته\u200cبندی ذخیره می\u200cشوند؛ هر فایل را بعداً هم می\u200cتونی ویرایش کنی.',
    points: ['پیشنهاد از نام و متن فایل', 'تأیید و ویرایش در صفحهٔ دسته\u200cبندی'],
  },
  {
    key: 'search',
    Icon: Search,
    title: 'فارسی بنویس، همان را پیدا کن',
    body: '«فصل ۳» و «فصل 3» یکی هستند و ی/ک عربی هم مثل ی/ک فارسی خوانده می\u200cشود. با فیلتر نوع و درس، و با نگه داشتن یک فایل، چند فایل را با هم ویرایش یا حذف کن.',
    points: ['جست\u200cوجوی فارسی و آفلاین', 'فیلتر درس و نوع، ویرایش گروهی'],
  },
  {
    key: 'safe',
    Icon: Archive,
    title: 'فایل\u200cهایت پیش تو می\u200cمانند',
    body: 'از تنظیمات می\u200cتونی پشتیبان ZIP بگیری، کتابخانه را به پوشهٔ دلخواهت منتقل کنی و با رایانه\u200cات روی وای\u200cفای همگام\u200cسازی کنی. حذف\u200cها همیشه اول به سطل زباله می\u200cروند.',
    points: ['پشتیبان ZIP و بازیابی', 'همگام\u200cسازی با رایانه، سطل زباله قابل بازگشت'],
  },
  {
    key: 'look',
    Icon: Palette,
    title: 'به دلخواهت دربیارش',
    body: 'چهار تم رنگی و حالت روشن/تیره داری؛ می\u200cتونی از تنظیمات گوشی هم پیروی کند. هر تم با فایل\u200cها و تنظیماتت می\u200cماند.',
    points: ['چهار خانوادهٔ رنگی، روشن و تیره', 'پیروی از تنظیمات گوشی'],
  },
];

function StepDots({ total, active }: { total: number; active: number }): JSX.Element {
  const { theme } = useTheme();
  const styles = stylesForTheme(createStyles, theme);
  return (
    <View style={styles.dots}>
      {Array.from({ length: total }, (_, i) => (
        <Animated.View
          key={i}
          style={[
            styles.dot,
            { backgroundColor: i === active ? theme.accent : theme.border },
          ]}
        />
      ))}
    </View>
  );
}

export function OnboardingScreen({ onFinish }: OnboardingScreenProps): JSX.Element {
  const { theme } = useTheme();
  const styles = stylesForTheme(createStyles, theme);
  const [page, setPage] = useState(0);
  // 1 = moving forward (RTL forward is leftward: the arrow points
  // left and the new page enters from the left); -1 = moving back.
  const [direction, setDirection] = useState(1);
  const pageAnim = useRef(new Animated.Value(0)).current;
  const current = PAGES[page] ?? PAGES[0];
  const last = page === PAGES.length - 1;

  useEffect(() => {
    pageAnim.setValue(0);
    Animated.timing(pageAnim, {
      toValue: 1,
      duration: 340,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    }).start();
  }, [page, pageAnim]);

  const next = (): void => {
    if (last) {
      onFinish();
      return;
    }
    setDirection(1);
    setPage((p) => Math.min(PAGES.length - 1, p + 1));
  };

  const back = (): void => {
    setDirection(-1);
    setPage((p) => Math.max(0, p - 1));
  };

  return (
    <View style={styles.root}>
      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        <FadeRise style={styles.brand}>
          <Image source={require('../../assets/icon.png')} style={styles.icon} />
          <Text style={styles.brandName}>درس‌پک</Text>
        </FadeRise>

        <Animated.View
          style={[
            styles.page,
            {
              opacity: pageAnim,
              transform: [
                {
                  translateX: pageAnim.interpolate({
                    inputRange: [0, 1],
                    outputRange: [direction * -56, 0],
                  }),
                },
              ],
            },
          ]}
        >
          <View style={[styles.iconTile, { backgroundColor: theme.accentDim }]}>
            <current.Icon size={40} color={theme.accent} strokeWidth={1.7} />
          </View>
          <Text style={styles.title}>{current.title}</Text>
          <Text style={styles.body}>{current.body}</Text>
          <View style={styles.points}>
            {current.points.map((point) => (
              <View key={point} style={styles.pointRow}>
                <View style={[styles.pointDot, { backgroundColor: theme.accent }]} />
                <Text style={styles.pointText}>{point}</Text>
              </View>
            ))}
          </View>
        </Animated.View>
      </ScrollView>

      <View style={styles.footer}>
        <StepDots total={PAGES.length} active={page} />
        <View style={styles.actions}>
          {page > 0 ? (
            <AnimatedPressable
              onPress={back}
              style={styles.backButton}
            >
              <ChevronRight size={19} color={theme.text} strokeWidth={2.2} />
            </AnimatedPressable>
          ) : (
            <Pressable accessibilityRole="button" onPress={onFinish} style={styles.skipButton}>
              <Text style={styles.skipText}>رد کردن</Text>
            </Pressable>
          )}
          <AnimatedPressable
            onPress={next}
            style={styles.nextButton}
            innerStyle={styles.nextButtonInner}
          >
            <Text style={styles.nextText}>{last ? 'شروع می\u200cکنیم' : 'بعدی'}</Text>
            {last ? (
              <Check size={18} color={theme.onAccent} strokeWidth={2.6} />
            ) : (
              <ChevronLeft size={18} color={theme.onAccent} strokeWidth={2.6} />
            )}
          </AnimatedPressable>
        </View>
      </View>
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
      flexGrow: 1,
      paddingHorizontal: theme.spacing.xl,
      paddingTop: theme.spacing.xl,
      paddingBottom: theme.spacing.lg,
      justifyContent: 'center',
    },
    brand: {
      alignItems: 'center',
      gap: theme.spacing.sm,
      marginBottom: theme.spacing.xl,
    },
    icon: {
      width: 64,
      height: 64,
      borderRadius: 16,
    },
    brandName: {
      color: theme.text,
      fontFamily: theme.font.bold,
      fontSize: 17,
      lineHeight: 28,
    },
    page: {
      alignItems: 'flex-start',
    },
    iconTile: {
      width: 84,
      height: 84,
      borderRadius: theme.radius.lg + 4,
      alignItems: 'center',
      justifyContent: 'center',
      marginBottom: theme.spacing.xl,
    },
    title: {
      color: theme.text,
      fontFamily: theme.font.bold,
      fontSize: 23,
      lineHeight: 38,
      textAlign: 'right',
      alignSelf: 'stretch',
    },
    body: {
      color: theme.muted,
      fontFamily: theme.font.regular,
      fontSize: 14.5,
      lineHeight: 26,
      textAlign: 'right',
      alignSelf: 'stretch',
      marginTop: theme.spacing.md,
    },
    points: {
      alignSelf: 'stretch',
      gap: theme.spacing.sm,
      marginTop: theme.spacing.lg,
    },
    pointRow: {
      flexDirection: 'row-reverse',
      alignItems: 'flex-start',
      gap: theme.spacing.sm,
    },
    pointDot: {
      width: 7,
      height: 7,
      borderRadius: 999,
      marginTop: 9,
    },
    pointText: {
      flex: 1,
      color: theme.text,
      fontFamily: theme.font.medium,
      fontSize: 13,
      lineHeight: 24,
      textAlign: 'right',
    },
    footer: {
      paddingHorizontal: theme.spacing.xl,
      paddingTop: theme.spacing.md,
      paddingBottom: theme.spacing.xl,
      borderTopColor: theme.borderSoft,
      borderTopWidth: 1,
      gap: theme.spacing.md,
    },
    dots: {
      // RTL progress: the first page's dot sits at the right and the
      // active dot travels leftward, matching the forward arrow.
      flexDirection: 'row-reverse',
      justifyContent: 'center',
      alignItems: 'center',
      gap: theme.spacing.xs + 2,
    },
    dot: {
      width: 8,
      height: 8,
      borderRadius: 4,
    },
    actions: {
      flexDirection: 'row-reverse',
      alignItems: 'center',
      gap: theme.spacing.sm,
    },
    backButton: {
      width: 52,
      height: 54,
      borderRadius: theme.radius.md,
      backgroundColor: theme.surface2,
    },
    skipButton: {
      minHeight: 54,
      justifyContent: 'center',
      paddingHorizontal: theme.spacing.md,
    },
    skipText: {
      color: theme.muted,
      fontFamily: theme.font.medium,
      fontSize: 14,
      lineHeight: 24,
    },
    nextButton: {
      flex: 1,
      minHeight: 54,
      backgroundColor: theme.accent,
      borderRadius: theme.radius.md,
    },
    nextButtonInner: {
      flexDirection: 'row-reverse',
      alignItems: 'center',
      justifyContent: 'center',
      gap: theme.spacing.sm,
      paddingHorizontal: theme.spacing.md,
    },
    nextText: {
      color: theme.onAccent,
      fontFamily: theme.font.bold,
      fontSize: 15.5,
      lineHeight: 26,
    },
  });
}
