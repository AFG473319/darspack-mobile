/**
 * Bulk edit (ویرایش گروهی): apply subject/kind/chapter/lesson/school
 * year to every selected file at once. Mirrors the desktop bulk
 * dialog's «بدون تغییر» (no-change) sentinel: fields left untouched
 * keep each file's own value; explicit clear chips remove a field.
 */
import { useMemo, useState } from 'react';
import type { JSX } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { persianDigits } from '../core/normalize';
import { ALLOWED_KINDS } from '../core/types';
import type { FileKind } from '../core/types';
import { parseChapterLesson } from '../library/classify';
import type { BulkApplyValues } from '../library/classify';
import { BackBar } from './BackBar';
import { useTheme } from './ThemeContext';
import type { ThemeTokens } from './theme';

export interface BulkEditScreenProps {
  count: number;
  subjects: readonly string[];
  onSave: (values: BulkApplyValues) => void;
  onBack: () => void;
}

type SubjectMode = 'keep' | 'clear' | 'set';
type NumberMode = 'keep' | 'clear' | 'set';

function Chip({
  label,
  active,
  onPress,
  styles,
}: {
  label: string;
  active: boolean;
  onPress: () => void;
  styles: ReturnType<typeof createStyles>;
}): JSX.Element {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      onPress={onPress}
      style={[styles.chip, active ? styles.chipActive : null]}
    >
      <Text style={styles.chipText}>{label}</Text>
    </Pressable>
  );
}

export function BulkEditScreen({ count, subjects, onSave, onBack }: BulkEditScreenProps): JSX.Element {
  const { theme } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);

  const [subjectMode, setSubjectMode] = useState<SubjectMode>('keep');
  const [subjectText, setSubjectText] = useState('');
  const [kind, setKind] = useState<FileKind | undefined>(undefined);
  const [chapterMode, setChapterMode] = useState<NumberMode>('keep');
  const [chapterText, setChapterText] = useState('');
  const [lessonMode, setLessonMode] = useState<NumberMode>('keep');
  const [lessonText, setLessonText] = useState('');
  const [yearText, setYearText] = useState('');
  const [yearClear, setYearClear] = useState(false);

  const handleSave = (): void => {
    onSave({
      subject:
        subjectMode === 'keep'
          ? undefined
          : subjectMode === 'clear'
            ? null
            : subjectText.trim() || null,
      chapter:
        chapterMode === 'keep' ? undefined : chapterMode === 'clear' ? null : parseChapterLesson(chapterText),
      lesson:
        lessonMode === 'keep' ? undefined : lessonMode === 'clear' ? null : parseChapterLesson(lessonText),
      kind,
      schoolYear: yearClear ? null : yearText.trim() ? yearText.trim() : undefined,
    });
  };

  return (
    <View style={styles.root}>
      <BackBar title="ویرایش گروهی" onBack={onBack} />

      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        <Text style={styles.intro}>
          تغییرات روی {persianDigits(String(count))} فایل انتخاب‌شده اعمال می‌شود. فیلدهایی که
          روی «بدون تغییر» بمانند برای هر فایل سر جای خود می‌مانند.
        </Text>

        <View style={styles.field}>
          <Text style={styles.label}>درس</Text>
          <View style={styles.chipWrap}>
            <Chip label="بدون تغییر" active={subjectMode === 'keep'} onPress={() => setSubjectMode('keep')} styles={styles} />
            <Chip label="بدون درس" active={subjectMode === 'clear'} onPress={() => setSubjectMode('clear')} styles={styles} />
            <Chip label="درسی تازه" active={subjectMode === 'set'} onPress={() => setSubjectMode('set')} styles={styles} />
          </View>
          {subjectMode === 'set' ? (
            <>
              <TextInput
                value={subjectText}
                onChangeText={setSubjectText}
                placeholder="نام درس را بنویسید"
                placeholderTextColor={theme.faint}
                style={styles.input}
                returnKeyType="done"
              />
              <View style={styles.chipWrap}>
                {subjects.map((subject) => (
                  <Chip
                    key={subject}
                    label={subject}
                    active={subjectText === subject}
                    onPress={() => setSubjectText(subject)}
                    styles={styles}
                  />
                ))}
              </View>
            </>
          ) : null}
        </View>

        <View style={styles.field}>
          <Text style={styles.label}>نوع فایل</Text>
          <View style={styles.chipWrap}>
            <Chip label="بدون تغییر" active={kind === undefined} onPress={() => setKind(undefined)} styles={styles} />
            {ALLOWED_KINDS.map((k: FileKind) => (
              <Chip key={k} label={k} active={kind === k} onPress={() => setKind(k)} styles={styles} />
            ))}
          </View>
        </View>

        <View style={styles.rowFields}>
          <NumberField
            label="فصل"
            mode={chapterMode}
            onMode={setChapterMode}
            text={chapterText}
            onText={setChapterText}
            styles={styles}
            faint={theme.faint}
          />
          <NumberField
            label="درس کتاب"
            mode={lessonMode}
            onMode={setLessonMode}
            text={lessonText}
            onText={setLessonText}
            styles={styles}
            faint={theme.faint}
          />
        </View>

        <View style={styles.field}>
          <Text style={styles.label}>سال تحصیلی</Text>
          <View style={styles.chipWrap}>
            <Chip label="بدون تغییر" active={!yearClear && !yearText.trim()} onPress={() => { setYearClear(false); setYearText(''); }} styles={styles} />
            <Chip label="حذف" active={yearClear} onPress={() => { setYearClear(true); setYearText(''); }} styles={styles} />
          </View>
          {!yearClear ? (
            <TextInput
              value={yearText}
              onChangeText={(text) => { setYearText(text); }}
              placeholder="مثلاً ۱۴۰۴-۱۴۰۵ (خالی = بدون تغییر)"
              placeholderTextColor={theme.faint}
              style={styles.input}
              returnKeyType="done"
            />
          ) : null}
        </View>
      </ScrollView>

      <View style={styles.footer}>
        <Pressable
          accessibilityRole="button"
          onPress={handleSave}
          style={({ pressed }) => [styles.saveButton, pressed ? styles.savePressed : null]}
        >
          <Text style={styles.saveText}>اعمال روی انتخاب‌ها</Text>
        </Pressable>
      </View>
    </View>
  );
}

