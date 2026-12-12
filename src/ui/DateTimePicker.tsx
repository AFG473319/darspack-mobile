/**
 * Jalali date (and optional time) picker bottom sheet.
 *
 * One month grid at a time (شنبه-first columns), month stepping, and
 * quick picks for today/tomorrow/the day after. In datetime mode a
 * time stepper follows the grid. Hardware back closes the sheet
 * through the modal's onRequestClose. Selections apply on confirm;
 * the clear button hands back the caller's "no value" action.
 */
import { useEffect, useMemo, useState } from 'react';
import type { JSX } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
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
import { AnimatedPressable } from './motion';
import { useTheme } from './ThemeContext';
import type { ThemeTokens } from './theme';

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
  const styles = useMemo(() => createStyles(theme), [theme]);
  const todayKey = todayDateKey();
  const todayJalali = jalaliFromDateKey(todayKey) ?? FALLBACK_JALALI;

  const [selected, setSelected] = useState<JalaliDate>(todayJalali);
  const [viewYear, setViewYear] = useState(todayJalali.year);
  const [viewMonth, setViewMonth] = useState(todayJalali.month);
  const [hour, setHour] = useState(9);
  const [minute, setMinute] = useState(0);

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

  const monthLength = jalaliMonthLength(viewYear, viewMonth);
  const firstWeekday = jalaliWeekdayIndex({ year: viewYear, month: viewMonth, day: 1 });
  const cells: Array<number | null> = [];
  for (let i = 0; i < firstWeekday; i += 1) cells.push(null);
  for (let day = 1; day <= monthLength; day += 1) cells.push(day);
  while (cells.length % 7 !== 0) cells.push(null);
  const weeks: Array<Array<number | null>> = [];
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));

  const isSelectedDay = (day: number): boolean =>
    selected.year === viewYear && selected.month === viewMonth && selected.day === day;
  const isTodayDay = (day: number): boolean =>
    todayJalali.year === viewYear && todayJalali.month === viewMonth && todayJalali.day === day;
  const selectedKey = dateKeyFromJalali(selected);

  const pickDayOffset = (offset: number): void => {
    const key = addDaysToDateKey(todayKey, offset);
    const jalali = jalaliFromDateKey(key);
    if (!jalali) return;
    setSelected(jalali);
    setViewYear(jalali.year);
    setViewMonth(jalali.month);
  };

  const stepMonth = (delta: number): void => {
    const next = addJalaliMonths(viewYear, viewMonth, delta);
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

  const stepperButton = (
    label: string,
    icon: 'plus' | 'minus',
    onPress: () => void,
  ): JSX.Element => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => [styles.stepperButton, pressed ? styles.stepperButtonPressed : null]}
    >
      {icon === 'plus' ? (
        <Plus size={18} color={theme.text} strokeWidth={2.2} />
      ) : (
        <Minus size={18} color={theme.text} strokeWidth={2.2} />
      )}
    </Pressable>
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
            <Chip label="فردا" active={selectedKey === addDaysToDateKey(todayKey, 1)} onPress={() => pickDayOffset(1)} />
            <Chip label="پس\u200Cفردا" active={selectedKey === addDaysToDateKey(todayKey, 2)} onPress={() => pickDayOffset(2)} />
          </View>

          <View style={styles.monthNav}>
            <AnimatedPressable accessibilityLabel="ماه قبل" onPress={() => stepMonth(-1)} style={styles.navButton}>
              <ChevronRight size={20} color={theme.text} strokeWidth={2.2} />
            </AnimatedPressable>
            <Text style={styles.monthTitle}>{formatJalaliMonth(viewYear, viewMonth)}</Text>
            <AnimatedPressable accessibilityLabel="ماه بعد" onPress={() => stepMonth(1)} style={styles.navButton}>
              <ChevronLeft size={20} color={theme.text} strokeWidth={2.2} />
            </AnimatedPressable>
          </View>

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
                const selectedDay = isSelectedDay(day);
                const todayDay = isTodayDay(day);
                return (
                  <Pressable
                    key={dayIndex}
                    accessibilityRole="button"
                    accessibilityLabel={`${persianDigits(String(day))} ${formatJalaliMonth(viewYear, viewMonth)}`}
                    accessibilityState={{ selected: selectedDay }}
                    onPress={() => setSelected({ year: viewYear, month: viewMonth, day })}
                    style={styles.dayCell}
                  >
                    <View
                      style={[
                        styles.dayCircle,
                        selectedDay ? styles.dayCircleSelected : null,
                        !selectedDay && todayDay ? styles.dayCircleToday : null,
                      ]}
                    >
                      <Text
                        style={[
                          styles.dayText,
                          selectedDay ? styles.dayTextSelected : null,
                          !selectedDay && todayDay ? styles.dayTextToday : null,
                        ]}
                      >
                        {persianDigits(String(day))}
                      </Text>
                    </View>
                  </Pressable>
                );
              })}
            </View>
          ))}

          {mode === 'datetime' ? (
            <View style={styles.timeSection}>
              <Text style={styles.timeLabel}>ساعت انجام</Text>
              <View style={styles.stepperRow}>
                {stepperButton('یک ساعت بیشتر', 'plus', () => setHour((h) => (h + 1) % 24))}
                <View style={styles.stepperValue}>
                  <Text style={styles.stepperValueText}>{twoDigitsFa(hour)}</Text>
                </View>
                {stepperButton('یک ساعت کمتر', 'minus', () => setHour((h) => (h + 23) % 24))}
                <Text style={styles.timeSeparator}>:</Text>
                {stepperButton('یک دقیقه بیشتر', 'plus', () => setMinute((m) => (m + 1) % 60))}
                <View style={styles.stepperValue}>
                  <Text style={styles.stepperValueText}>{twoDigitsFa(minute)}</Text>
                </View>
                {stepperButton('یک دقیقه کمتر', 'minus', () => setMinute((m) => (m + 59) % 60))}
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
    navButton: {
      width: 44,
      height: 44,
      borderRadius: theme.radius.pill,
    },
    monthTitle: {
      flex: 1,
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
      width: 40,
      height: 40,
      borderRadius: 999,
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
    stepperRow: {
      flexDirection: 'row-reverse',
      alignItems: 'center',
      justifyContent: 'center',
      gap: theme.spacing.sm,
    },
    stepperButton: {
      width: 44,
      height: 44,
      borderRadius: theme.radius.md,
      backgroundColor: theme.surface2,
      alignItems: 'center',
      justifyContent: 'center',
    },
    stepperButtonPressed: {
      opacity: 0.75,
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
    confirmPressed: {
      opacity: 0.85,
    },
    confirmText: {
      color: theme.onAccent,
      fontFamily: theme.font.bold,
      fontSize: 15,
      lineHeight: 25,
    },
  });
}
