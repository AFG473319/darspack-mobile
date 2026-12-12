/**
 * Create/edit screen for one planner task: title, note, due date and
 * planned moment. Saving returns to the planner list. Deleting asks
 * for an inline confirmation before it runs.
 */
import { useMemo, useRef, useState } from 'react';
import type { ComponentRef, JSX } from 'react';
import { Keyboard, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Trash2, X } from 'lucide-react-native';
import { formatJalaliDate, formatTimeFa } from '../core/jalali';
import { parsePlannedAt } from '../planner/tasks';
import type { TaskValues } from '../planner/tasks';
import { BackBar } from './BackBar';
import { DateTimeSheet } from './DateTimePicker';
import { useFocusedInputScroll, useKeyboardHeight } from './keyboard';
import type { MeasurableTarget } from './keyboard';
import { AnimatedPressable, FocusBar } from './motion';
import { useTheme } from './ThemeContext';
import type { ThemeTokens } from './theme';

export interface TaskFormScreenProps {
  initial: TaskValues;
  onSave: (values: TaskValues) => void;
  /** Present in edit mode; the delete action asks before running it. */
  onDelete?: () => void;
  onBack: () => void;
  /** Optional starting picker sheet for preview harnesses; omitted in the app. */
  initialSheet?: 'due' | 'planned';
}

