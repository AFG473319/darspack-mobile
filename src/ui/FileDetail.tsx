/**
 * Detail view for one stored file: metadata grid, tags, duplicate /
 * conflict explanation with links to the grouped files, the stored
 * file's on-device address, and the open / share / save-to-Downloads /
 * edit / trash actions.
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
import { Download, FolderOpen, Pencil, Share2, Trash2 } from 'lucide-react-native';
import { openRecordFile, recordFileUri } from '../library/files';
import { BackBar } from './BackBar';
import { useTheme } from './ThemeContext';
import type { ThemeTokens } from './theme';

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

type BusyAction = 'open' | 'share' | 'save';

export function FileDetail({ file, issue, onBack, onEdit, onTrash, onOpenFile, onShare, onSaveToDownloads }: FileDetailProps): JSX.Element {
  const { theme } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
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
        <Text style={styles.title}>{file.name}</Text>

        {file.kind && badgeColor ? (
          <View
            style={[
              styles.badge,
              { borderColor: `${badgeColor}66`, backgroundColor: `${badgeColor}26` },
            ]}
          >
            <Text style={[styles.badgeText, { color: badgeColor }]}>{file.kind}</Text>
          </View>
        ) : null}

        {!file.available ? (
          <View style={styles.warning}>
            <Text style={styles.warningText}>
              این فایل روی گوشی پیدا نشد؛ نسخهٔ ذخیره‌شده در دسترس نیست.
            </Text>
          </View>
        ) : null}

        {issue ? (
          <View style={styles.issueBox}>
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
          </View>
        ) : null}

        <View style={styles.grid}>
          {metaItems(file).map((item) => (
            <View key={item.label} style={styles.cell}>
              <Text style={styles.cellLabel}>{item.label}</Text>
              <Text style={styles.cellValue}>{item.value}</Text>
            </View>
          ))}
        </View>

        {file.note ? (
          <View style={styles.noteBox}>
            <Text style={styles.cellLabel}>یادداشت</Text>
            <Text style={styles.noteText}>{file.note}</Text>
          </View>
        ) : null}

        {file.tags && file.tags.length > 0 ? (
          <View style={styles.tags}>
            {file.tags.map((tag) => (
              <View key={tag} style={styles.tag}>
                <Text style={styles.tagText}>{tag}</Text>
              </View>
            ))}
          </View>
        ) : null}

        <View style={styles.pathBox}>
          <Text style={styles.cellLabel}>مسیر فایل روی گوشی</Text>
          <Text style={styles.pathText} selectable>
            {filePath}
          </Text>
          <Text style={styles.pathHint}>برای کپی کردن مسیر نگهش دارید</Text>
        </View>

        <Pressable
          accessibilityRole="button"
          disabled={!canOpen || busyAction !== null}
          onPress={handleOpen}
          style={({ pressed }) => [
            styles.primaryButton,
            canOpen ? null : styles.primaryDisabled,
            pressed && canOpen ? styles.primaryPressed : null,
          ]}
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
        </Pressable>

        <View style={styles.actionRow}>
          <Pressable
            accessibilityRole="button"
            disabled={!canOpen || busyAction !== null}
            onPress={handleShare}
            style={({ pressed }) => [
              styles.secondaryButton,
              styles.actionButton,
              !canOpen ? styles.primaryDisabled : null,
              pressed && canOpen ? styles.secondaryPressed : null,
            ]}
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
          </Pressable>
          <Pressable
            accessibilityRole="button"
            disabled={!canOpen || busyAction !== null}
            onPress={handleSaveToDownloads}
            style={({ pressed }) => [
              styles.secondaryButton,
              styles.actionButton,
              !canOpen ? styles.primaryDisabled : null,
              pressed && canOpen ? styles.secondaryPressed : null,
            ]}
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
          </Pressable>
        </View>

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
          <Text style={styles.dangerText}>انتقال به سطل زباله</Text>
        </Pressable>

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
    paddingTop: theme.spacing.md,
    paddingBottom: theme.spacing.xl,
  },
  title: {
    color: theme.text,
    fontFamily: theme.font.bold,
    fontSize: 19,
    lineHeight: 32,
    textAlign: 'right',
  },
  badge: {
    alignSelf: 'flex-start',
    borderWidth: 1,
    borderRadius: theme.radius.pill,
    paddingHorizontal: theme.spacing.sm + 2,
    paddingVertical: 3,
    marginTop: theme.spacing.sm,
  },
  badgeText: {
    fontFamily: theme.font.medium,
    fontSize: 12,
    lineHeight: 20,
    textAlign: 'right',
  },
  warning: {
    backgroundColor: theme.dangerBg,
    borderColor: theme.danger,
    borderWidth: 1,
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
    borderColor: theme.warning,
    borderWidth: 1,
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
  grid: {
    flexDirection: 'row-reverse',
    flexWrap: 'wrap',
    backgroundColor: theme.surface,
    borderColor: theme.border,
    borderWidth: 1,
    borderRadius: theme.radius.md,
    marginTop: theme.spacing.md,
    paddingVertical: theme.spacing.sm,
  },
  cell: {
    width: '50%',
    paddingHorizontal: theme.spacing.md,
    paddingVertical: theme.spacing.sm,
  },
  cellLabel: {
    color: theme.muted,
    fontFamily: theme.font.regular,
    fontSize: 12,
    lineHeight: 20,
    textAlign: 'right',
  },
  cellValue: {
    color: theme.text,
    fontFamily: theme.font.semiBold,
    fontSize: 14.5,
    lineHeight: 24,
    textAlign: 'right',
    marginTop: 2,
  },
  noteBox: {
    backgroundColor: theme.surface,
    borderColor: theme.border,
    borderWidth: 1,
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
  },
  tag: {
    backgroundColor: theme.surface2,
    borderColor: theme.border,
    borderWidth: 1,
    borderRadius: theme.radius.pill,
    paddingHorizontal: theme.spacing.sm + 2,
    paddingVertical: theme.spacing.xs + 1,
    marginEnd: theme.spacing.sm,
    marginBottom: theme.spacing.sm,
  },
  tagText: {
    color: theme.muted,
    fontFamily: theme.font.medium,
    fontSize: 12.5,
    lineHeight: 21,
    textAlign: 'right',
  },
  pathBox: {
    backgroundColor: theme.surface,
    borderColor: theme.border,
    borderWidth: 1,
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
    marginTop: 0,
  },
  primaryButton: {
    flexDirection: 'row-reverse',
    gap: theme.spacing.sm,
    backgroundColor: theme.accent,
    borderRadius: theme.radius.md,
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 54,
    paddingVertical: theme.spacing.md,
    marginTop: theme.spacing.lg,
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
  secondaryButton: {
    flexDirection: 'row-reverse',
    gap: theme.spacing.sm,
    borderColor: theme.border,
    borderWidth: 1,
    borderRadius: theme.radius.md,
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 50,
    paddingVertical: theme.spacing.md,
    marginTop: theme.spacing.md,
  },
  secondaryPressed: {
    backgroundColor: theme.surface2,
  },
  secondaryText: {
    color: theme.text,
    fontFamily: theme.font.medium,
    fontSize: 14.5,
    lineHeight: 25,
    textAlign: 'right',
  },
  dangerButton: {
    flexDirection: 'row-reverse',
    gap: theme.spacing.sm,
    borderColor: theme.danger,
    borderWidth: 1,
    borderRadius: theme.radius.md,
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 50,
    paddingVertical: theme.spacing.md,
    marginTop: theme.spacing.md,
  },
  dangerPressed: {
    backgroundColor: theme.dangerBg,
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
