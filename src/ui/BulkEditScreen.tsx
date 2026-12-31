/**
 * Bulk edit (ویرایش گروهی) with two modes:
 *
 * - «یکسان برای همه»: one set of values applied to every selected file
 *   (desktop bulk semantics: «بدون تغییر» leaves a field untouched).
 * - «تک‌تک»: each selected file gets its own classification form in an
 *   accordion list, so chapter/lesson can differ per file without
 *   leaving the screen. Only files actually touched are saved.
 */
import { useEffect, useRef, useState } from 'react';
import type { ComponentRef, JSX } from 'react';
import {
  Animated,
  Easing,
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
import { ltrRun } from './bidi';
import { ClassifyForm } from './ClassifyForm';
import { ConfirmSheet } from './ConfirmSheet';
import { bulkEditDirty } from './formDirty';
import { useUnsavedGuard } from './useUnsavedGuard';
import { Chip } from './controls';
import type { MeasurableTarget } from './keyboard';
import { useFocusedInputScroll, useKeyboardHeight } from './keyboard';
import { AnimatedPressable, FadeRise, FocusBar } from './motion';
import { useTheme } from './ThemeContext';
import type { ThemeTokens } from './theme';
import { stylesForTheme } from './styleCache';

export interface BulkEditScreenProps {
  files: LibraryFile[];
  subjects: readonly string[];
  onSaveSame: (values: BulkApplyValues) => void;
  onSavePerFile: (items: Array<{ id: number; values: ClassifyValues }>) => void;
  onBack: () => void;
  /** Optional starting mode for preview harnesses; omitted in the app. */
  initialMode?: EditMode;
  /** Optional starting discard-confirmation state for preview harnesses; omitted in the app. */
  initialConfirmDiscard?: boolean;
}

type SubjectMode = 'keep' | 'clear' | 'set';
type NumberMode = 'keep' | 'clear' | 'set';
type EditMode = 'same' | 'single';

/** Segmented mode button whose fill and label cross-fade on selection. */
function ModeButton({
  active,
  onPress,
  styles,
  label,
}: {
  active: boolean;
  onPress: () => void;
  styles: ReturnType<typeof createStyles>;
  label: string;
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
    outputRange: [theme.surface2, theme.text],
  });
  const color = anim.interpolate({
    inputRange: [0, 1],
    outputRange: [theme.muted, theme.background],
  });
  return (
    <Animated.View style={[styles.modeButton, { backgroundColor }]}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ selected: active }}
        onPress={onPress}
        style={styles.modeButtonPress}
      >
        <Animated.Text style={[styles.modeText, { color }]}>{label}</Animated.Text>
      </Pressable>
    </Animated.View>
  );
}

/** Accordion chevron that turns as its section opens and closes. */
function ExpandChevron({ expanded }: { expanded: boolean }): JSX.Element {
  const { theme } = useTheme();
  const anim = useRef(new Animated.Value(expanded ? 1 : 0)).current;
  useEffect(() => {
    Animated.spring(anim, {
      toValue: expanded ? 1 : 0,
      stiffness: 260,
      damping: 22,
      useNativeDriver: true,
    }).start();
  }, [expanded, anim]);
  const rotate = anim.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '180deg'] });
  return (
    <Animated.View style={{ transform: [{ rotate }] }}>
      <ChevronDown size={20} color={theme.muted} strokeWidth={2.2} />
    </Animated.View>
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
  const [focused, setFocused] = useState(false);
  return (
    <View style={[styles.field, styles.halfField]}>
      <Text style={styles.label}>{label}</Text>
      <View style={styles.chipWrap}>
        <Chip label="بدون تغییر" active={mode === 'keep'} onPress={() => onMode('keep')} />
        <Chip label="حذف" active={mode === 'clear'} onPress={() => onMode('clear')} />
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
          onFocus={(event) => {
            setFocused(true);
            onFieldFocus?.(event.currentTarget as MeasurableTarget);
          }}
          onBlur={() => setFocused(false)}
          style={styles.input}
        />
      ) : null}
      <FocusBar active={focused} />
    </View>
  );
}

function summaryOf(file: LibraryFile): string {
  const parts: string[] = [file.subject ? ltrRun(file.subject) : 'بدون درس'];
  if (file.chapter != null) parts.push(`فصل ${persianDigits(String(file.chapter))}`);
  if (file.lesson != null) parts.push(`درس ${persianDigits(String(file.lesson))}`);
  parts.push(file.kind ?? 'بدون نوع');
  return parts.join(' · ');
}

