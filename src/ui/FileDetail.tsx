/**
 * Detail view for one file: metadata grid, tags, availability warning,
 * and the open/download action (remote only; sample files are disabled).
 */
import { useState } from 'react';
import type { JSX } from 'react';
import {
  Linking,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import type { LibraryFile } from '../core/types';
import { formatBytes } from '../core/format';
import { persianDigits } from '../core/normalize';
import { kindColor, theme } from './theme';

export interface FileDetailProps {
  file: LibraryFile;
  /** Remote download URL, or null for sample files. */
  fileUrl: string | null;
  onBack: () => void;
}

interface MetaItem {
  label: string;
  value: string;
}

function metaItems(file: LibraryFile): MetaItem[] {
  const items: MetaItem[] = [
    { label: 'درس', value: file.subject ?? 'بدون درس' },
    {
      label: 'فصل',
      value:
        file.chapter != null ? persianDigits(String(file.chapter)) : '—',
    },
    {
      label: 'درس کتاب',
      value:
        file.lesson != null ? persianDigits(String(file.lesson)) : '—',
    },
    { label: 'نوع', value: file.kind ?? '—' },
    { label: 'حجم', value: formatBytes(file.size) },
  ];
  if (file.schoolYear) {
    items.push({ label: 'سال تحصیلی', value: file.schoolYear });
  }
  return items;
}

export function FileDetail({ file, fileUrl, onBack }: FileDetailProps): JSX.Element {
  const [openError, setOpenError] = useState<string | null>(null);
  const isSample = fileUrl == null;
  const canOpen = !isSample && file.available;

  const handleOpen = (): void => {
    if (!canOpen || !fileUrl) return;
    setOpenError(null);
    Linking.openURL(fileUrl).catch(() => {
      setOpenError('باز کردن فایل ناموفق بود؛ اتصال شبکه را بررسی کنید.');
    });
  };

  const badgeColor = file.kind ? kindColor(file.kind) : null;

  return (
    <View style={styles.root}>
      <Pressable
        accessibilityRole="button"
        onPress={onBack}
        style={({ pressed }) => [styles.backButton, pressed ? styles.backPressed : null]}
      >
        <Text style={styles.backText}>بازگشت</Text>
      </Pressable>

      <ScrollView
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
      >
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
              این فایل در دسترس نیست؛ فایل اصلی روی کامپیوتر پیدا نشد.
            </Text>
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

        <Pressable
          accessibilityRole="button"
          disabled={!canOpen}
          onPress={handleOpen}
          style={({ pressed }) => [
            styles.primaryButton,
            canOpen ? null : styles.primaryDisabled,
            pressed && canOpen ? styles.primaryPressed : null,
          ]}
        >
          <Text
            style={[
              styles.primaryText,
              canOpen ? null : styles.primaryTextDisabled,
            ]}
          >
            {isSample ? 'فایل نمونه' : 'باز کردن / دانلود'}
          </Text>
        </Pressable>

        {isSample ? (
          <Text style={styles.hint}>
            این فایل نمونه است؛ برای باز کردن فایل واقعی به کامپیوتر وصل شوید.
          </Text>
        ) : null}
        {openError ? <Text style={styles.errorText}>{openError}</Text> : null}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: theme.background,
  },
  backButton: {
    alignSelf: 'flex-start',
    marginHorizontal: theme.spacing.lg,
    marginTop: theme.spacing.sm,
    paddingHorizontal: theme.spacing.md,
    paddingVertical: theme.spacing.sm,
    borderRadius: theme.radius.sm,
  },
  backPressed: {
    backgroundColor: theme.surface2,
  },
  backText: {
    color: theme.muted,
    fontFamily: theme.font.medium,
    fontSize: 14,
    textAlign: 'right',
  },
  content: {
    paddingHorizontal: theme.spacing.lg,
    paddingTop: theme.spacing.sm,
    paddingBottom: theme.spacing.xl,
  },
  title: {
    color: theme.text,
    fontFamily: theme.font.bold,
    fontSize: 19,
    lineHeight: 30,
    textAlign: 'right',
  },
  badge: {
    alignSelf: 'flex-start',
    borderWidth: 1,
    borderRadius: theme.radius.pill,
    paddingHorizontal: theme.spacing.sm,
    paddingVertical: 2,
    marginTop: theme.spacing.sm,
  },
  badgeText: {
    fontFamily: theme.font.medium,
    fontSize: 12,
    lineHeight: 18,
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
    lineHeight: 20,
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
    lineHeight: 18,
    textAlign: 'right',
  },
  cellValue: {
    color: theme.text,
    fontFamily: theme.font.semiBold,
    fontSize: 14.5,
    lineHeight: 22,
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
    lineHeight: 22,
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
    paddingVertical: theme.spacing.xs,
    marginEnd: theme.spacing.sm,
    marginBottom: theme.spacing.sm,
  },
  tagText: {
    color: theme.muted,
    fontFamily: theme.font.medium,
    fontSize: 12.5,
    lineHeight: 19,
    textAlign: 'right',
  },
  primaryButton: {
    backgroundColor: theme.accent,
    borderRadius: theme.radius.md,
    alignItems: 'center',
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
    lineHeight: 24,
    textAlign: 'right',
  },
  primaryTextDisabled: {
    color: theme.muted,
  },
  hint: {
    color: theme.muted,
    fontFamily: theme.font.regular,
    fontSize: 13,
    lineHeight: 20,
    textAlign: 'right',
    marginTop: theme.spacing.md,
  },
  errorText: {
    color: theme.danger,
    fontFamily: theme.font.regular,
    fontSize: 13,
    lineHeight: 20,
    textAlign: 'right',
    marginTop: theme.spacing.md,
  },
});
