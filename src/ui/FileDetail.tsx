/**
 * Detail view for one stored file: a plain definition list of its
 * metadata, tags, the duplicate / conflict explanation with links to
 * the grouped files, the stored file's on-device address, and the
 * open / share / save-to-Downloads / edit / trash actions.
 */
import { useState } from 'react';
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
import { dateKeyFromDate, formatJalaliShort } from '../core/jalali';
import { persianDigits } from '../core/normalize';
import { Download, FolderOpen, Pencil, Share2, Trash2 } from 'lucide-react-native';
import { openRecordFile, recordFileUri } from '../library/files';
import { BackBar } from './BackBar';
import { AnimatedPressable, FadeRise } from './motion';
import { useTheme } from './ThemeContext';
import type { ThemeTokens } from './theme';
import { stylesForTheme } from './styleCache';

export interface FileDetailProps {
  file: LibraryFile;
  issue: FileIssue | null;
  onBack: () => void;
  onEdit: () => void;
  onTrash: () => void;
  onOpenFile: (id: number) => void;
  onShare: (file: LibraryFile) => Promise<void>;
  onSaveToDownloads: (file: LibraryFile) => Promise<void>;
}

interface MetaItem {
  label: string;
  value: string;
}

function formatImportedAt(iso: string | undefined): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  // The app's own Jalali formatter: Intl's fa-IR calendar depends on
  // the device's ICU data and can print Gregorian dates instead.
  return formatJalaliShort(dateKeyFromDate(date)) || iso.slice(0, 10);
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

type BusyAction = 'open' | 'share' | 'save';

