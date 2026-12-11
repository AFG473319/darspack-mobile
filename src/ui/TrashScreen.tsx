/**
 * Trash (سطل زباله): multi-select with bulk restore / permanent erase,
 * a clear-all action, and animated permanent-delete confirmations.
 * Nothing here deletes without an explicit animated confirmation.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { JSX } from 'react';
import {
  Animated,
  BackHandler,
  FlatList,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Check, RotateCcw, Trash2 } from 'lucide-react-native';
import { formatBytes } from '../core/format';
import { persianDigits } from '../core/normalize';
import type { LibraryFile } from '../core/types';
import { BackBar } from './BackBar';
import { useTheme } from './ThemeContext';
import type { ThemeTokens } from './theme';

export interface TrashScreenProps {
  files: LibraryFile[];
  onBack: () => void;
  onRestore: (id: number) => void;
  onRestoreMany: (ids: number[]) => void;
  onErase: (id: number) => void;
  onEraseMany: (ids: number[]) => void;
  onEraseAll: () => void;
  /** Optional starting UI state for preview harnesses; omitted in the app. */
  initialConfirmId?: number | null;
  initialSelectedIds?: readonly number[];
  initialConfirmClear?: boolean;
  initialConfirmBulk?: boolean;
}

function fa(n: number): string {
  return persianDigits(String(n));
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

/** Permanent-delete confirmation panel that animates in on appear. */
function AnimatedConfirm({
  message,
  confirmLabel,
  onConfirm,
  onCancel,
  styles,
}: {
  message: string;
  confirmLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
  styles: ReturnType<typeof createStyles>;
}): JSX.Element {
  const { theme } = useTheme();
  const anim = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    anim.setValue(0);
    Animated.timing(anim, {
      toValue: 1,
      duration: 220,
      useNativeDriver: true,
    }).start();
  }, [anim]);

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
          {
            scale: anim.interpolate({
              inputRange: [0, 1],
              outputRange: [0.97, 1],
            }),
          },
        ],
      }}
    >
      <View style={styles.confirmBox}>
        <Text style={styles.confirmText}>{message}</Text>
        <View style={styles.confirmRow}>
          <Pressable
            accessibilityRole="button"
            onPress={onConfirm}
            style={({ pressed }) => [styles.confirmButton, pressed ? styles.confirmButtonPressed : null]}
          >
            <Trash2 size={16} color={theme.onAccent} strokeWidth={2} />
            <Text style={styles.confirmButtonText}>{confirmLabel}</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            onPress={onCancel}
            style={({ pressed }) => [styles.cancelButton, pressed ? styles.cancelPressed : null]}
          >
            <Text style={styles.cancelText}>لغو</Text>
          </Pressable>
        </View>
      </View>
    </Animated.View>
  );
}

/** Staggered fade/rise entrance for a trash row. */
function EntranceRow({ index, children }: { index: number; children: React.ReactNode }): JSX.Element {
  const anim = useRef(new Animated.Value(0)).current;
  const translateY = useMemo(
    () => anim.interpolate({ inputRange: [0, 1], outputRange: [12, 0] }),
    [anim],
  );
  useEffect(() => {
    anim.setValue(0);
    Animated.timing(anim, {
      toValue: 1,
      duration: 260,
      delay: Math.min(index, 10) * 40,
      useNativeDriver: true,
    }).start();
  }, [anim, index]);
  return (
    <Animated.View
      style={{
        opacity: anim,
        transform: [{ translateY }],
      }}
    >
      {children}
    </Animated.View>
  );
}

