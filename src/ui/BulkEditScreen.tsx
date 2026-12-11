/**
 * Bulk edit (ویرایش گروهی) with two modes:
 *
 * - «یکسان برای همه»: one set of values applied to every selected file
 *   (desktop bulk semantics: «بدون تغییر» leaves a field untouched).
 * - «تک‌تک»: each selected file gets its own classification form in an
 *   accordion list, so chapter/lesson can differ per file without
 *   leaving the screen. Only files actually touched are saved.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ComponentRef, JSX } from 'react';
import {
  Animated,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { ChevronDown } from 'lucide-react-native';
import { formatBytes } from '../core/format';
import { persianDigits } from '../core/normalize';
import { ALLOWED_KINDS } from '../core/types';
import type { FileKind, LibraryFile } from '../core/types';
import { draftFromFile, parseChapterLesson } from '../library/classify';
import type { BulkApplyValues, ClassifyValues } from '../library/classify';
import { BackBar } from './BackBar';
import { ClassifyForm } from './ClassifyForm';
import type { MeasurableTarget } from './keyboard';
import { useFocusedInputScroll, useKeyboardHeight } from './keyboard';
import { useTheme } from './ThemeContext';
import type { ThemeTokens } from './theme';

export interface BulkEditScreenProps {
  files: LibraryFile[];
  subjects: readonly string[];
  onSaveSame: (values: BulkApplyValues) => void;
  onSavePerFile: (items: Array<{ id: number; values: ClassifyValues }>) => void;
  onBack: () => void;
  /** Optional starting mode for preview harnesses; omitted in the app. */
  initialMode?: EditMode;
}

type SubjectMode = 'keep' | 'clear' | 'set';
type NumberMode = 'keep' | 'clear' | 'set';
type EditMode = 'same' | 'single';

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

function NumberField({
  label,
  mode,
  onMode,
  text,
  onText,
  styles,
  faint,
  onFieldFocus,
}: {
  label: string;
  mode: NumberMode;
  onMode: (mode: NumberMode) => void;
  text: string;
  onText: (text: string) => void;
  styles: ReturnType<typeof createStyles>;
  faint: string;
  onFieldFocus?: (target: MeasurableTarget) => void;
}): JSX.Element {
  return (
    <View style={[styles.field, styles.halfField]}>
      <Text style={styles.label}>{label}</Text>
      <View style={styles.chipWrap}>
        <Chip label="بدون تغییر" active={mode === 'keep'} onPress={() => onMode('keep')} styles={styles} />
        <Chip label="حذف" active={mode === 'clear'} onPress={() => onMode('clear')} styles={styles} />
      </View>
      {mode !== 'clear' ? (
        <TextInput
          value={text}
          onChangeText={(value) => {
            onText(value);
            onMode(value.trim() ? 'set' : 'keep');
          }}
          placeholder="—"
          placeholderTextColor={faint}
          keyboardType="number-pad"
          onFocus={
            onFieldFocus
              ? (event: { currentTarget: unknown }) =>
                  onFieldFocus(event.currentTarget as MeasurableTarget)
              : undefined
          }
          style={styles.input}
        />
      ) : null}
    </View>
  );
}

/** Fade/rise entrance for an expanded per-file editor card. */
function FadeIn({ delay, children }: { delay: number; children: React.ReactNode }): JSX.Element {
  const anim = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    anim.setValue(0);
    Animated.timing(anim, { toValue: 1, duration: 220, delay, useNativeDriver: true }).start();
  }, [anim, delay]);
  return (
    <Animated.View
      style={{
        opacity: anim,
        transform: [
          {
            translateY: anim.interpolate({
              inputRange: [0, 1],
              outputRange: [10, 0],
            }),
          },
        ],
      }}
    >
      {children}
    </Animated.View>
  );
}

function summaryOf(file: LibraryFile): string {
  const parts: string[] = [file.subject ?? 'بدون درس'];
  if (file.chapter != null) parts.push(`فصل ${persianDigits(String(file.chapter))}`);
  if (file.lesson != null) parts.push(`درس ${persianDigits(String(file.lesson))}`);
  parts.push(file.kind ?? 'بدون نوع');
  return parts.join(' · ');
}

