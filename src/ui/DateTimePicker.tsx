/**
 * Jalali date (and optional time) picker bottom sheet.
 *
 * One month grid at a time (شنبه-first columns), month stepping, and
 * quick picks for today/tomorrow/the day after. In datetime mode a
 * labeled hour/minute stepper follows the grid. The grid always
 * renders six week rows so paging between months never changes the
 * sheet height; selection pops, month changes slide, and stepper
 * values spring. Hardware back closes the sheet through the modal's
 * onRequestClose. Selections apply on confirm; the clear button
 * hands back the caller's "no value" action.
 */
import { useEffect, useRef, useState } from 'react';
import type { JSX } from 'react';
import {
  Animated,
  Easing,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { ChevronLeft, ChevronRight, Minus, Plus, X } from 'lucide-react-native';
import {
  JALALI_WEEKDAYS_SHORT,
  addDaysToDateKey,
  addJalaliMonths,
  dateKeyFromJalali,
  formatJalaliMonth,
  isValidDateKey,
  isValidTimeKey,
  jalaliFromDateKey,
  jalaliMonthLength,
  jalaliWeekdayIndex,
  timeKeyFromDate,
  todayDateKey,
} from '../core/jalali';
import type { JalaliDate } from '../core/jalali';
import { persianDigits } from '../core/normalize';
import { Chip } from './controls';
import { AnimatedPressable, usePop, useReducedMotion } from './motion';
import { useTheme } from './ThemeContext';
import type { ThemeTokens } from './theme';
import { stylesForTheme } from './styleCache';

export interface DateTimeSheetProps {
  visible: boolean;
  title: string;
  mode: 'date' | 'datetime';
  /** Label of the clear action, e.g. «بدون تاریخ». */
  clearLabel: string;
  initialDateKey: string | null;
  initialTimeKey?: string | null;
  onConfirm: (result: { dateKey: string; timeKey: string | null }) => void;
  onClear: () => void;
  onClose: () => void;
}

function pad2(value: number): string {
  return String(Math.trunc(value)).padStart(2, '0');
}

function twoDigitsFa(value: number): string {
  return persianDigits(pad2(value));
}

const FALLBACK_JALALI: JalaliDate = { year: 1403, month: 1, day: 1 };

/** One tappable day: pops when it becomes the selection, squeezes on press. */
function DayCell({
  day,
  selected,
  today,
  accessibilityLabel,
  onPress,
  styles,
}: {
  day: number;
  selected: boolean;
  today: boolean;
  accessibilityLabel: string;
  onPress: () => void;
  styles: ReturnType<typeof createStyles>;
}): JSX.Element {
  const pop = usePop(selected);
  const reduced = useReducedMotion();
  const pressScale = useRef(new Animated.Value(1)).current;

  const handlePressIn = (): void => {
    if (reduced) return;
    Animated.timing(pressScale, {
      toValue: 0.88,
      duration: 80,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    }).start();
  };

  const handlePressOut = (): void => {
    if (reduced) return;
    Animated.spring(pressScale, {
      toValue: 1,
      stiffness: 400,
      damping: 17,
      mass: 0.6,
      useNativeDriver: true,
    }).start();
  };

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ selected }}
      onPress={onPress}
      onPressIn={handlePressIn}
      onPressOut={handlePressOut}
      style={styles.dayCell}
    >
      <Animated.View
        style={[
          styles.dayCircle,
          selected ? styles.dayCircleSelected : null,
          today && !selected ? styles.dayCircleToday : null,
          { transform: [...pop.transform, { scale: pressScale }] },
        ]}
      >
        <Text
          style={[
            styles.dayText,
            selected ? styles.dayTextSelected : null,
            today && !selected ? styles.dayTextToday : null,
          ]}
        >
          {persianDigits(String(day))}
        </Text>
      </Animated.View>
    </Pressable>
  );
}

