/**
 * Trash (سطل زباله): restore files, or delete them permanently after an
 * explicit confirmation tap. Nothing here is automatic.
 */
import { useMemo, useState } from 'react';
import type { JSX } from 'react';
import { FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import { formatBytes } from '../core/format';
import type { LibraryFile } from '../core/types';
import { RotateCcw, Trash2 } from 'lucide-react-native';
import { BackBar } from './BackBar';
import { useTheme } from './ThemeContext';
import type { ThemeTokens } from './theme';

export interface TrashScreenProps {
  files: LibraryFile[];
  onBack: () => void;
  onRestore: (id: number) => void;
  onErase: (id: number) => void;
}

function deletedLabel(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  try {
    return date.toLocaleDateString('fa-IR');
  } catch {
    return iso.slice(0, 10);
  }
}

export function TrashScreen({ files, onBack, onRestore, onErase }: TrashScreenProps): JSX.Element {
  const { theme } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const [confirmId, setConfirmId] = useState<number | null>(null);

  const sorted = [...files].sort((a, b) => {
    const aTime = a.deletedAt ?? '';
    const bTime = b.deletedAt ?? '';
    return aTime > bTime ? -1 : 1;
  });

  return (
    <View style={styles.root}>
      <BackBar title="سطل زباله" onBack={onBack} />

      <FlatList<LibraryFile>
        data={sorted}
        keyExtractor={(item) => String(item.id)}
        contentContainerStyle={styles.listContent}
        showsVerticalScrollIndicator={false}
        ListEmptyComponent={
          <View style={styles.emptyBox}>
            <Text style={styles.emptyTitle}>سطل زباله خالی است</Text>
            <Text style={styles.emptyText}>فایل‌های حذف‌شده اینجا می‌مانند تا خودت برگردانی یا پاک کنی.</Text>
          </View>
        }
        renderItem={({ item }) => {
          const deleted = deletedLabel(item.deletedAt);
          const confirming = confirmId === item.id;
          return (
            <View style={styles.row}>
              <Text style={styles.name} numberOfLines={2}>
                {item.name}
              </Text>
              <Text style={styles.meta}>
                {formatBytes(item.size)}
                {deleted ? ` · حذف در ${deleted}` : ''}
              </Text>
              <View style={styles.actions}>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => onRestore(item.id)}
                  style={({ pressed }) => [styles.restoreButton, pressed ? styles.restorePressed : null]}
                >
                  <RotateCcw size={16} color={theme.accent} strokeWidth={2} />
                  <Text style={styles.restoreText}>بازیابی</Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => {
                    if (confirming) {
                      onErase(item.id);
                      setConfirmId(null);
                    } else {
                      setConfirmId(item.id);
                    }
                  }}
                  style={({ pressed }) => [
                    styles.eraseButton,
                    confirming ? styles.eraseConfirm : null,
                    pressed ? styles.erasePressed : null,
                  ]}
                >
                  <Trash2 size={16} color={confirming ? theme.danger : theme.muted} strokeWidth={2} />
                  <Text style={[styles.eraseText, confirming ? styles.eraseConfirmText : null]}>
                    {confirming ? 'مطمئنی؟ حذف همیشگی' : 'حذف همیشگی'}
                  </Text>
                </Pressable>
              </View>
            </View>
          );
        }}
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
  listContent: {
    paddingHorizontal: theme.spacing.lg,
    paddingTop: theme.spacing.md,
    paddingBottom: theme.spacing.xl,
  },
  emptyBox: {
    alignItems: 'center',
    paddingVertical: theme.spacing.xl + theme.spacing.md,
    gap: theme.spacing.md,
  },
  emptyTitle: {
    color: theme.text,
    fontFamily: theme.font.semiBold,
    fontSize: 16,
    lineHeight: 27,
    textAlign: 'center',
  },
  emptyText: {
    color: theme.muted,
    fontFamily: theme.font.regular,
    fontSize: 13.5,
    lineHeight: 23,
    textAlign: 'center',
  },
  row: {
    backgroundColor: theme.surface,
    borderColor: theme.border,
    borderWidth: 1,
    borderRadius: theme.radius.md,
    paddingHorizontal: theme.spacing.md,
    paddingVertical: theme.spacing.md,
    marginBottom: theme.spacing.sm + 2,
  },
  name: {
    color: theme.muted,
    fontFamily: theme.font.semiBold,
    fontSize: 14.5,
    lineHeight: 25,
    textAlign: 'right',
  },
  meta: {
    color: theme.faint,
    fontFamily: theme.font.regular,
    fontSize: 12.5,
    lineHeight: 21,
    textAlign: 'right',
    marginTop: 2,
  },
  actions: {
    flexDirection: 'row-reverse',
    gap: theme.spacing.md,
    marginTop: theme.spacing.md,
  },
  restoreButton: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: theme.spacing.sm,
    borderColor: theme.accent,
    borderWidth: 1,
    borderRadius: theme.radius.sm,
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: theme.spacing.md,
  },
  restorePressed: {
    backgroundColor: theme.accentDim,
  },
  restoreText: {
    color: theme.accent,
    fontFamily: theme.font.medium,
    fontSize: 13.5,
    lineHeight: 23,
  },
  eraseButton: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: theme.spacing.sm,
    borderColor: theme.border,
    borderWidth: 1,
    borderRadius: theme.radius.sm,
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: theme.spacing.md,
  },
  erasePressed: {
    backgroundColor: theme.dangerBg,
  },
  eraseConfirm: {
    borderColor: theme.danger,
    backgroundColor: theme.dangerBg,
  },
  eraseText: {
    color: theme.muted,
    fontFamily: theme.font.medium,
    fontSize: 13.5,
    lineHeight: 23,
  },
  eraseConfirmText: {
    color: theme.danger,
    fontFamily: theme.font.semiBold,
  },
  });
}