export function BulkEditScreen({ files, subjects, onSaveSame, onSavePerFile, onBack, initialMode }: BulkEditScreenProps): JSX.Element {
  const { theme } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);

  const [mode, setMode] = useState<EditMode>(initialMode ?? 'same');
  const [subjectMode, setSubjectMode] = useState<SubjectMode>('keep');
  const [subjectText, setSubjectText] = useState('');
  const [kind, setKind] = useState<FileKind | undefined>(undefined);
  const [chapterMode, setChapterMode] = useState<NumberMode>('keep');
  const [chapterText, setChapterText] = useState('');
  const [lessonMode, setLessonMode] = useState<NumberMode>('keep');
  const [lessonText, setLessonText] = useState('');
  const [yearText, setYearText] = useState('');
  const [yearClear, setYearClear] = useState(false);

  const [drafts, setDrafts] = useState<Map<number, ClassifyValues>>(() => {
    const map = new Map<number, ClassifyValues>();
    for (const file of files) map.set(file.id, draftFromFile(file));
    return map;
  });
  const [touched, setTouched] = useState<ReadonlySet<number>>(new Set());
  const [expandedId, setExpandedId] = useState<number | null>(files[0]?.id ?? null);
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const keyboardHeight = useKeyboardHeight();
  const focusScroll = useFocusedInputScroll(scrollRef, keyboardHeight);
  const handleInputFocus = (event: { currentTarget: unknown }): void =>
    focusScroll.onFieldFocus(event.currentTarget as MeasurableTarget);

  const handleSaveSame = (): void => {
    onSaveSame({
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

  const handleSavePerFile = (): void => {
    const items: Array<{ id: number; values: ClassifyValues }> = [];
    for (const id of touched) {
      const values = drafts.get(id);
      if (values) items.push({ id, values });
    }
    onSavePerFile(items);
  };

  const updateDraft = (id: number, next: ClassifyValues): void => {
    setDrafts((prev) => new Map(prev).set(id, next));
    setTouched((prev) => new Set(prev).add(id));
  };

  return (
    <View style={styles.root}>
      <BackBar title="ویرایش گروهی" onBack={onBack} />

      <ScrollView
        ref={scrollRef}
        onScroll={focusScroll.onScroll}
        scrollEventThrottle={16}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={[styles.content, { paddingBottom: theme.spacing.xl + keyboardHeight }]}
        showsVerticalScrollIndicator={false}
      >
        <Text style={styles.intro}>
          {persianDigits(String(files.length))} فایل انتخاب شده است. «یکسان برای همه» یک تغییر را
          روی همه اعمال می‌کند؛ «تک‌تک» برای هر فایل فرم خودش را باز می‌کند تا فصل و درس هر فایل
          جدا تنظیم شود.
        </Text>

        <View style={styles.modeRow}>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ selected: mode === 'same' }}
            onPress={() => setMode('same')}
            style={[styles.modeButton, mode === 'same' ? styles.modeButtonActive : null]}
          >
            <Text style={[styles.modeText, mode === 'same' ? styles.modeTextActive : null]}>
              یکسان برای همه
            </Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ selected: mode === 'single' }}
            onPress={() => setMode('single')}
            style={[styles.modeButton, mode === 'single' ? styles.modeButtonActive : null]}
          >
            <Text style={[styles.modeText, mode === 'single' ? styles.modeTextActive : null]}>
              تک‌تک، فایل به فایل
            </Text>
          </Pressable>
        </View>

        {mode === 'same' ? (
          <FadeIn delay={0}>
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
                    onFocus={handleInputFocus}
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
                onFieldFocus={focusScroll.onFieldFocus}
              />
              <NumberField
                label="درس کتاب"
                mode={lessonMode}
                onMode={setLessonMode}
                text={lessonText}
                onText={setLessonText}
                styles={styles}
                faint={theme.faint}
                onFieldFocus={focusScroll.onFieldFocus}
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
                  onChangeText={setYearText}
                  placeholder="مثلاً ۱۴۰۴-۱۴۰۵ (خالی = بدون تغییر)"
                  placeholderTextColor={theme.faint}
                  onFocus={handleInputFocus}
                  style={styles.input}
                  returnKeyType="done"
                />
              ) : null}
            </View>
          </FadeIn>
        ) : (
          files.map((file, index) => {
            const expanded = expandedId === file.id;
            const draft = drafts.get(file.id) ?? draftFromFile(file);
            return (
              <FadeIn key={file.id} delay={Math.min(index, 6) * 50}>
                <View style={[styles.fileCard, expanded ? styles.fileCardActive : null]}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ expanded }}
                    onPress={() => setExpandedId(expanded ? null : file.id)}
                    style={styles.fileHeader}
                  >
                    <View style={styles.fileHeaderText}>
                      <Text style={styles.fileName} numberOfLines={1}>
                        {file.name}
                      </Text>
                      <Text style={styles.fileSummary} numberOfLines={1}>
                        {touched.has(file.id) ? 'تغییر کرده — ' : ''}
                        {summaryOf(file)} · {formatBytes(file.size)}
                      </Text>
                    </View>
                    <ChevronDown
                      size={20}
                      color={theme.muted}
                      strokeWidth={2.2}
                      style={{ transform: [{ rotate: expanded ? '180deg' : '0deg' }] }}
                    />
                  </Pressable>
                  {expanded ? (
                    <View style={styles.fileForm}>
                      <ClassifyForm
                        values={draft}
                        onChange={(next) => updateDraft(file.id, next)}
                        subjects={subjects}
                        showSchoolYear
                        onFieldFocus={focusScroll.onFieldFocus}
                      />
                    </View>
                  ) : null}
                </View>
              </FadeIn>
            );
          })
        )}
      </ScrollView>

      {keyboardHeight === 0 ? (
        <View style={styles.footer}>
          <Pressable
            accessibilityRole="button"
            onPress={mode === 'same' ? handleSaveSame : handleSavePerFile}
            style={({ pressed }) => [styles.saveButton, pressed ? styles.savePressed : null]}
          >
            <Text style={styles.saveText}>
              {mode === 'same'
                ? 'اعمال روی انتخاب‌ها'
                : `ذخیرهٔ فایل‌های تغییرکرده (${persianDigits(String(touched.size))})`}
            </Text>
          </Pressable>
        </View>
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
    modeRow: {
      flexDirection: 'row-reverse',
      backgroundColor: theme.surface2,
      borderColor: theme.border,
      borderWidth: 1,
      borderRadius: theme.radius.md,
      padding: theme.spacing.xs,
      gap: theme.spacing.xs,
      marginBottom: theme.spacing.lg,
    },
    modeButton: {
      flex: 1,
      minHeight: 48,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: theme.radius.sm,
    },
    modeButtonActive: {
      backgroundColor: theme.accent,
    },
    modeText: {
      color: theme.muted,
      fontFamily: theme.font.semiBold,
      fontSize: 13.5,
      lineHeight: 23,
      textAlign: 'center',
    },
    modeTextActive: {
      color: theme.onAccent,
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
    fileCard: {
      backgroundColor: theme.surface,
      borderColor: theme.border,
      borderWidth: 1,
      borderRadius: theme.radius.md,
      marginBottom: theme.spacing.sm + 2,
      overflow: 'hidden',
    },
    fileCardActive: {
      borderColor: theme.accent,
    },
    fileHeader: {
      flexDirection: 'row-reverse',
      alignItems: 'center',
      gap: theme.spacing.sm,
      minHeight: 64,
      paddingHorizontal: theme.spacing.md,
      paddingVertical: theme.spacing.sm,
    },
    fileHeaderText: {
      flex: 1,
      minWidth: 0,
    },
    fileName: {
      color: theme.text,
      fontFamily: theme.font.semiBold,
      fontSize: 14.5,
      lineHeight: 25,
      textAlign: 'right',
    },
    fileSummary: {
      color: theme.muted,
      fontFamily: theme.font.regular,
      fontSize: 12.5,
      lineHeight: 21,
      textAlign: 'right',
      marginTop: 2,
    },
    fileForm: {
      borderTopColor: theme.borderSoft,
      borderTopWidth: 1,
      paddingHorizontal: theme.spacing.md,
      paddingTop: theme.spacing.md,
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