/** Stepper value that springs whenever its number changes. */
function StepperValue({
  text,
  styles,
}: {
  text: string;
  styles: ReturnType<typeof createStyles>;
}): JSX.Element {
  const scale = useRef(new Animated.Value(1)).current;
  const reduced = useReducedMotion();
  useEffect(() => {
    if (reduced) {
      scale.setValue(1);
      return undefined;
    }
    scale.setValue(1.3);
    const animation = Animated.spring(scale, {
      toValue: 1,
      stiffness: 480,
      damping: 19,
      mass: 0.55,
      useNativeDriver: true,
    });
    animation.start();
    return () => animation.stop();
  }, [text, reduced, scale]);
  return (
    <View style={styles.stepperValue}>
      <Animated.View style={{ transform: [{ scale }] }}>
        <Text style={styles.stepperValueText}>{text}</Text>
      </Animated.View>
    </View>
  );
}

export function DateTimeSheet({
  visible,
  title,
  mode,
  clearLabel,
  initialDateKey,
  initialTimeKey,
  onConfirm,
  onClose,
  onClear,
}: DateTimeSheetProps): JSX.Element {
  const { theme } = useTheme();
  const styles = stylesForTheme(createStyles, theme);
  const reduced = useReducedMotion();
  const todayKey = todayDateKey();
  const todayJalali = jalaliFromDateKey(todayKey) ?? FALLBACK_JALALI;

  const [selected, setSelected] = useState<JalaliDate>(todayJalali);
  const [viewYear, setViewYear] = useState(todayJalali.year);
  const [viewMonth, setViewMonth] = useState(todayJalali.month);
  const [hour, setHour] = useState(9);
  const [minute, setMinute] = useState(0);

  // Month-page transition: 0 = idle, ±1 = paging forward/back.
  const monthAnim = useRef(new Animated.Value(1)).current;
  const [monthDir, setMonthDir] = useState(0);
  useEffect(() => {
    if (monthDir === 0 || reduced) {
      monthAnim.setValue(1);
      return undefined;
    }
    monthAnim.setValue(0);
    const animation = Animated.timing(monthAnim, {
      toValue: 1,
      duration: 240,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    });
    animation.start(({ finished }) => {
      if (finished) setMonthDir(0);
    });
    return () => animation.stop();
  }, [viewYear, viewMonth, monthDir, reduced, monthAnim]);

  // (Re)seed from the caller's value every time the sheet opens.
  useEffect(() => {
    if (!visible) return;
    const seeded =
      initialDateKey && isValidDateKey(initialDateKey)
        ? jalaliFromDateKey(initialDateKey) ?? todayJalali
        : todayJalali;
    setSelected(seeded);
    setViewYear(seeded.year);
    setViewMonth(seeded.month);
    setMonthDir(0);
    monthAnim.setValue(1);
    if (initialTimeKey && isValidTimeKey(initialTimeKey)) {
      const [h = '9', m = '0'] = initialTimeKey.split(':');
      setHour(Number.parseInt(h, 10) || 0);
      setMinute(Number.parseInt(m, 10) || 0);
    } else {
      const now = timeKeyFromDate(new Date());
      const [h = '9', m = '0'] = now.split(':');
      setHour(Number.parseInt(h, 10) || 0);
      setMinute(Number.parseInt(m, 10) || 0);
    }
    // todayJalali is derived from the render-day key; seeding runs on open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, initialDateKey, initialTimeKey]);

  // Always six week rows: the grid height never changes between months.
  const monthLength = jalaliMonthLength(viewYear, viewMonth);
  const firstWeekday = jalaliWeekdayIndex({ year: viewYear, month: viewMonth, day: 1 });
  const cells: Array<number | null> = [];
  for (let i = 0; i < firstWeekday; i += 1) cells.push(null);
  for (let day = 1; day <= monthLength; day += 1) cells.push(day);
  while (cells.length < 42) cells.push(null);
  const weeks: Array<Array<number | null>> = [];
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));

  const selectedKey = dateKeyFromJalali(selected);

  const pickDayOffset = (offset: number): void => {
    const key = addDaysToDateKey(todayKey, offset);
    const jalali = jalaliFromDateKey(key);
    if (!jalali) return;
    if (jalali.year !== viewYear || jalali.month !== viewMonth) {
      setMonthDir(offset >= 0 ? 1 : -1);
    }
    setSelected(jalali);
    setViewYear(jalali.year);
    setViewMonth(jalali.month);
  };

  const stepMonth = (delta: number): void => {
    const next = addJalaliMonths(viewYear, viewMonth, delta);
    setMonthDir(delta > 0 ? 1 : -1);
    setViewYear(next.year);
    setViewMonth(next.month);
  };

  const handleConfirm = (): void => {
    onConfirm({
      dateKey: dateKeyFromJalali(selected),
      timeKey: mode === 'datetime' ? `${pad2(hour)}:${pad2(minute)}` : null,
    });
    onClose();
  };

  const handleClear = (): void => {
    onClear();
    onClose();
  };

  const gridStyle = {
    opacity: monthAnim,
    transform: [
      {
        translateX: monthAnim.interpolate({
          inputRange: [0, 1],
          outputRange: [30 * monthDir, 0],
        }),
      },
    ],
  };

  const timeUnit = (
    label: string,
    value: number,
    increaseLabel: string,
    decreaseLabel: string,
    onIncrease: () => void,
    onDecrease: () => void,
  ): JSX.Element => (
    <View style={styles.timeUnit}>
      <Text style={styles.timeUnitLabel}>{label}</Text>
      <View style={styles.stepperRow}>
        <AnimatedPressable accessibilityLabel={increaseLabel} onPress={onIncrease} style={styles.stepperButton}>
          <Plus size={18} color={theme.text} strokeWidth={2.2} />
        </AnimatedPressable>
        <StepperValue text={twoDigitsFa(value)} styles={styles} />
        <AnimatedPressable accessibilityLabel={decreaseLabel} onPress={onDecrease} style={styles.stepperButton}>
          <Minus size={18} color={theme.text} strokeWidth={2.2} />
        </AnimatedPressable>
      </View>
    </View>
  );

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.modalRoot}>
        <Pressable style={styles.backdrop} onPress={onClose} accessibilityLabel="بستن" />
        <View style={styles.sheet}>
          <View style={styles.handle} />
          <View style={styles.sheetHeader}>
            <Text style={styles.sheetTitle}>{title}</Text>
            <AnimatedPressable accessibilityLabel="بستن" onPress={onClose} style={styles.closeButton}>
              <X size={20} color={theme.muted} strokeWidth={2.2} />
            </AnimatedPressable>
          </View>

          <ScrollView style={styles.sheetBody} showsVerticalScrollIndicator={false}>
            <View style={styles.quickRow}>
              <Chip label="امروز" active={selectedKey === todayKey} onPress={() => pickDayOffset(0)} />
              <Chip
                label="فردا"
                active={selectedKey === addDaysToDateKey(todayKey, 1)}
                onPress={() => pickDayOffset(1)}
              />
              <Chip
                label={'پس‌فردا'}
                active={selectedKey === addDaysToDateKey(todayKey, 2)}
                onPress={() => pickDayOffset(2)}
              />
            </View>

            <View style={styles.monthNav}>
              <AnimatedPressable accessibilityLabel="ماه قبل" onPress={() => stepMonth(-1)} style={styles.navButton}>
                <ChevronRight size={20} color={theme.text} strokeWidth={2.2} />
              </AnimatedPressable>
              <Animated.View style={[styles.monthTitleWrap, { opacity: monthAnim }]}>
                <Text style={styles.monthTitle}>{formatJalaliMonth(viewYear, viewMonth)}</Text>
              </Animated.View>
              <AnimatedPressable accessibilityLabel="ماه بعد" onPress={() => stepMonth(1)} style={styles.navButton}>
                <ChevronLeft size={20} color={theme.text} strokeWidth={2.2} />
              </AnimatedPressable>
            </View>

            <Animated.View style={gridStyle}>
              <View style={styles.weekRow}>
                {JALALI_WEEKDAYS_SHORT.map((name) => (
                  <Text key={name} style={styles.weekdayLabel}>
                    {name}
                  </Text>
                ))}
              </View>

              {weeks.map((week, weekIndex) => (
                <View key={weekIndex} style={styles.weekRow}>
                  {week.map((day, dayIndex) => {
                    if (day === null) return <View key={dayIndex} style={styles.dayCell} />;
                    const daySelected =
                      selected.year === viewYear && selected.month === viewMonth && selected.day === day;
                    const dayToday =
                      todayJalali.year === viewYear &&
                      todayJalali.month === viewMonth &&
                      todayJalali.day === day;
                    return (
                      <DayCell
                        key={dayIndex}
                        day={day}
                        selected={daySelected}
                        today={dayToday}
                        accessibilityLabel={`${persianDigits(String(day))} ${formatJalaliMonth(viewYear, viewMonth)}`}
                        onPress={() => setSelected({ year: viewYear, month: viewMonth, day })}
                        styles={styles}
                      />
                    );
                  })}
                </View>
              ))}
            </Animated.View>

            {mode === 'datetime' ? (
              <View style={styles.timeSection}>
                <Text style={styles.timeLabel}>ساعت انجام</Text>
                <View style={styles.timeRow}>
                  {timeUnit(
                    'دقیقه',
                    minute,
                    'یک دقیقه بیشتر',
                    'یک دقیقه کمتر',
                    () => setMinute((m) => (m + 1) % 60),
                    () => setMinute((m) => (m + 59) % 60),
                  )}
                  <Text style={styles.timeSeparator}>:</Text>
                  {timeUnit(
                    'ساعت',
                    hour,
                    'یک ساعت بیشتر',
                    'یک ساعت کمتر',
                    () => setHour((h) => (h + 1) % 24),
                    () => setHour((h) => (h + 23) % 24),
                  )}
                </View>
                <View style={styles.quickRow}>
                  {[0, 15, 30, 45].map((m) => (
                    <Chip
                      key={m}
                      label={twoDigitsFa(m)}
                      active={minute === m}
                      onPress={() => setMinute(m)}
                    />
                  ))}
                </View>
              </View>
            ) : null}
          </ScrollView>

          <View style={styles.footer}>
            <Pressable accessibilityRole="button" onPress={handleClear} style={styles.clearButton}>
              <Text style={styles.clearText}>{clearLabel}</Text>
            </Pressable>
            <AnimatedPressable onPress={handleConfirm} style={styles.confirmButton}>
              <Text style={styles.confirmText}>تأیید</Text>
            </AnimatedPressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