export function TaskFormScreen({ initial, onSave, onDelete, onBack, initialSheet }: TaskFormScreenProps): JSX.Element {
  const { theme } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const [values, setValues] = useState<TaskValues>(initial);
  const [focus, setFocus] = useState<string | null>(null);
  const [sheet, setSheet] = useState<'due' | 'planned' | null>(initialSheet ?? null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const keyboardHeight = useKeyboardHeight();
  const focusScroll = useFocusedInputScroll(scrollRef, keyboardHeight);

  const patch = (partial: Partial<TaskValues>): void => {
    setValues((current) => ({ ...current, ...partial }));
  };

  const canSave = values.title.trim().length > 0;
  const planned = parsePlannedAt(values.plannedAt);

  const pickerRow = (
    valueText: string,
    hasValue: boolean,
    onOpen: () => void,
    onClear: () => void,
    clearLabel: string,
  ): JSX.Element => (
    <Pressable
      accessibilityRole="button"
      onPress={onOpen}
      style={({ pressed }) => [styles.pickerRow, pressed ? styles.pickerRowPressed : null]}
    >
      <Text style={[styles.pickerText, hasValue ? null : styles.pickerTextEmpty]} numberOfLines={1}>
        {valueText}
      </Text>
      {hasValue ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={clearLabel}
          onPress={onClear}
          style={styles.pickerClear}
        >
          <X size={18} color={theme.muted} strokeWidth={2.2} />
        </Pressable>
      ) : null}
    </Pressable>
  );

  return (
    <View style={styles.root}>
      <BackBar title={onDelete ? 'ویرایش برنامه' : 'برنامه‌ی تازه'} onBack={onBack} />

      <ScrollView
        ref={scrollRef}
        onScroll={focusScroll.onScroll}
        scrollEventThrottle={16}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={[styles.content, { paddingBottom: theme.spacing.xl + keyboardHeight }]}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.field}>
          <Text style={styles.label}>عنوان کار</Text>
          <TextInput
            value={values.title}
            onChangeText={(text) => patch({ title: text })}
            onFocus={(event) => {
              setFocus('title');
              focusScroll.onFieldFocus(event.currentTarget as unknown as MeasurableTarget);
            }}
            onBlur={() => setFocus(null)}
            onSubmitEditing={() => Keyboard.dismiss()}
            placeholder="مثلاً مرور فصل ۲ ریاضی"
            placeholderTextColor={theme.faint}
            style={styles.input}
            returnKeyType="done"
          />
          <FocusBar active={focus === 'title'} />
          {!canSave ? <Text style={styles.hint}>عنوان را بنویس تا ذخیره شود.</Text> : null}
        </View>

        <View style={styles.field}>
          <Text style={styles.label}>سررسید</Text>
          {pickerRow(
            values.dueDate ? formatJalaliDate(values.dueDate, true) : 'انتخاب تاریخ',
            values.dueDate !== null,
            () => setSheet('due'),
            () => patch({ dueDate: null }),
            'پاک کردن سررسید',
          )}
          <Text style={styles.hint}>تاریخی که کار باید تا آن انجام شده باشد؛ خالی یعنی بدون سررسید.</Text>
        </View>

        <View style={styles.field}>
          <Text style={styles.label}>زمان انجام</Text>
          {pickerRow(
            planned
              ? `${formatJalaliDate(planned.dateKey, true)} · ساعت ${formatTimeFa(planned.timeKey)}`
              : 'انتخاب زمان انجام',
            planned !== null,
            () => setSheet('planned'),
            () => patch({ plannedAt: null }),
            'پاک کردن زمان انجام',
          )}
          <Text style={styles.hint}>روزی که انجامش می‌دهی و ساعتش؛ خالی یعنی فقط سررسید.</Text>
        </View>

        <View style={styles.field}>
          <Text style={styles.label}>یادداشت</Text>
          <TextInput
            value={values.note}
            onChangeText={(text) => patch({ note: text })}
            onFocus={(event) => {
              setFocus('note');
              focusScroll.onFieldFocus(event.currentTarget as unknown as MeasurableTarget);
            }}
            onBlur={() => setFocus(null)}
            placeholder="یادداشت (اختیاری)"
            placeholderTextColor={theme.faint}
            style={[styles.input, styles.noteInput]}
            multiline
          />
          <FocusBar active={focus === 'note'} />
        </View>

        {onDelete ? (
          <View style={styles.deleteWrap}>
            {!confirmDelete ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="حذف این برنامه"
                onPress={() => setConfirmDelete(true)}
                style={({ pressed }) => [styles.deleteButton, pressed ? styles.deleteButtonPressed : null]}
              >
                <Trash2 size={18} color={theme.danger} strokeWidth={2} />
                <Text style={styles.deleteText}>حذف این برنامه</Text>
              </Pressable>
            ) : (
              <View style={styles.confirmRow}>
                <Text style={styles.confirmText}>این برنامه حذف شود؟</Text>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="لغو حذف"
                  onPress={() => setConfirmDelete(false)}
                  style={styles.confirmCancel}
                >
                  <Text style={styles.confirmCancelText}>لغو</Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="حذف قطعی"
                  onPress={onDelete}
                  style={styles.confirmDelete}
                >
                  <Text style={styles.confirmDeleteText}>حذف</Text>
                </Pressable>
              </View>
            )}
          </View>
        ) : null}
      </ScrollView>

      {keyboardHeight === 0 ? (
        <View style={styles.footer}>
          <AnimatedPressable
            onPress={() => { if (canSave) onSave(values); }}
            disabled={!canSave}
            style={[styles.saveButton, canSave ? null : styles.saveButtonDisabled]}
          >
            <Text style={styles.saveText}>ذخیره</Text>
          </AnimatedPressable>
        </View>
      ) : null}

      <DateTimeSheet
        visible={sheet === 'due'}
        title="سررسید"
        mode="date"
        clearLabel="بدون سررسید"
        initialDateKey={values.dueDate}
        onConfirm={({ dateKey }) => patch({ dueDate: dateKey })}
        onClear={() => patch({ dueDate: null })}
        onClose={() => setSheet(null)}
      />
      <DateTimeSheet
        visible={sheet === 'planned'}
        title="زمان انجام"
        mode="datetime"
        clearLabel="بدون زمان انجام"
        initialDateKey={planned ? planned.dateKey : values.dueDate}
        initialTimeKey={planned ? planned.timeKey : null}
        onConfirm={({ dateKey, timeKey }) =>
          patch({ plannedAt: timeKey ? `${dateKey}T${timeKey}` : null })
        }
        onClear={() => patch({ plannedAt: null })}
        onClose={() => setSheet(null)}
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
      paddingTop: theme.spacing.lg,
      paddingBottom: theme.spacing.xl,
    },
    field: {
      marginBottom: theme.spacing.lg,
    },
    label: {
      color: theme.text,
      fontFamily: theme.font.semiBold,
      fontSize: 13.5,
      lineHeight: 23,
      textAlign: 'right',
      marginBottom: theme.spacing.sm,
    },
    hint: {
      color: theme.faint,
      fontFamily: theme.font.regular,
      fontSize: 12,
      lineHeight: 20,
      textAlign: 'right',
      marginTop: theme.spacing.sm,
    },
    input: {
      backgroundColor: theme.surface2,
      borderRadius: theme.radius.md,
      color: theme.text,
      fontFamily: theme.font.regular,
      fontSize: 15,
      lineHeight: 25,
      minHeight: 52,
      textAlign: 'right',
      paddingHorizontal: theme.spacing.md,
      paddingVertical: theme.spacing.sm + 2,
    },
    noteInput: {
      minHeight: 76,
      textAlignVertical: 'top',
    },
    pickerRow: {
      flexDirection: 'row-reverse',
      alignItems: 'center',
      backgroundColor: theme.surface2,
      borderRadius: theme.radius.md,
      minHeight: 52,
      paddingHorizontal: theme.spacing.md,
      paddingVertical: theme.spacing.sm + 2,
    },
    pickerRowPressed: {
      opacity: 0.8,
    },
    pickerText: {
      flex: 1,
      color: theme.text,
      fontFamily: theme.font.regular,
      fontSize: 15,
      lineHeight: 25,
      textAlign: 'right',
    },
    pickerTextEmpty: {
      color: theme.faint,
    },
    pickerClear: {
      width: 44,
      height: 44,
      alignItems: 'center',
      justifyContent: 'center',
      marginStart: theme.spacing.xs,
    },
    deleteWrap: {
      borderTopColor: theme.borderSoft,
      borderTopWidth: 1,
      paddingTop: theme.spacing.lg,
    },
    deleteButton: {
      flexDirection: 'row-reverse',
      alignItems: 'center',
      justifyContent: 'center',
      gap: theme.spacing.sm,
      minHeight: 52,
      borderRadius: theme.radius.md,
      backgroundColor: theme.dangerBg,
    },
    deleteButtonPressed: {
      opacity: 0.8,
    },
    deleteText: {
      color: theme.danger,
      fontFamily: theme.font.bold,
      fontSize: 14.5,
      lineHeight: 25,
    },
    confirmRow: {
      flexDirection: 'row-reverse',
      alignItems: 'center',
      gap: theme.spacing.sm,
      minHeight: 52,
    },
    confirmText: {
      flex: 1,
      color: theme.text,
      fontFamily: theme.font.semiBold,
      fontSize: 14,
      lineHeight: 24,
      textAlign: 'right',
    },
    confirmCancel: {
      minHeight: 48,
      justifyContent: 'center',
      paddingHorizontal: theme.spacing.lg,
    },
    confirmCancelText: {
      color: theme.muted,
      fontFamily: theme.font.medium,
      fontSize: 14,
      lineHeight: 24,
    },
    confirmDelete: {
      minHeight: 48,
      justifyContent: 'center',
      paddingHorizontal: theme.spacing.lg,
      borderRadius: theme.radius.md,
      backgroundColor: theme.dangerBg,
    },
    confirmDeleteText: {
      color: theme.danger,
      fontFamily: theme.font.bold,
      fontSize: 14,
      lineHeight: 24,
    },
    footer: {
      paddingHorizontal: theme.spacing.lg,
      paddingVertical: theme.spacing.md,
      borderTopColor: theme.borderSoft,
      borderTopWidth: 1,
      backgroundColor: theme.background,
    },
    saveButton: {
      backgroundColor: theme.accent,
      borderRadius: theme.radius.md,
      minHeight: 54,
    },
    saveButtonDisabled: {
      opacity: 0.45,
    },
    savePressed: {
      opacity: 0.85,
    },
    saveText: {
      color: theme.onAccent,
      fontFamily: theme.font.bold,
      fontSize: 15.5,
      lineHeight: 26,
      textAlign: 'center',
    },
  });
}
