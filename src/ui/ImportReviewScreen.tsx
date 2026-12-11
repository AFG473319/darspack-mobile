/**
 * Import review: classify every freshly imported file before finishing.
 *
 * Files are already copied into the library and saved unclassified;
 * this screen edits their records in place. Leaving without saving
 * (back button included) keeps them unclassified — they stay visible
 * under the «بدون درس» filter until classified. Suggestions from the
 * file name pre-fill each form but are only applied on save.
 */
import { useMemo, useState } from 'react';
import type { JSX } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { formatBytes } from '../core/format';
import { persianDigits } from '../core/normalize';
import type { LibraryFile } from '../core/types';
import type { FileIssue } from '../core/dedupe';
import { suggestionDraft } from '../library/classify';
import type { ClassifyValues } from '../library/classify';
import { BackBar } from './BackBar';
import { ClassifyForm } from './ClassifyForm';
import { theme } from './theme';

export interface ImportReviewScreenProps {
  files: LibraryFile[];
  subjects: readonly string[];
  issues: Map<number, FileIssue>;
  onSaveAll: (drafts: Map<number, ClassifyValues>) => void;
  onBack: () => void;
}

function suggestionHint(draft: ClassifyValues): string | null {
  const parts: string[] = [];
  if (draft.subject) parts.push(draft.subject);
  if (draft.chapter != null) parts.push(`فصل ${persianDigits(String(draft.chapter))}`);
  if (draft.lesson != null) parts.push(`درس ${persianDigits(String(draft.lesson))}`);
  if (draft.kind) parts.push(draft.kind);
  return parts.length > 0 ? parts.join(' · ') : null;
}

export function ImportReviewScreen({ files, subjects, issues, onSaveAll, onBack }: ImportReviewScreenProps): JSX.Element {
  const initialDrafts = useMemo(() => {
    const drafts = new Map<number, ClassifyValues>();
    for (const file of files) {
      drafts.set(file.id, suggestionDraft(file.name, subjects));
    }
    return drafts;
    // Suggestions are computed once, when the review opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const [drafts, setDrafts] = useState<Map<number, ClassifyValues>>(initialDrafts);

  const updateDraft = (id: number, next: ClassifyValues): void => {
    setDrafts((prev) => {
      const copy = new Map(prev);
      copy.set(id, next);
      return copy;
    });
  };

  return (
    <View style={styles.root}>
      <BackBar title="دسته‌بندی فایل‌های تازه" onBack={onBack} />

      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        <Text style={styles.intro}>
          {persianDigits(String(files.length))} فایل به کتابخانه اضافه شد. برای هر فایل درس و نوعش را
          انتخاب کن و «ذخیره» را بزن؛ اگر الآن نمی‌خواهی، برگرد — فایل‌ها بدون درس می‌مانند و بعداً
          می‌توانی دسته‌بندی‌شان کنی.
        </Text>

        {files.map((file) => {
          const draft = drafts.get(file.id) ?? suggestionDraft(file.name, subjects);
          const hint = suggestionHint(suggestionDraft(file.name, subjects));
          const issue = issues.get(file.id);
          return (
            <View key={file.id} style={styles.card}>
              <Text style={styles.fileName} numberOfLines={2}>
                {file.name}
              </Text>
              <Text style={styles.fileMeta}>{formatBytes(file.size)}</Text>
              {hint ? <Text style={styles.hint}>پیشنهاد از نام فایل: {hint}</Text> : null}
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
              />
            </View>
          );
        })}
      </ScrollView>

      <View style={styles.footer}>
        <Pressable
          accessibilityRole="button"
          onPress={() => onSaveAll(drafts)}
          style={({ pressed }) => [styles.saveButton, pressed ? styles.savePressed : null]}
        >
          <Text style={styles.saveText}>ذخیره و پایان</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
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
  card: {
    backgroundColor: theme.surface,
    borderColor: theme.border,
    borderWidth: 1,
    borderRadius: theme.radius.md,
    padding: theme.spacing.md,
    marginBottom: theme.spacing.md,
  },
  fileName: {
    color: theme.text,
    fontFamily: theme.font.semiBold,
    fontSize: 15,
    lineHeight: 26,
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
    fontFamily: theme.font.regular,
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