function NumberField({
  label,
  mode,
  onMode,
  text,
  onText,
  styles,
  faint,
}: {
  label: string;
  mode: NumberMode;
  onMode: (mode: NumberMode) => void;
  text: string;
  onText: (text: string) => void;
  styles: ReturnType<typeof createStyles>;
  faint: string;
}): JSX.Element {
  return (
    <View style={[styles.field, styles.halfField]}>
      <Text style={styles.label}>{label}</Text>
      <View style={styles.chipWrap}>
        <Chip label="بدون تغییر" active={mode === 'keep'} onPress={() => onMode('keep')} styles={styles} />
        <Chip label="حذف" active={mode === 'clear'} onPress={() => onMode('clear')} styles={styles} />
      </View>
      {mode === 'set' || mode === 'keep' ? (
        <TextInput
          value={text}
          onChangeText={(value) => {
            onText(value);
            onMode(value.trim() ? 'set' : 'keep');
          }}
          placeholder="—"
          placeholderTextColor={faint}
          keyboardType="number-pad"
          style={styles.input}
        />
      ) : null}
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
    intro: {
      color: theme.muted,
      fontFamily: theme.font.regular,
      fontSize: 13.5,
      lineHeight: 24,
      textAlign: 'right',
      marginBottom: theme.spacing.md,
    },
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
    chipWrap: {
      flexDirection: 'row-reverse',
      flexWrap: 'wrap',
      gap: theme.spacing.sm,
      marginBottom: theme.spacing.sm,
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
      marginBottom: theme.spacing.sm,
    },
    footer: {
      paddingHorizontal: theme.spacing.lg,
      paddingVertical: theme.spacing.md,
      borderTopColor: theme.borderSoft,
      borderTopWidth: 1,
      backgroundColor: theme.surface,
    },
    saveButton: {
      backgroundColor: theme.accent,
      borderRadius: theme.radius.md,
      alignItems: 'center',
      justifyContent: 'center',
      minHeight: 54,
    },
    savePressed: {
      opacity: 0.85,
    },
    saveText: {
      color: theme.onAccent,
      fontFamily: theme.font.bold,
      fontSize: 15.5,
      lineHeight: 26,
      textAlign: 'right',
    },
  });
}
