/**
 * Import review: classify every freshly imported file before finishing.
 *
 * Files are already copied into the library and saved unclassified;
 * this screen edits their records in place. Leaving without saving
 * (back button included) keeps them unclassified — they stay visible
 * under the «بدون درس» filter until classified. Suggestions from the
 * file name pre-fill each form but are only applied on save.
 */
import { useMemo, useRef, useState } from 'react';
import type { ComponentRef, JSX } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { formatBytes } from '../core/format';
import { persianDigits } from '../core/normalize';
import type { LibraryFile } from '../core/types';
import type { FileIssue } from '../core/dedupe';
import { confidenceBand } from '../core/detect';
import type { DetectionResult } from '../core/detect';
import { draftFromDetection, suggestionDraft } from '../library/classify';
import type { ClassifyValues } from '../library/classify';
import type { LearnedHint } from '../core/suggest';
import { BackBar } from './BackBar';
import { ltrRun } from './bidi';
import { ClassifyForm } from './ClassifyForm';
import { ConfirmSheet } from './ConfirmSheet';
import { classifyDraftsDirty } from './formDirty';
import { useUnsavedGuard } from './useUnsavedGuard';
import { useFocusedInputScroll, useKeyboardHeight } from './keyboard';
import { AnimatedPressable, FadeRise } from './motion';
import { useTheme } from './ThemeContext';
import type { ThemeTokens } from './theme';
import { stylesForTheme } from './styleCache';

export interface ImportReviewScreenProps {
  files: LibraryFile[];
  subjects: readonly string[];
  issues: Map<number, FileIssue>;
  detections: Map<number, DetectionResult>;
  learned: Record<string, LearnedHint>;
  onSaveAll: (drafts: Map<number, ClassifyValues>) => void;
  onBack: () => void;
  /** Optional starting discard-confirmation state for preview harnesses; omitted in the app. */
  initialConfirmDiscard?: boolean;
}

function detectionHint(det: DetectionResult): string | null {
  const parts: string[] = [];
  if (det.subject) parts.push(ltrRun(det.subject));
  if (det.chapter !== null) parts.push(`فصل ${persianDigits(String(det.chapter))}`);
  if (det.lesson !== null) parts.push(`درس ${persianDigits(String(det.lesson))}`);
  if (det.kind) parts.push(det.kind);
  if (parts.length === 0) return null;
  const band = confidenceBand(det.confidence);
  const bandFa =
    band === 'high'
      ? 'احتمال بالا'
      : band === 'medium'
        ? 'احتمال متوسط'
        : band === 'low'
          ? 'احتمال پایین'
          : '';
  const sourceFa = det.source === 'content' ? 'از متن فایل' : 'از نام فایل';
  return `تشخیص: ${parts.join(' · ')} — ${sourceFa}${bandFa ? ` (${bandFa})` : ''}`;
}

function suggestionHint(draft: ClassifyValues): string | null {
  const parts: string[] = [];
  if (draft.subject) parts.push(ltrRun(draft.subject));
  if (draft.chapter != null) parts.push(`فصل ${persianDigits(String(draft.chapter))}`);
  if (draft.lesson != null) parts.push(`درس ${persianDigits(String(draft.lesson))}`);
  if (draft.kind) parts.push(draft.kind);
  return parts.length > 0 ? parts.join(' · ') : null;
}

