/**
 * Classification form (درس / فصل / نوع / برچسب / یادداشت), shared by the
 * import review and the edit screen. Fully controlled: the parent owns
 * the ClassifyValues draft.
 *
 * Fields are unboxed fills on the page colour — no border around every
 * control — and choice chips are full-size (44px minimum) so Persian
 * glyphs are never clipped by the control height.
 */
import { useState } from 'react';
import type { JSX } from 'react';
import { StyleSheet, Text, TextInput, View } from 'react-native';
import type { MeasurableTarget } from './keyboard';
import { ALLOWED_KINDS } from '../core/types';
import type { FileKind } from '../core/types';
import { classifyLimitIssueMessage, parseChapterLesson, parseTags } from '../library/classify';
import {
  MAX_CATALOG_FIELD_CHARS,
  MAX_CATALOG_NAME_CHARS,
  MAX_CATALOG_NOTE_CHARS,
  MAX_CATALOG_TAG_CHARS,
  MAX_CATALOG_TAGS,
} from '../library/catalog';
import type { ClassifyValues } from '../library/classify';
import { Chip } from './controls';
import { FocusBar } from './motion';
import { useTheme } from './ThemeContext';
import type { ThemeTokens } from './theme';
import { stylesForTheme } from './styleCache';

export interface ClassifyFormProps {
  values: ClassifyValues;
  onChange: (next: ClassifyValues) => void;
  subjects: readonly string[];
  showName?: boolean;
  showSchoolYear?: boolean;
  /** Notified with the focused input so the host scroll view can reveal it. */
  onFieldFocus?: (target: MeasurableTarget) => void;
}

export function ClassifyForm({ values, onChange, subjects, showName, showSchoolYear, onFieldFocus }: ClassifyFormProps): JSX.Element {
  const { theme } = useTheme();
  const styles = stylesForTheme(createStyles, theme);
  const [focus, setFocus] = useState<string | null>(null);
  // Focus both raises this field's underline and lets the host scroll
  // view reveal the field above the keyboard.
  const handleFieldFocus =
    (field: string) =>
    (event: { currentTarget: unknown }): void => {
      setFocus(field);
      onFieldFocus?.(event.currentTarget as MeasurableTarget);
    };
  const [subjectText, setSubjectText] = useState(values.subject ?? '');
  const [tagsText, setTagsText] = useState(values.tags.join('، '));
  const [yearText, setYearText] = useState(values.schoolYear ?? '');
  // Keep the digits being typed locally: parseChapterLesson returns
  // null for an intermediate or out-of-range value, and writing that
  // null back to the input would clear it mid-edit.
  const [chapterText, setChapterText] = useState(values.chapter == null ? '' : String(values.chapter));
  const [lessonText, setLessonText] = useState(values.lesson == null ? '' : String(values.lesson));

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
            maxLength={MAX_CATALOG_NAME_CHARS}
            onFocus={handleFieldFocus('name')}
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
          maxLength={MAX_CATALOG_FIELD_CHARS}
          onChangeText={(text) => {
            setSubjectText(text);
            patch({ subject: text.trim() ? text.trim() : null });
          }}
          placeholder="نام درس را بنویسید"
          placeholderTextColor={theme.faint}
          onFocus={handleFieldFocus('subject')}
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
            value={chapterText}
            onChangeText={(text) => {
              setChapterText(text);
              patch({ chapter: parseChapterLesson(text) });
            }}
            placeholder="—"
            placeholderTextColor={theme.faint}
            keyboardType="number-pad"
            onFocus={handleFieldFocus('chapter')}
            onBlur={() => {
              setFocus(null);
              const parsed = parseChapterLesson(chapterText);
              setChapterText(parsed == null ? '' : String(parsed));
            }}
            style={[styles.input, styles.centerInput]}
          />
          <FocusBar active={focus === 'chapter'} />
        </View>
        <View style={[styles.field, styles.halfField]}>
          <Text style={styles.label}>درس کتاب</Text>
          <TextInput
            value={lessonText}
            onChangeText={(text) => {
              setLessonText(text);
              patch({ lesson: parseChapterLesson(text) });
            }}
            placeholder="—"
            placeholderTextColor={theme.faint}
            keyboardType="number-pad"
            onFocus={handleFieldFocus('lesson')}
            onBlur={() => {
              setFocus(null);
              const parsed = parseChapterLesson(lessonText);
              setLessonText(parsed == null ? '' : String(parsed));
            }}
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
          maxLength={MAX_CATALOG_TAGS * (MAX_CATALOG_TAG_CHARS + 2)}
          placeholder="با ویرگول جدا کنید"
          placeholderTextColor={theme.faint}
          onFocus={handleFieldFocus('tags')}
          onBlur={() => setFocus(null)}
          style={styles.input}
          returnKeyType="done"
        />
        <FocusBar active={focus === 'tags'} />
        {values.tags.length > MAX_CATALOG_TAGS || values.tags.some((tag) => tag.length > MAX_CATALOG_TAG_CHARS) ? (
          <Text style={styles.limitWarning}>
            {values.tags.length > MAX_CATALOG_TAGS
              ? classifyLimitIssueMessage('tagsCount')
              : classifyLimitIssueMessage('tagLength')}
          </Text>
        ) : null}
      </View>

      <View style={styles.field}>
        <Text style={styles.label}>یادداشت</Text>
        <TextInput
          value={values.note}
          onChangeText={(text) => patch({ note: text })}
          maxLength={MAX_CATALOG_NOTE_CHARS}
          placeholder="یادداشت (اختیاری)"
          placeholderTextColor={theme.faint}
          onFocus={handleFieldFocus('note')}
          onBlur={() => setFocus(null)}
          style={[styles.input, styles.noteInput]}
          multiline
        />
        <FocusBar active={focus === 'note'} />
      </View>

      {showSchoolYear ? (
        <View style={styles.field}>
          <Text style={styles.label}>سال تحصیلی</Text>
          <TextInput
            value={yearText}
            maxLength={MAX_CATALOG_FIELD_CHARS}
            onChangeText={(text) => {
              setYearText(text);
              patch({ schoolYear: text.trim() ? text.trim() : null });
            }}
            placeholder="مثلاً ۱۴۰۴-۱۴۰۵"
            placeholderTextColor={theme.faint}
            onFocus={handleFieldFocus('year')}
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
    limitWarning: {
      color: theme.accent,
      fontFamily: theme.font.regular,
      fontSize: 12,
      lineHeight: 20,
      textAlign: 'right',
      marginTop: theme.spacing.sm,
    },
    noteInput: {
      minHeight: 76,
      textAlignVertical: 'top',
    },
  });
}
