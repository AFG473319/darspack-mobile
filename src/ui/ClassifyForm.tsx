/**
 * Classification form (درس / فصل / نوع / برچسب / یادداشت), shared by the
 * import review and the edit screen. Fully controlled: the parent owns
 * the ClassifyValues draft.
 *
 * Fields are unboxed fills on the page colour — no border around every
 * control — and choice chips are full-size (44px minimum) so Persian
 * glyphs are never clipped by the control height.
 */
import { useMemo, useState } from 'react';
import type { JSX } from 'react';
import { StyleSheet, Text, TextInput, View } from 'react-native';
import { ALLOWED_KINDS } from '../core/types';
import type { FileKind } from '../core/types';
import { parseChapterLesson, parseTags } from '../library/classify';
import type { ClassifyValues } from '../library/classify';
import { Chip } from './controls';
import { FocusBar } from './motion';
import { useTheme } from './ThemeContext';
import type { ThemeTokens } from './theme';

export interface ClassifyFormProps {
  values: ClassifyValues;
  onChange: (next: ClassifyValues) => void;
  subjects: readonly string[];
  showName?: boolean;
  showSchoolYear?: boolean;
}

export function ClassifyForm({ values, onChange, subjects, showName, showSchoolYear }: ClassifyFormProps): JSX.Element {
  const { theme } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const [focus, setFocus] = useState<string | null>(null);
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
            onFocus={() => setFocus('name')}
            onBlur={() => setFocus(null)}
            style={styles.input}
            returnKeyType="done"
          />
          <FocusBar active={focus === 'name'} />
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
          onFocus={() => setFocus('subject')}
          onBlur={() => setFocus(null)}
          style={styles.input}
          returnKeyType="done"
        />
        <FocusBar active={focus === 'subject'} />
        <Text style={styles.hint}>یا از پیشنهادها انتخاب کنید؛ خالی یعنی بدون درس.</Text>
        <View style={styles.chipWrap}>
          <Chip
            label="بدون درس"
            active={values.subject === null}
            onPress={() => {
              setSubjectText('');
              patch({ subject: null });
            }}
          />
          {subjects.map((subject) => (
            <Chip
              key={subject}
              label={subject}
              active={values.subject === subject}
              onPress={() => {
                setSubjectText(subject);
                patch({ subject });
              }}
            />
          ))}
        </View>
      </View>

      <View style={styles.field}>
        <Text style={styles.label}>نوع فایل</Text>
        <View style={styles.chipWrap}>
          {ALLOWED_KINDS.map((kind: FileKind) => (
            <Chip key={kind} label={kind} active={values.kind === kind} onPress={() => patch({ kind })} />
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
            onFocus={() => setFocus('chapter')}
            onBlur={() => setFocus(null)}
            style={[styles.input, styles.centerInput]}
          />
          <FocusBar active={focus === 'chapter'} />
        </View>
        <View style={[styles.field, styles.halfField]}>
          <Text style={styles.label}>درس کتاب</Text>
          <TextInput
            value={values.lesson == null ? '' : String(values.lesson)}
            onChangeText={(text) => patch({ lesson: parseChapterLesson(text) })}
            placeholder="—"
            placeholderTextColor={theme.faint}
            keyboardType="number-pad"
            onFocus={() => setFocus('lesson')}
            onBlur={() => setFocus(null)}
            style={[styles.input, styles.centerInput]}
          />
          <FocusBar active={focus === 'lesson'} />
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
          onFocus={() => setFocus('tags')}
          onBlur={() => setFocus(null)}
          style={styles.input}
          returnKeyType="done"
        />
        <FocusBar active={focus === 'tags'} />
      </View>

      <View style={styles.field}>
        <Text style={styles.label}>یادداشت</Text>
        <TextInput
          value={values.note}
          onChangeText={(text) => patch({ note: text })}
          placeholder="یادداشت (اختیاری)"
          placeholderTextColor={theme.faint}
          style={[styles.input, styles.noteInput]}
          onFocus={() => setFocus('note')}
          onBlur={() => setFocus(null)}
          multiline
        />
        <FocusBar active={focus === 'note'} />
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
            onFocus={() => setFocus('year')}
            onBlur={() => setFocus(null)}
            style={styles.input}
            returnKeyType="done"
          />
          <FocusBar active={focus === 'year'} />
        </View>
      ) : null}
    </View>
  );
}

function createStyles(theme: ThemeTokens) {
  return StyleSheet.create({
    field: {
      marginBottom: theme.spacing.lg,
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
    centerInput: {
      textAlign: 'center',
    },
    noteInput: {
      minHeight: 76,
      textAlignVertical: 'top',
    },
  });
}