export function ImportReviewScreen({ files, subjects, issues, detections, learned, onSaveAll, onBack, initialConfirmDiscard }: ImportReviewScreenProps): JSX.Element {
  const { theme } = useTheme();
  const styles = stylesForTheme(createStyles, theme);
  const initialDrafts = useMemo(() => {
    const drafts = new Map<number, ClassifyValues>();
    for (const file of files) {
      drafts.set(file.id, draftFromDetection(file.name, subjects, detections.get(file.id) ?? null, learned));
    }
    return drafts;
    // Suggestions are computed once, when the review opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const [drafts, setDrafts] = useState<Map<number, ClassifyValues>>(initialDrafts);
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const keyboardHeight = useKeyboardHeight();
  const focusScroll = useFocusedInputScroll(scrollRef, keyboardHeight);

  const updateDraft = (id: number, next: ClassifyValues): void => {
    setDrafts((prev) => {
      const copy = new Map(prev);
      copy.set(id, next);
      return copy;
    });
  };

  const unsaved = useUnsavedGuard(classifyDraftsDirty(initialDrafts, drafts), onBack, initialConfirmDiscard);

  return (
    <View style={styles.root}>
      <BackBar title="دسته‌بندی فایل‌های تازه" onBack={unsaved.requestBack} />

      <ScrollView
        ref={scrollRef}
        onScroll={focusScroll.onScroll}
        scrollEventThrottle={16}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={[styles.content, { paddingBottom: theme.spacing.xl + keyboardHeight }]}
        showsVerticalScrollIndicator={false}
      >
        <Text style={styles.intro}>
          {persianDigits(String(files.length))} فایل به کتابخانه اضافه شد. برای هر فایل درس و نوعش را
          انتخاب کن و «ذخیره» را بزن؛ اگر الآن نمی‌خواهی، برگرد — فایل‌ها بدون درس می‌مانند و بعداً
          می‌توانی دسته‌بندی‌شان کنی.
        </Text>

        {files.map((file, index) => {
          const draft = drafts.get(file.id) ?? suggestionDraft(file.name, subjects, learned);
          const detection = detections.get(file.id);
          const hint =
            (detection ? detectionHint(detection) : null) ??
            suggestionHint(suggestionDraft(file.name, subjects, learned));
          const issue = issues.get(file.id);
          return (
            <FadeRise key={file.id} delay={Math.min(index, 6) * 60}>
            <View style={styles.fileBlock}>
              <Text style={styles.fileName} numberOfLines={2}>
                {file.name}
              </Text>
              <Text style={styles.fileMeta}>{formatBytes(file.size)}</Text>
              {hint ? (
                <Text style={styles.hint}>
                  {hint.startsWith('تشخیص') ? hint : `پیشنهاد از نام فایل: ${hint}`}
                </Text>
              ) : null}
              {issue ? (
                <Text style={styles.issue}>
                  {issue.kind === 'duplicate'
                    ? 'این فایل محتوای تکراری دارد (با فایل دیگری یکسان است).'
                    : 'فایلی هم‌نام با محتوای متفاوت در کتابخانه هست.'}
                </Text>
              ) : null}
              <ClassifyForm
                values={draft}
                onChange={(next) => updateDraft(file.id, next)}
                subjects={subjects}
                showSchoolYear
                onFieldFocus={focusScroll.onFieldFocus}
              />
            </View>
            </FadeRise>
          );
        })}
      </ScrollView>

      {keyboardHeight === 0 ? (
        <View style={styles.footer}>
          <AnimatedPressable onPress={() => onSaveAll(drafts)} style={styles.saveButton}>
            <Text style={styles.saveText}>ذخیره و پایان</Text>
          </AnimatedPressable>
        </View>
      ) : null}

      <ConfirmSheet
        visible={unsaved.confirmOpen}
        title="تغییرات ذخیره نشده‌اند"
        message="دسته‌بندی‌هایی که وارد کرده‌ای ذخیره نشده است؛ با برگشتن، فایل‌ها بدون درس می‌مانند و بعداً می‌توانی دسته‌بندی‌شان کنی."
        confirmLabel="دور انداختن تغییرات"
        cancelLabel="ادامهٔ دسته‌بندی"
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
      marginBottom: theme.spacing.sm,
    },
    fileBlock: {
      paddingTop: theme.spacing.lg,
      paddingBottom: theme.spacing.md,
      borderBottomColor: theme.borderSoft,
      borderBottomWidth: 1,
    },
    fileName: {
      color: theme.text,
      fontFamily: theme.font.bold,
      fontSize: 16,
      lineHeight: 28,
      textAlign: 'right',
    },
    fileMeta: {
      color: theme.muted,
      fontFamily: theme.font.regular,
      fontSize: 12.5,
      lineHeight: 21,
      textAlign: 'right',
      marginTop: 2,
    },
    hint: {
      color: theme.accent,
      fontFamily: theme.font.medium,
      fontSize: 12.5,
      lineHeight: 21,
      textAlign: 'right',
      marginTop: theme.spacing.sm,
    },
    issue: {
      color: theme.warning,
      fontFamily: theme.font.medium,
      fontSize: 13,
      lineHeight: 22,
      textAlign: 'right',
      marginTop: theme.spacing.sm,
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
