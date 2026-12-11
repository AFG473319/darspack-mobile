/**
 * Classification form (درس / فصل / نوع / برچسب / یادداشت), shared by the
 * import review and the edit screen. Fully controlled: the parent owns
 * the ClassifyValues draft.
 *
 * Choice chips here are full-size rows (44px minimum, generous line
 * height) — Persian glyphs must never be clipped by the control height.
 */
import { useMemo, useState } from 'react';
import type { JSX } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import type { NativeSyntheticEvent, TextInputFocusEventData } from 'react-native';
import { ALLOWED_KINDS } from '../core/types';
import type { FileKind } from '../core/types';
import { parseChapterLesson, parseTags } from '../library/classify';
import type { ClassifyValues } from '../library/classify';
import { useTheme } from './ThemeContext';
import type { ThemeTokens } from './theme';

export interface ClassifyFormProps {
  values: ClassifyValues;
  onChange: (next: ClassifyValues) => void;
  subjects: readonly string[];
  showName?: boolean;
  showSchoolYear?: boolean;
  /** Notified with the focused input so the host scroll view can reveal it. */
  onFieldFocus?: (target: TextInput) => void;
}

function ChoiceChip({ label, active, onPress, styles }: { label: string; active: boolean; onPress: () => void; styles: ReturnType<typeof createStyles> }): JSX.Element {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      onPress={onPress}
      style={[styles.chip, active ? styles.chipActive : null]}
    >
      <Text style={[styles.chipText, active ? styles.chipTextActive : null]}>{label}</Text>
    </Pressable>
  );
}

export function ClassifyForm({ values, onChange, subjects, showName, showSchoolYear, onFieldFocus }: ClassifyFormProps): JSX.Element {
  const { theme } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const handleFocus = onFieldFocus
    ? (event: NativeSyntheticEvent<TextInputFocusEventData>): void =>
        onFieldFocus(event.currentTarget as TextInput)
    : undefined;
  const [subjectText, setSubjectText] = useState(values.subject ?? '');
  const [tagsText, setTagsText] = useState(values.tags.join('، '));
  const [yearText, setYearText] = useState(values.schoolYear ?? '');

  const patch = (partial: Partial<ClassifyValues>): void => {
    onChange({ ...values, ...partial });
  };

  return (
    <View>
      {showName ? (
        <View style={styles.field}>
          <Text style={styles.label}>نام فایل</Text>
          <TextInput
            value={values.name}
            onChangeText={(text) => patch({ name: text })}
            onFocus={handleFocus}
            style={styles.input}
            returnKeyType="done"
          />
        </View>
      ) : null}

      <View style={styles.field}>
        <Text style={styles.label}>درس</Text>
        <TextInput
          value={subjectText}
          onChangeText={(text) => {
            setSubjectText(text);
            patch({ subject: text.trim() ? text.trim() : null });
          }}
          placeholder="نام درس را بنویسید"
          placeholderTextColor={theme.faint}
          onFocus={handleFocus}
          style={styles.input}
          returnKeyType="done"
        />
        <Text style={styles.hint}>نام درس را خودتان بنویسید، یا یک پیشنهاد را انتخاب کنید. خالی یعنی بدون درس.</Text>
        <View style={styles.chipWrap}>
          <ChoiceChip
            label="بدون درس"
            active={values.subject === null}
            onPress={() => {
              setSubjectText('');
              patch({ subject: null });
            }}
            styles={styles}
          />
          {subjects.map((subject) => (
            <ChoiceChip
              key={subject}
              label={subject}
              active={values.subject === subject}
              onPress={() => {
                setSubjectText(subject);
                patch({ subject });
              }}
              styles={styles}
            />
          ))}
        </View>
      </View>

      <View style={styles.field}>
        <Text style={styles.label}>نوع فایل</Text>
        <View style={styles.chipWrap}>
          {ALLOWED_KINDS.map((kind: FileKind) => (
            <ChoiceChip key={kind} label={kind} active={values.kind === kind} onPress={() => patch({ kind })} styles={styles} />
          ))}
        </View>
      </View>

      <View style={styles.rowFields}>
        <View style={[styles.field, styles.halfField]}>
          <Text style={styles.label}>فصل</Text>
          <TextInput
            value={values.chapter == null ? '' : String(values.chapter)}
            onChangeText={(text) => patch({ chapter: parseChapterLesson(text) })}
            placeholder="—"
            placeholderTextColor={theme.faint}
            keyboardType="number-pad"
            onFocus={handleFocus}
            style={[styles.input, styles.centerInput]}
          />
        </View>
        <View style={[styles.field, styles.halfField]}>
          <Text style={styles.label}>درس کتاب</Text>
          <TextInput
            value={values.lesson == null ? '' : String(values.lesson)}
            onChangeText={(text) => patch({ lesson: parseChapterLesson(text) })}
            placeholder="—"
            placeholderTextColor={theme.faint}
            keyboardType="number-pad"
            onFocus={handleFocus}
            style={[styles.input, styles.centerInput]}
          />
        </View>
      </View>

      <View style={styles.field}>
        <Text style={styles.label}>برچسب‌ها</Text>
        <TextInput
          value={tagsText}
          onChangeText={(text) => {
            setTagsText(text);
            patch({ tags: parseTags(text) });
          }}
          placeholder="با ویرگول جدا کنید"
          placeholderTextColor={theme.faint}
          onFocus={handleFocus}
          style={styles.input}
          returnKeyType="done"
        />
      </View>

      <View style={styles.field}>
        <Text style={styles.label}>یادداشت</Text>
        <TextInput
          value={values.note}
          onChangeText={(text) => patch({ note: text })}
          placeholder="یادداشت (اختیاری)"
          placeholderTextColor={theme.faint}
          onFocus={handleFocus}
          style={[styles.input, styles.noteInput]}
          multiline
        />
      </View>

      {showSchoolYear ? (
        <View style={styles.field}>
          <Text style={styles.label}>سال تحصیلی</Text>
          <TextInput
            value={yearText}
            onChangeText={(text) => {
              setYearText(text);
              patch({ schoolYear: text.trim() ? text.trim() : null });
            }}
            placeholder="مثلاً ۱۴۰۴-۱۴۰۵"
            placeholderTextColor={theme.faint}
            onFocus={handleFocus}
            style={styles.input}
            returnKeyType="done"
          />
        </View>
      ) : null}
    </View>
  );
}