export function FileDetail({ file, issue, onBack, onEdit, onTrash, onOpenFile, onShare, onSaveToDownloads }: FileDetailProps): JSX.Element {
  const { theme } = useTheme();
  const styles = stylesForTheme(createStyles, theme);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<BusyAction | null>(null);
  const canOpen = file.available;
  const filePath = recordFileUri(file);

  const runAction = (action: BusyAction, run: () => Promise<void>, fallback: string): void => {
    if (!canOpen || busyAction) return;
    setActionError(null);
    setBusyAction(action);
    run()
      .catch((e: unknown) => {
        setActionError(e instanceof Error && e.message ? e.message : fallback);
      })
      .finally(() => setBusyAction(null));
  };

  const handleOpen = (): void =>
    runAction(
      'open',
      async () => {
        try {
          await openRecordFile(file);
        } catch {
          throw new Error(
            'باز کردن فایل ناموفق بود؛ برنامه‌ای برای این نوع فایل پیدا نشد. از «اشتراک‌گذاری» یا «ذخیره در دانلودها» هم می‌توانی استفاده کنی.',
          );
        }
      },
      'باز کردن فایل ناموفق بود؛ برنامه‌ای برای این نوع فایل پیدا نشد. از «اشتراک‌گذاری» یا «ذخیره در دانلودها» هم می‌توانی استفاده کنی.',
    );

  const handleShare = (): void =>
    runAction('share', () => onShare(file), 'اشتراک‌گذاری فایل ناموفق بود.');

  const handleSaveToDownloads = (): void =>
    runAction('save', () => onSaveToDownloads(file), 'ذخیرهٔ فایل در دانلودها ناموفق بود.');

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

        <FadeRise delay={170} style={styles.pathBox}>
          <Text style={styles.metaLabel}>مسیر فایل روی گوشی</Text>
          <Text style={styles.pathText} selectable>
            {filePath}
          </Text>
          <Text style={styles.pathHint}>برای کپی کردن مسیر نگهش دارید</Text>
        </FadeRise>

        <AnimatedPressable
          disabled={!canOpen || busyAction !== null}
          accessibilityState={{ disabled: !canOpen || busyAction !== null }}
          onPress={handleOpen}
          style={[styles.primaryButton, canOpen ? null : styles.primaryDisabled]}
          innerStyle={styles.primaryButtonInner}
        >
          {busyAction === 'open' ? (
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

        <FadeRise delay={140} style={styles.actionRow}>
          <AnimatedPressable
            disabled={!canOpen || busyAction !== null}
            accessibilityState={{ disabled: !canOpen || busyAction !== null }}
            onPress={handleShare}
            style={[styles.secondaryButton, styles.actionButton, !canOpen ? styles.primaryDisabled : null]}
            innerStyle={styles.secondaryButtonInner}
          >
            {busyAction === 'share' ? (
              <ActivityIndicator color={theme.text} />
            ) : (
              <>
                <Share2 size={17} color={canOpen ? theme.text : theme.muted} strokeWidth={2} />
                <Text style={[styles.secondaryText, canOpen ? null : styles.primaryTextDisabled]}>
                  اشتراک‌گذاری
                </Text>
              </>
            )}
          </AnimatedPressable>
          <AnimatedPressable
            disabled={!canOpen || busyAction !== null}
            accessibilityState={{ disabled: !canOpen || busyAction !== null }}
            onPress={handleSaveToDownloads}
            style={[styles.secondaryButton, styles.actionButton, !canOpen ? styles.primaryDisabled : null]}
            innerStyle={styles.secondaryButtonInner}
          >
            {busyAction === 'save' ? (
              <ActivityIndicator color={theme.text} />
            ) : (
              <>
                <Download size={17} color={canOpen ? theme.text : theme.muted} strokeWidth={2} />
                <Text style={[styles.secondaryText, canOpen ? null : styles.primaryTextDisabled]}>
                  ذخیره در دانلودها
                </Text>
              </>
            )}
          </AnimatedPressable>
        </FadeRise>

        <FadeRise delay={180} style={styles.secondaryRow}>
          <AnimatedPressable onPress={onEdit} style={styles.secondaryButton} innerStyle={styles.secondaryButtonInner}>
            <Pencil size={17} color={theme.text} strokeWidth={2} />
            <Text style={styles.secondaryText}>ویرایش اطلاعات</Text>
          </AnimatedPressable>
          <AnimatedPressable onPress={onTrash} style={styles.dangerButton} innerStyle={styles.secondaryButtonInner}>
            <Trash2 size={17} color={theme.danger} strokeWidth={2} />
            <Text style={styles.dangerText}>سطل زباله</Text>
          </AnimatedPressable>
        </FadeRise>

        {actionError ? <Text style={styles.errorText}>{actionError}</Text> : null}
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
      backgroundColor: theme.surface2,
      borderRadius: theme.radius.md,
      minHeight: 50,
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
      backgroundColor: theme.dangerBg,
      borderRadius: theme.radius.md,
      minHeight: 50,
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
    pathBox: {
      backgroundColor: theme.surface2,
      borderRadius: theme.radius.md,
      marginTop: theme.spacing.md,
      paddingHorizontal: theme.spacing.md,
      paddingVertical: theme.spacing.md,
    },
    pathText: {
      color: theme.muted,
      fontFamily: theme.font.regular,
      fontSize: 12,
      lineHeight: 20,
      textAlign: 'left',
      marginTop: theme.spacing.xs,
    },
    pathHint: {
      color: theme.faint,
      fontFamily: theme.font.regular,
      fontSize: 11.5,
      lineHeight: 19,
      textAlign: 'right',
      marginTop: theme.spacing.xs,
    },
    actionRow: {
      flexDirection: 'row-reverse',
      gap: theme.spacing.md,
      marginTop: theme.spacing.md,
    },
    actionButton: {
      flex: 1,
    },
    secondaryButtonInner: {
      flexDirection: 'row-reverse',
      alignItems: 'center',
      justifyContent: 'center',
      gap: theme.spacing.sm,
      paddingVertical: theme.spacing.md,
      paddingHorizontal: theme.spacing.sm,
    },
  });
}