export function TrashScreen({ files, onBack, onRestore, onRestoreMany, onErase, onEraseMany, onEraseAll, initialConfirmId, initialSelectedIds, initialConfirmClear, initialConfirmBulk }: TrashScreenProps): JSX.Element {
  const { theme } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const [confirmId, setConfirmId] = useState<number | null>(initialConfirmId ?? null);
  const [selectionMode, setSelectionMode] = useState((initialSelectedIds?.length ?? 0) > 0);
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<number>>(() => new Set(initialSelectedIds ?? []));
  const [confirmBulk, setConfirmBulk] = useState(initialConfirmBulk ?? false);
  const [confirmClear, setConfirmClear] = useState(initialConfirmClear ?? false);

  useEffect(() => {
    if (!selectionMode) return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      setSelectionMode(false);
      setSelectedIds(new Set());
      setConfirmBulk(false);
      return true;
    });
    return () => subscription.remove();
  }, [selectionMode]);

  const enterSelection = (file: LibraryFile): void => {
    setSelectionMode(true);
    setSelectedIds(new Set([file.id]));
    setConfirmId(null);
  };

  const toggleSelection = (file: LibraryFile): void => {
    const next = new Set(selectedIds);
    if (next.has(file.id)) next.delete(file.id);
    else next.add(file.id);
    setSelectedIds(next);
    setConfirmBulk(false);
    if (next.size === 0) setSelectionMode(false);
  };

  const exitSelection = (): void => {
    setSelectionMode(false);
    setSelectedIds(new Set());
    setConfirmBulk(false);
  };

  const sorted = [...files].sort((a, b) => {
    const aTime = a.deletedAt ?? '';
    const bTime = b.deletedAt ?? '';
    return aTime > bTime ? -1 : 1;
  });

  return (
    <View style={styles.root}>
      <BackBar title="سطل زباله" onBack={onBack} />

      {files.length > 0 && !selectionMode ? (
        <View style={styles.clearWrap}>
          <Pressable
            accessibilityRole="button"
            onPress={() => setConfirmClear(true)}
            style={({ pressed }) => [styles.clearAllButton, pressed ? styles.clearPressed : null]}
          >
            <Trash2 size={17} color={theme.danger} strokeWidth={2} />
            <Text style={styles.clearAllText}>خالی کردن سطل زباله</Text>
          </Pressable>
          {confirmClear ? (
            <AnimatedConfirm
              message="همهٔ فایل‌های سطل زباله برای همیشه حذف می‌شوند و برنمی‌گردند."
              confirmLabel="حذف همه"
              styles={styles}
              onConfirm={() => {
                setConfirmClear(false);
                onEraseAll();
              }}
              onCancel={() => setConfirmClear(false)}
            />
          ) : null}
        </View>
      ) : null}

      {selectionMode ? (
        <View style={styles.selectionBar}>
          <Text style={styles.selectionCount}>{fa(selectedIds.size)} انتخاب شده</Text>
          <Pressable
            accessibilityRole="button"
            disabled={selectedIds.size === 0}
            onPress={() => {
              onRestoreMany([...selectedIds]);
              exitSelection();
            }}
            style={({ pressed }) => [styles.selectionAction, pressed ? styles.restorePressed : null]}
          >
            <RotateCcw size={16} color={theme.accent} strokeWidth={2} />
            <Text style={styles.selectionActionText}>بازیابی انتخاب‌ها</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            disabled={selectedIds.size === 0}
            onPress={() => setConfirmBulk(true)}
            style={({ pressed }) => [styles.selectionActionDanger, pressed ? styles.clearPressed : null]}
          >
            <Trash2 size={16} color={theme.danger} strokeWidth={2} />
            <Text style={styles.selectionActionDangerText}>حذف همیشگی انتخاب‌ها</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            onPress={exitSelection}
            style={({ pressed }) => [styles.selectionAction, pressed ? styles.cancelPressed : null]}
          >
            <Text style={styles.selectionActionText}>لغو انتخاب</Text>
          </Pressable>
          {confirmBulk && selectedIds.size > 0 ? (
            <AnimatedConfirm
              message={`${fa(selectedIds.size)} فایل انتخاب‌شده برای همیشه حذف می‌شوند و برنمی‌گردند.`}
              confirmLabel="حذف همیشگی"
              styles={styles}
              onConfirm={() => {
                onEraseMany([...selectedIds]);
                exitSelection();
              }}
              onCancel={() => setConfirmBulk(false)}
            />
          ) : null}
        </View>
      ) : null}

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
        renderItem={({ item, index }) => {
          const deleted = deletedLabel(item.deletedAt);
          const selected = selectionMode && selectedIds.has(item.id);
          return (
            <EntranceRow index={index}>
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ selected }}
              onPress={() => {
                if (selectionMode) toggleSelection(item);
              }}
              onLongPress={() => {
                if (!selectionMode) enterSelection(item);
              }}
              style={({ pressed }) => [
                styles.row,
                pressed && selectionMode ? styles.rowPressed : null,
                selected ? styles.rowSelected : null,
              ]}
            >
              <View style={styles.rowMain}>
                <View style={styles.rowText}>
                  <Text style={styles.name} numberOfLines={2}>
                    {item.name}
                  </Text>
                  <Text style={styles.meta}>
                    {formatBytes(item.size)}
                    {deleted ? ` · حذف در ${deleted}` : ''}
                  </Text>
                </View>
                {selected ? (
                  <View style={styles.checkBadge}>
                    <Check size={13} color={theme.onAccent} strokeWidth={3} />
                  </View>
                ) : null}
              </View>
              {!selectionMode ? (
                <>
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
                      onPress={() => setConfirmId(confirmId === item.id ? null : item.id)}
                      style={({ pressed }) => [
                        styles.eraseButton,
                        confirmId === item.id ? styles.eraseConfirm : null,
                        pressed ? styles.erasePressed : null,
                      ]}
                    >
                      <Trash2 size={16} color={confirmId === item.id ? theme.danger : theme.muted} strokeWidth={2} />
                      <Text style={[styles.eraseText, confirmId === item.id ? styles.eraseConfirmText : null]}>
                        حذف همیشگی
                      </Text>
                    </Pressable>
                  </View>
                  {confirmId === item.id ? (
                    <AnimatedConfirm
                      message="این فایل برای همیشه حذف می‌شود و برنمی‌گردد."
                      confirmLabel="حذف همیشگی"
                      styles={styles}
                      onConfirm={() => {
                        setConfirmId(null);
                        onErase(item.id);
                      }}
                      onCancel={() => setConfirmId(null)}
                    />
                  ) : null}
                </>
              ) : null}
            </Pressable>
            </EntranceRow>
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
    clearWrap: {
      paddingHorizontal: theme.spacing.lg,
      paddingTop: theme.spacing.md,
    },
    clearAllButton: {
      flexDirection: 'row-reverse',
      alignItems: 'center',
      justifyContent: 'center',
      gap: theme.spacing.sm,
      borderColor: theme.danger,
      borderWidth: 1,
      borderRadius: theme.radius.md,
      backgroundColor: theme.dangerBg,
      minHeight: 50,
      paddingHorizontal: theme.spacing.md,
    },
    clearPressed: {
      opacity: 0.75,
    },
    clearAllText: {
      color: theme.danger,
      fontFamily: theme.font.semiBold,
      fontSize: 14.5,
      lineHeight: 25,
    },
    selectionBar: {
      flexDirection: 'row-reverse',
      alignItems: 'center',
      flexWrap: 'wrap',
      gap: theme.spacing.sm,
      backgroundColor: theme.surface2,
      borderBottomColor: theme.border,
      borderBottomWidth: 1,
      paddingHorizontal: theme.spacing.lg,
      paddingVertical: theme.spacing.sm,
      marginTop: theme.spacing.md,
      marginHorizontal: theme.spacing.lg,
      borderRadius: theme.radius.md,
      borderWidth: 1,
      borderColor: theme.border,
    },
    selectionCount: {
      color: theme.text,
      fontFamily: theme.font.semiBold,
      fontSize: 13.5,
      lineHeight: 23,
      textAlign: 'right',
      marginEnd: theme.spacing.sm,
    },
    selectionAction: {
      flexDirection: 'row-reverse',
      alignItems: 'center',
      gap: theme.spacing.sm,
      borderColor: theme.border,
      borderWidth: 1,
      borderRadius: theme.radius.sm,
      backgroundColor: theme.surface,
      minHeight: 44,
      justifyContent: 'center',
      paddingHorizontal: theme.spacing.md,
    },
    selectionActionDanger: {
      flexDirection: 'row-reverse',
      alignItems: 'center',
      gap: theme.spacing.sm,
      borderColor: theme.danger,
      borderWidth: 1,
      borderRadius: theme.radius.sm,
      minHeight: 44,
      justifyContent: 'center',
      paddingHorizontal: theme.spacing.md,
    },
    selectionActionText: {
      color: theme.text,
      fontFamily: theme.font.medium,
      fontSize: 13,
      lineHeight: 22,
    },
    selectionActionDangerText: {
      color: theme.danger,
      fontFamily: theme.font.medium,
      fontSize: 13,
      lineHeight: 22,
    },
    confirmBox: {
      backgroundColor: theme.dangerBg,
      borderColor: theme.danger,
      borderWidth: 1,
      borderRadius: theme.radius.md,
      paddingHorizontal: theme.spacing.md,
      paddingVertical: theme.spacing.md,
      marginTop: theme.spacing.md,
      width: '100%',
    },
    confirmText: {
      color: theme.text,
      fontFamily: theme.font.medium,
      fontSize: 13.5,
      lineHeight: 23,
      textAlign: 'right',
    },
    confirmRow: {
      flexDirection: 'row-reverse',
      gap: theme.spacing.sm,
      marginTop: theme.spacing.md,
    },
    confirmButton: {
      flexDirection: 'row-reverse',
      alignItems: 'center',
      gap: theme.spacing.sm,
      backgroundColor: theme.danger,
      borderRadius: theme.radius.sm,
      minHeight: 48,
      justifyContent: 'center',
      paddingHorizontal: theme.spacing.lg,
      flex: 1,
    },
    confirmButtonPressed: {
      opacity: 0.8,
    },
    confirmButtonText: {
      color: theme.onAccent,
      fontFamily: theme.font.semiBold,
      fontSize: 14,
      lineHeight: 24,
    },
    cancelButton: {
      borderColor: theme.border,
      borderWidth: 1,
      borderRadius: theme.radius.sm,
      minHeight: 48,
      justifyContent: 'center',
      paddingHorizontal: theme.spacing.lg,
      backgroundColor: theme.surface,
    },
    cancelPressed: {
      backgroundColor: theme.surface2,
    },
    cancelText: {
      color: theme.text,
      fontFamily: theme.font.medium,
      fontSize: 14,
      lineHeight: 24,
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
    rowPressed: {
      backgroundColor: theme.surface2,
    },
    rowSelected: {
      backgroundColor: theme.accentDim,
      borderColor: theme.accent,
    },
    rowMain: {
      flexDirection: 'row-reverse',
      alignItems: 'flex-start',
      gap: theme.spacing.sm,
    },
    rowText: {
      flex: 1,
      minWidth: 0,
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
    checkBadge: {
      width: 24,
      height: 24,
      borderRadius: 999,
      backgroundColor: theme.accent,
      alignItems: 'center',
      justifyContent: 'center',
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