function createStyles(theme: ThemeTokens) {
  return StyleSheet.create({
  field: {
    marginBottom: theme.spacing.md + 2,
  },
  halfField: {
    flex: 1,
  },
  rowFields: {
    flexDirection: 'row-reverse',
    gap: theme.spacing.md,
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
    marginBottom: theme.spacing.sm,
  },
  chipWrap: {
    flexDirection: 'row-reverse',
    flexWrap: 'wrap',
    gap: theme.spacing.sm,
  },
  chip: {
    backgroundColor: theme.surface2,
    borderColor: theme.border,
    borderWidth: 1,
    borderRadius: theme.radius.pill,
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: theme.spacing.lg,
    paddingVertical: theme.spacing.sm + 2,
  },
  chipActive: {
    backgroundColor: theme.chipActive,
    borderColor: theme.chipActiveBorder,
  },
  chipText: {
    color: theme.text,
    fontFamily: theme.font.medium,
    fontSize: 14,
    lineHeight: 24,
    textAlign: 'right',
  },
  chipTextActive: {
    color: theme.text,
  },
  input: {
    backgroundColor: theme.surface2,
    borderColor: theme.border,
    borderWidth: 1,
    borderRadius: theme.radius.md,
    color: theme.text,
    fontFamily: theme.font.regular,
    fontSize: 15,
    lineHeight: 25,
    minHeight: 50,
    textAlign: 'right',
    paddingHorizontal: theme.spacing.md,
    paddingVertical: theme.spacing.sm + 2,
  },
  centerInput: {
    textAlign: 'center',
  },
  noteInput: {
    minHeight: 72,
    textAlignVertical: 'top',
  },
  });
}
