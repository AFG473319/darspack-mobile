/**
 * Detail view for one stored file: a plain definition list of its
 * metadata, tags, the duplicate / conflict explanation with links to
 * the grouped files, and the open / edit / trash actions.
 */
import { useMemo, useState } from 'react';
import type { JSX } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import type { LibraryFile } from '../core/types';
import type { FileIssue } from '../core/dedupe';
import { formatBytes } from '../core/format';
import { persianDigits } from '../core/normalize';
import { FolderOpen, Pencil, Trash2 } from 'lucide-react-native';
import { openRecordFile } from '../library/files';
import { BackBar } from './BackBar';
import { AnimatedPressable, FadeRise } from './motion';
import { useTheme } from './ThemeContext';
import type { ThemeTokens } from './theme';

export interface FileDetailProps {
  file: LibraryFile;
  issue: FileIssue | null;
  onBack: () => void;
  onEdit: () => void;
  onTrash: () => void;
  onOpenFile: (id: number) => void;
}

interface MetaItem {
  label: string;
  value: string;
}

function formatImportedAt(iso: string | undefined): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  try {
    return date.toLocaleDateString('fa-IR');
  } catch {
    return iso.slice(0, 10);
  }
}

function metaItems(file: LibraryFile): MetaItem[] {
  const items: MetaItem[] = [
    { label: 'درس', value: file.subject ?? 'بدون درس' },
    {
      label: 'فصل',
      value: file.chapter != null ? persianDigits(String(file.chapter)) : '—',
    },
    {
      label: 'درس کتاب',
      value: file.lesson != null ? persianDigits(String(file.lesson)) : '—',
    },
    { label: 'نوع', value: file.kind ?? '—' },
    { label: 'حجم', value: formatBytes(file.size) },
  ];
  if (file.schoolYear) {
    items.push({ label: 'سال تحصیلی', value: file.schoolYear });
  }
  const imported = formatImportedAt(file.importedAt);
  if (imported) items.push({ label: 'تاریخ افزودن', value: imported });
  return items;
}