export function BulkEditScreen({ files, subjects, onSaveSame, onSavePerFile, onBack, initialMode, initialConfirmDiscard }: BulkEditScreenProps): JSX.Element {
  const { theme } = useTheme();
  const styles = stylesForTheme(createStyles, theme);

  const [focus, setFocus] = useState<string | null>(null);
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

  const unsaved = useUnsavedGuard(
    bulkEditDirty({
      subjectMode,
      subjectText,
      kind,
      chapterMode,
      chapterText,
      lessonMode,
      lessonText,
      yearClear,
      yearText,
      touchedCount: touched.size,
    }),
    onBack,
    initialConfirmDiscard,
  );

  return (
    <View style={styles.root}>
      <BackBar title="ویرایش گروهی" onBack={unsaved.requestBack} />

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
          <ModeButton label="یکسان برای همه" active={mode === 'same'} onPress={() => setMode('same')} styles={styles} />
          <ModeButton label="تک‌تک، فایل به فایل" active={mode === 'single'} onPress={() => setMode('single')} styles={styles} />
        </View>

        {mode === 'same' ? (
          <FadeRise>
            <View style={styles.field}>
              <Text style={styles.label}>درس</Text>
              <View style={styles.chipWrap}>
                <Chip label="بدون تغییر" active={subjectMode === 'keep'} onPress={() => setSubjectMode('keep')} />
                <Chip label="بدون درس" active={subjectMode === 'clear'} onPress={() => setSubjectMode('clear')} />
                <Chip label="درسی تازه" active={subjectMode === 'set'} onPress={() => setSubjectMode('set')} />
              </View>
              {subjectMode === 'set' ? (
                <>
                  <TextInput
                    value={subjectText}
                    onChangeText={setSubjectText}
                    placeholder="نام درس را بنویسید"
                    placeholderTextColor={theme.faint}
                    onFocus={(event) => {
                      setFocus('subject');
                      handleInputFocus(event);
                    }}
                    onBlur={() => setFocus(null)}
                    style={styles.input}
                    returnKeyType="done"
                  />
                  <FocusBar active={focus === 'subject'} />
                  <View style={styles.chipWrap}>
                    {subjects.map((subject) => (
                      <Chip
                        key={subject}
                        label={subject}
                        active={subjectText === subject}
                        onPress={() => setSubjectText(subject)}
                      />
                    ))}
                  </View>
                </>
              ) : null}
            </View>

            <View style={styles.field}>
              <Text style={styles.label}>نوع فایل</Text>
              <View style={styles.chipWrap}>
                <Chip label="بدون تغییر" active={kind === undefined} onPress={() => setKind(undefined)} />
                {ALLOWED_KINDS.map((k: FileKind) => (
                  <Chip key={k} label={k} active={kind === k} onPress={() => setKind(k)} />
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
                <Chip label="بدون تغییر" active={!yearClear && !yearText.trim()} onPress={() => { setYearClear(false); setYearText(''); }} />
                <Chip label="حذف" active={yearClear} onPress={() => { setYearClear(true); setYearText(''); }} />
              </View>
              {!yearClear ? (
                <TextInput
                  value={yearText}
                  onChangeText={setYearText}
                  placeholder="مثلاً ۱۴۰۴-۱۴۰۵ (خالی = بدون تغییر)"
                  placeholderTextColor={theme.faint}
                  onFocus={(event) => {
                    setFocus('year');
                    handleInputFocus(event);
                  }}
                  onBlur={() => setFocus(null)}
                  style={styles.input}
                  returnKeyType="done"
                />
              ) : null}
              <FocusBar active={focus === 'year'} />
            </View>
          </FadeRise>
        ) : (
          files.map((file, index) => {
            const expanded = expandedId === file.id;
            const draft = drafts.get(file.id) ?? draftFromFile(file);
            return (
              <FadeRise key={file.id} delay={Math.min(index, 8) * 40}>
              <View style={styles.fileBlock}>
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
                  <ExpandChevron expanded={expanded} />
                </Pressable>
                {expanded ? (
                  <View style={styles.fileForm}>
                    <FadeRise rise={8}>
                      <ClassifyForm
                        values={draft}
                        onChange={(next) => updateDraft(file.id, next)}
                        subjects={subjects}
                        showSchoolYear
                        onFieldFocus={focusScroll.onFieldFocus}
                      />
                    </FadeRise>
                  </View>
                ) : null}
              </View>
              </FadeRise>
            );
          })
        )}
      </ScrollView>

      {keyboardHeight === 0 ? (
        <View style={styles.footer}>
          <AnimatedPressable
            onPress={mode === 'same' ? handleSaveSame : handleSavePerFile}
            style={styles.saveButton}
          >
            <Text style={styles.saveText}>
              {mode === 'same'
                ? 'اعمال روی انتخاب‌ها'
                : `ذخیرهٔ فایل‌های تغییرکرده (${persianDigits(String(touched.size))})`}
            </Text>
          </AnimatedPressable>
        </View>
      ) : null}

      <ConfirmSheet
        visible={unsaved.confirmOpen}
        title="تغییرات ذخیره نشده‌اند"
        message="تغییرات این فایل‌ها ذخیره نشده است؛ با برگشتن از دست می‌روند."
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
      paddingTop: theme.spacing.lg,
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
      borderRadius: theme.radius.md,
      padding: theme.spacing.xs,
      gap: theme.spacing.xs,
      marginBottom: theme.spacing.lg,
    },
    modeButton: {
      flex: 1,
      minHeight: 48,
      borderRadius: theme.radius.sm + 2,
      overflow: 'hidden',
    },
    modeButtonPress: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
    },
    modeText: {
      fontFamily: theme.font.semiBold,
      fontSize: 13.5,
      lineHeight: 23,
      textAlign: 'center',
    },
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
    chipWrap: {
      flexDirection: 'row-reverse',
      flexWrap: 'wrap',
      gap: theme.spacing.sm,
      marginBottom: theme.spacing.sm,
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
      marginBottom: theme.spacing.sm,
    },
    fileBlock: {
      borderBottomColor: theme.borderSoft,
      borderBottomWidth: 1,
    },
    fileHeader: {
      flexDirection: 'row-reverse',
      alignItems: 'center',
      gap: theme.spacing.sm,
      minHeight: 64,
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
      paddingTop: theme.spacing.md,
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