function createStyles(theme: ThemeTokens) {
  return StyleSheet.create({
    modalRoot: {
      flex: 1,
      justifyContent: 'flex-end',
    },
    backdrop: {
      position: 'absolute',
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      backgroundColor: 'rgba(0, 0, 0, 0.55)',
    },
    sheet: {
      backgroundColor: theme.surface,
      borderTopLeftRadius: theme.radius.lg + 4,
      borderTopRightRadius: theme.radius.lg + 4,
      maxHeight: '92%',
      paddingHorizontal: theme.spacing.lg,
      paddingTop: theme.spacing.sm,
      paddingBottom: theme.spacing.lg,
    },
    sheetBody: {
      flexShrink: 1,
    },
    handle: {
      width: 36,
      height: 4,
      borderRadius: 2,
      backgroundColor: theme.border,
      alignSelf: 'center',
      marginVertical: theme.spacing.sm,
    },
    sheetHeader: {
      flexDirection: 'row-reverse',
      alignItems: 'center',
      marginBottom: theme.spacing.xs,
    },
    sheetTitle: {
      flex: 1,
      color: theme.text,
      fontFamily: theme.font.bold,
      fontSize: 18,
      lineHeight: 30,
      textAlign: 'right',
    },
    closeButton: {
      width: 44,
      height: 44,
      borderRadius: theme.radius.pill,
    },
    quickRow: {
      flexDirection: 'row-reverse',
      flexWrap: 'wrap',
      gap: theme.spacing.sm,
      marginVertical: theme.spacing.sm,
    },
    monthNav: {
      flexDirection: 'row-reverse',
      alignItems: 'center',
      marginTop: theme.spacing.xs,
    },
    monthTitleWrap: {
      flex: 1,
    },
    navButton: {
      width: 44,
      height: 44,
      borderRadius: theme.radius.pill,
    },
    monthTitle: {
      color: theme.text,
      fontFamily: theme.font.semiBold,
      fontSize: 16,
      lineHeight: 27,
      textAlign: 'center',
    },
    weekRow: {
      flexDirection: 'row-reverse',
    },
    weekdayLabel: {
      flex: 1,
      color: theme.faint,
      fontFamily: theme.font.medium,
      fontSize: 12.5,
      lineHeight: 21,
      textAlign: 'center',
      paddingVertical: theme.spacing.xs,
    },
    dayCell: {
      flex: 1,
      minHeight: 44,
      alignItems: 'center',
      justifyContent: 'center',
    },
    dayCircle: {
      width: 42,
      height: 42,
      borderRadius: 21,
      overflow: 'hidden',
      alignItems: 'center',
      justifyContent: 'center',
    },
    dayCircleSelected: {
      backgroundColor: theme.accent,
    },
    dayCircleToday: {
      borderWidth: 1,
      borderColor: theme.accent,
    },
    dayText: {
      color: theme.text,
      fontFamily: theme.font.regular,
      fontSize: 14.5,
      lineHeight: 24,
      textAlign: 'center',
    },
    dayTextSelected: {
      color: theme.onAccent,
      fontFamily: theme.font.bold,
    },
    dayTextToday: {
      color: theme.accent,
      fontFamily: theme.font.bold,
    },
    timeSection: {
      marginTop: theme.spacing.md,
      borderTopColor: theme.borderSoft,
      borderTopWidth: 1,
      paddingTop: theme.spacing.md,
    },
    timeLabel: {
      color: theme.text,
      fontFamily: theme.font.semiBold,
      fontSize: 13.5,
      lineHeight: 23,
      textAlign: 'right',
      marginBottom: theme.spacing.sm,
    },
    timeRow: {
      flexDirection: 'row-reverse',
      alignItems: 'flex-start',
      justifyContent: 'center',
      gap: theme.spacing.md,
    },
    timeUnit: {
      alignItems: 'center',
      gap: theme.spacing.xs,
    },
    timeUnitLabel: {
      color: theme.muted,
      fontFamily: theme.font.medium,
      fontSize: 12.5,
      lineHeight: 21,
      textAlign: 'center',
    },
    stepperRow: {
      flexDirection: 'row-reverse',
      alignItems: 'center',
      gap: theme.spacing.sm,
    },
    stepperButton: {
      width: 44,
      height: 44,
      borderRadius: theme.radius.md,
      backgroundColor: theme.surface2,
    },
    stepperValue: {
      minWidth: 52,
      minHeight: 44,
      borderRadius: theme.radius.md,
      backgroundColor: theme.surface2,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: theme.spacing.sm,
    },
    stepperValueText: {
      color: theme.text,
      fontFamily: theme.font.bold,
      fontSize: 16,
      lineHeight: 26,
      textAlign: 'center',
    },
    timeSeparator: {
      color: theme.muted,
      fontFamily: theme.font.bold,
      fontSize: 18,
      lineHeight: 28,
      textAlign: 'center',
      marginTop: 30,
    },
    footer: {
      flexDirection: 'row-reverse',
      alignItems: 'center',
      gap: theme.spacing.md,
      marginTop: theme.spacing.md,
    },
    clearButton: {
      minHeight: 52,
      justifyContent: 'center',
      paddingHorizontal: theme.spacing.sm,
    },
    clearText: {
      color: theme.muted,
      fontFamily: theme.font.medium,
      fontSize: 14,
      lineHeight: 24,
    },
    confirmButton: {
      flex: 1,
      backgroundColor: theme.accent,
      borderRadius: theme.radius.md,
      minHeight: 52,
    },
    confirmText: {
      color: theme.onAccent,
      fontFamily: theme.font.bold,
      fontSize: 15,
      lineHeight: 25,
    },
  });
}