export function FileDetail({ file, issue, onBack, onEdit, onTrash, onOpenFile }: FileDetailProps): JSX.Element {
  const { theme } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const [openError, setOpenError] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  const canOpen = file.available;

  const handleOpen = (): void => {
    if (!canOpen || opening) return;
    setOpenError(null);
    setOpening(true);
    openRecordFile(file)
      .catch(() => {
        setOpenError('باز کردن فایل ناموفق بود؛ برنامه‌ای برای این نوع فایل پیدا نشد.');
      })
      .finally(() => setOpening(false));
  };

  const badgeColor = file.kind ? theme.kindColors[file.kind] : null;

  return (
    <View style={styles.root}>
      <BackBar title="جزئیات فایل" onBack={onBack} />

      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        <FadeRise>
          <Text style={styles.title}>{file.name}</Text>
        </FadeRise>

        {file.kind && badgeColor ? (
          <FadeRise delay={40} style={styles.kindRow}>
            <View style={[styles.spine, { backgroundColor: badgeColor }]} />
            <Text style={[styles.kindText, { color: badgeColor }]}>{file.kind}</Text>
          </FadeRise>
        ) : null}

        {!file.available ? (
          <FadeRise delay={60} rise={6} style={styles.warning}>
            <Text style={styles.warningText}>
              این فایل روی گوشی پیدا نشد؛ نسخهٔ ذخیره‌شده در دسترس نیست.
            </Text>
          </FadeRise>
        ) : null}

        {issue ? (
          <FadeRise delay={60} rise={6} style={styles.issueBox}>
            <Text style={styles.issueTitle}>
              {issue.kind === 'duplicate' ? 'محتوای تکراری' : 'نسخه‌های متفاوت با نام یکسان'}
            </Text>
            <Text style={styles.issueText}>
              {issue.kind === 'duplicate'
                ? 'این فایل دقیقاً محتوای یکسانی با فایل‌های زیر دارد. هیچ‌کدام خودکار حذف نشده‌اند؛ نگه‌داشتن یا حذف با شماست.'
                : 'این فایل هم‌نام است ولی محتوایش با فایل‌های زیر فرق دارد؛ احتمالاً نسخهٔ متفاوتی از همان فایل است.'}
            </Text>
            {issue.otherIds.map((otherId, index) => (
              <Pressable
                key={otherId}
                accessibilityRole="button"
                onPress={() => onOpenFile(otherId)}
                style={({ pressed }) => [styles.issueLink, pressed ? styles.issueLinkPressed : null]}
              >
                <Text style={styles.issueLinkText} numberOfLines={1}>
                  {issue.otherNames[index] ?? `فایل ${persianDigits(String(otherId))}`}
                </Text>
              </Pressable>
            ))}
          </FadeRise>
        ) : null}

        <FadeRise delay={80} style={styles.metaList}>
          {metaItems(file).map((item) => (
            <View key={item.label} style={styles.metaRow}>
              <Text style={styles.metaLabel}>{item.label}</Text>
              <Text style={styles.metaValue}>{item.value}</Text>
            </View>
          ))}
        </FadeRise>

        {file.note ? (
          <FadeRise delay={120} style={styles.noteBox}>
            <Text style={styles.metaLabel}>یادداشت</Text>
            <Text style={styles.noteText}>{file.note}</Text>
          </FadeRise>
        ) : null}

        {file.tags && file.tags.length > 0 ? (
          <FadeRise delay={150} style={styles.tags}>
            {file.tags.map((tag) => (
              <View key={tag} style={styles.tag}>
                <Text style={styles.tagText}>{tag}</Text>
              </View>
            ))}
          </FadeRise>
        ) : null}

        <AnimatedPressable
          disabled={!canOpen || opening}
          onPress={handleOpen}
          style={[styles.primaryButton, canOpen ? null : styles.primaryDisabled]}
          innerStyle={styles.primaryButtonInner}
        >
          {opening ? (
            <ActivityIndicator color={theme.onAccent} />
          ) : (
            <>
              <FolderOpen size={19} color={canOpen ? theme.onAccent : theme.muted} strokeWidth={2} />
              <Text style={[styles.primaryText, canOpen ? null : styles.primaryTextDisabled]}>
                باز کردن فایل
              </Text>
            </>
          )}
        </AnimatedPressable>

        <FadeRise delay={120} style={styles.secondaryRow}>
          <Pressable
            accessibilityRole="button"
            onPress={onEdit}
            style={({ pressed }) => [styles.secondaryButton, pressed ? styles.secondaryPressed : null]}
          >
            <Pencil size={17} color={theme.text} strokeWidth={2} />
            <Text style={styles.secondaryText}>ویرایش اطلاعات</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            onPress={onTrash}
            style={({ pressed }) => [styles.dangerButton, pressed ? styles.dangerPressed : null]}
          >
            <Trash2 size={17} color={theme.danger} strokeWidth={2} />
            <Text style={styles.dangerText}>سطل زباله</Text>
          </Pressable>
        </FadeRise>

        {openError ? <Text style={styles.errorText}>{openError}</Text> : null}
      </ScrollView>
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
    title: {
      color: theme.text,
      fontFamily: theme.font.bold,
      fontSize: 22,
      lineHeight: 37,
      textAlign: 'right',
    },
    kindRow: {
      flexDirection: 'row-reverse',
      alignItems: 'center',
      gap: theme.spacing.sm,
      marginTop: theme.spacing.sm,
    },
    spine: {
      width: 3,
      height: 16,
      borderRadius: 2,
    },
    kindText: {
      fontFamily: theme.font.semiBold,
      fontSize: 13.5,
      lineHeight: 23,
    },
    warning: {
      backgroundColor: theme.dangerBg,
      borderRadius: theme.radius.md,
      paddingHorizontal: theme.spacing.md,
      paddingVertical: theme.spacing.sm,
      marginTop: theme.spacing.md,
    },
    warningText: {
      color: theme.danger,
      fontFamily: theme.font.medium,
      fontSize: 13,
      lineHeight: 22,
      textAlign: 'right',
    },
    issueBox: {
      backgroundColor: theme.warningBg,
      borderRadius: theme.radius.md,
      paddingHorizontal: theme.spacing.md,
      paddingVertical: theme.spacing.md,
      marginTop: theme.spacing.md,
    },
    issueTitle: {
      color: theme.warning,
      fontFamily: theme.font.semiBold,
      fontSize: 14,
      lineHeight: 24,
      textAlign: 'right',
    },
    issueText: {
      color: theme.text,
      fontFamily: theme.font.regular,
      fontSize: 13,
      lineHeight: 22,
      textAlign: 'right',
      marginTop: theme.spacing.xs,
    },
    issueLink: {
      minHeight: 44,
      justifyContent: 'center',
      marginTop: theme.spacing.xs,
    },
    issueLinkPressed: {
      opacity: 0.7,
    },
    issueLinkText: {
      color: theme.accent,
      fontFamily: theme.font.medium,
      fontSize: 13.5,
      lineHeight: 23,
      textAlign: 'right',
    },
    metaList: {
      marginTop: theme.spacing.lg,
    },
    metaRow: {
      flexDirection: 'row-reverse',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: theme.spacing.lg,
      minHeight: 48,
      borderBottomColor: theme.borderSoft,
      borderBottomWidth: 1,
      paddingVertical: theme.spacing.xs,
    },
    metaLabel: {
      color: theme.muted,
      fontFamily: theme.font.regular,
      fontSize: 13,
      lineHeight: 22,
      textAlign: 'right',
      minWidth: 96,
    },
    metaValue: {
      flex: 1,
      color: theme.text,
      fontFamily: theme.font.semiBold,
      fontSize: 14.5,
      lineHeight: 24,
      textAlign: 'left',
    },
    noteBox: {
      backgroundColor: theme.surface2,
      borderRadius: theme.radius.md,
      marginTop: theme.spacing.md,
      paddingHorizontal: theme.spacing.md,
      paddingVertical: theme.spacing.md,
    },
    noteText: {
      color: theme.text,
      fontFamily: theme.font.regular,
      fontSize: 14,
      lineHeight: 24,
      textAlign: 'right',
      marginTop: theme.spacing.xs,
    },
    tags: {
      flexDirection: 'row-reverse',
      flexWrap: 'wrap',
      marginTop: theme.spacing.md,
      gap: theme.spacing.sm,
    },
    tag: {
      backgroundColor: theme.surface2,
      borderRadius: theme.radius.pill,
      paddingHorizontal: theme.spacing.sm + 2,
      paddingVertical: theme.spacing.xs + 1,
    },
    tagText: {
      color: theme.muted,
      fontFamily: theme.font.medium,
      fontSize: 12.5,
      lineHeight: 21,
      textAlign: 'right',
    },
    primaryButton: {
      backgroundColor: theme.accent,
      borderRadius: theme.radius.md,
      minHeight: 54,
      marginTop: theme.spacing.xl,
    },
    primaryButtonInner: {
      flexDirection: 'row-reverse',
      gap: theme.spacing.sm,
      paddingVertical: theme.spacing.md,
    },
    primaryPressed: {
      opacity: 0.85,
    },
    primaryDisabled: {
      backgroundColor: theme.surface2,
      opacity: 0.6,
    },
    primaryText: {
      color: theme.onAccent,
      fontFamily: theme.font.bold,
      fontSize: 15.5,
      lineHeight: 26,
      textAlign: 'right',
    },
    primaryTextDisabled: {
      color: theme.muted,
    },
    secondaryRow: {
      flexDirection: 'row-reverse',
      gap: theme.spacing.md,
      marginTop: theme.spacing.md,
    },
    secondaryButton: {
      flex: 1,
      flexDirection: 'row-reverse',
      gap: theme.spacing.sm,
      backgroundColor: theme.surface2,
      borderRadius: theme.radius.md,
      alignItems: 'center',
      justifyContent: 'center',
      minHeight: 50,
      paddingVertical: theme.spacing.md,
    },
    secondaryPressed: {
      opacity: 0.75,
    },
    secondaryText: {
      color: theme.text,
      fontFamily: theme.font.medium,
      fontSize: 14.5,
      lineHeight: 25,
      textAlign: 'right',
    },
    dangerButton: {
      flex: 1,
      flexDirection: 'row-reverse',
      gap: theme.spacing.sm,
      backgroundColor: theme.dangerBg,
      borderRadius: theme.radius.md,
      alignItems: 'center',
      justifyContent: 'center',
      minHeight: 50,
      paddingVertical: theme.spacing.md,
    },
    dangerPressed: {
      opacity: 0.75,
    },
    dangerText: {
      color: theme.danger,
      fontFamily: theme.font.medium,
      fontSize: 14.5,
      lineHeight: 25,
      textAlign: 'right',
    },
    errorText: {
      color: theme.danger,
      fontFamily: theme.font.regular,
      fontSize: 13,
      lineHeight: 22,
      textAlign: 'right',
      marginTop: theme.spacing.md,
    },
  });
}
