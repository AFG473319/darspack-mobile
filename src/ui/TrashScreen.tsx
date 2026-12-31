/**
 * Trash (سطل زباله): multi-select with bulk restore / permanent erase,
 * a clear-all action, and in-place permanent-delete confirmations.
 * Nothing here deletes without an explicit confirmation tap.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { JSX, ReactNode } from 'react';
import {
  Animated,
  BackHandler,
  FlatList,
  Pressable,
  StyleSheet,
  Text,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
import { Check, CheckCheck, RotateCcw, Trash2 } from 'lucide-react-native';
import { formatBytes } from '../core/format';
import { dateKeyFromDate, formatJalaliShort } from '../core/jalali';
import { persianDigits } from '../core/normalize';
import type { LibraryFile } from '../core/types';
import { BackBar } from './BackBar';
import { AnimatedPressable, FadeRise, useActiveFade } from './motion';
import { nextRestoreStep } from './scrollRestore';
import { pruneTrashSelection } from './trashSelection';
import { SelectionDock } from './SelectionDock';
import { useTheme } from './ThemeContext';
import type { ThemeTokens } from './theme';
import { stylesForTheme } from './styleCache';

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
  /**
   * Screen-local state to restore on mount (held by the app shell
   * while this screen is unmounted). All optional; omitted in previews.
   */
  initialScrollOffset?: number;
  onSelectedIdsChange?: (ids: readonly number[]) => void;
  onConfirmIdChange?: (id: number | null) => void;
  onScrollOffsetChange?: (offset: number) => void;
}

/** Screen-local UI state the app shell can hold across unmounts. */
export interface TrashScreenUiState {
  selectedIds: readonly number[];
  confirmId: number | null;
  scrollOffset: number;
}

function fa(n: number): string {
  return persianDigits(String(n));
}

function deletedLabel(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  // The app's own Jalali formatter: Intl's fa-IR calendar depends on
  // the device's ICU data and can print Gregorian dates instead.
  return formatJalaliShort(dateKeyFromDate(date)) || iso.slice(0, 10);
}

/** Permanent-delete confirmation, shown in place where it was asked for. */
function ConfirmBox({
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
  return (
    <FadeRise rise={6} scaleFrom={0.97} style={styles.confirmBox}>
      <Text style={styles.confirmText}>{message}</Text>
      <View style={styles.confirmRow}>
        <AnimatedPressable
          onPress={onConfirm}
          style={styles.confirmButton}
          innerStyle={styles.confirmButtonInner}
        >
          <Trash2 size={16} color={theme.onAccent} strokeWidth={2} />
          <Text style={styles.confirmButtonText}>{confirmLabel}</Text>
        </AnimatedPressable>
        <AnimatedPressable onPress={onCancel} style={styles.cancelButton} innerStyle={styles.cancelButtonInner}>
          <Text style={styles.cancelText}>لغو</Text>
        </AnimatedPressable>
      </View>
    </FadeRise>
  );
}

/** Row surface whose selected tint fades in and out with the selection. */
function SelectedSurface({ selected, children }: { selected: boolean; children: ReactNode }): JSX.Element {
  const { theme } = useTheme();
  const fade = useActiveFade(selected, { enterMs: 160, exitMs: 190 });
  const backgroundColor = fade.value.interpolate({
    inputRange: [0, 1],
    outputRange: [theme.background, theme.accentDim],
  });
  return <Animated.View style={{ backgroundColor }}>{children}</Animated.View>;
}

export function TrashScreen({ files, onBack, onRestore, onRestoreMany, onErase, onEraseMany, onEraseAll, initialConfirmId, initialSelectedIds, initialConfirmClear, initialConfirmBulk, initialScrollOffset, onSelectedIdsChange, onConfirmIdChange, onScrollOffsetChange }: TrashScreenProps): JSX.Element {
  const { theme } = useTheme();
  const styles = stylesForTheme(createStyles, theme);
  // A held selection/confirmation is valid only for files still in
  // the trash; prune the restored starting state against the files
  // on mount, and again whenever the file list changes.
  const initialPrune = useMemo(
    () => pruneTrashSelection(files, initialSelectedIds ?? [], initialConfirmId ?? null),
    // Mount only: later changes are handled by the pruning effect below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  const [confirmId, setConfirmId] = useState<number | null>(initialPrune.confirmId);
  const [selectionMode, setSelectionMode] = useState(initialPrune.selectedIds.length > 0);
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<number>>(
    () => new Set(initialPrune.selectedIds),
  );
  const [confirmBulk, setConfirmBulk] = useState(initialConfirmBulk ?? false);
  const [confirmClear, setConfirmClear] = useState(initialConfirmClear ?? false);

  const notifyRef = useRef({ onSelectedIdsChange, onConfirmIdChange, onScrollOffsetChange });
  notifyRef.current.onSelectedIdsChange = onSelectedIdsChange;
  notifyRef.current.onConfirmIdChange = onConfirmIdChange;
  notifyRef.current.onScrollOffsetChange = onScrollOffsetChange;
  useEffect(() => {
    notifyRef.current.onSelectedIdsChange?.([...selectedIds]);
  }, [selectedIds]);
  useEffect(() => {
    notifyRef.current.onConfirmIdChange?.(confirmId);
  }, [confirmId]);

  // Prune stale ids (files restored or erased elsewhere) so a bulk
  // confirm can never act on a file that is no longer in the trash.
  useEffect(() => {
    const pruned = pruneTrashSelection(files, [...selectedIds], confirmId);
    if (pruned.selectedIds.length !== selectedIds.size) {
      setSelectedIds(new Set(pruned.selectedIds));
      if (pruned.selectedIds.length === 0) {
        setSelectionMode(false);
        setConfirmBulk(false);
      }
    }
    if (pruned.confirmId !== confirmId) setConfirmId(pruned.confirmId);
  }, [files, selectedIds, confirmId]);

  // Scroll restore: ratchet toward the saved offset as the windowed
  // list renders enough content, clamped to what exists; a user drag
  // before the restore lands cancels it.
  const listRef = useRef<FlatList<LibraryFile> | null>(null);
  const scrollOffsetRef = useRef(initialScrollOffset ?? 0);
  const restoreTargetRef = useRef(initialScrollOffset ?? 0);
  const pendingRestoreRef = useRef((initialScrollOffset ?? 0) > 0);
  const layoutHeightRef = useRef(0);
  const restoreAttemptsRef = useRef(0);
  const handleListScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>): void => {
    if (pendingRestoreRef.current) return;
    scrollOffsetRef.current = event.nativeEvent.contentOffset.y;
    notifyRef.current.onScrollOffsetChange?.(scrollOffsetRef.current);
  }, []);
  const handleListContentSizeChange = useCallback((_width: number, height: number): void => {
    if (!pendingRestoreRef.current) return;
    restoreAttemptsRef.current += 1;
    const step = nextRestoreStep({
      target: restoreTargetRef.current,
      contentHeight: height,
      viewportHeight: layoutHeightRef.current,
      attempt: restoreAttemptsRef.current,
    });
    if (step.done) {
      pendingRestoreRef.current = false;
      scrollOffsetRef.current = step.offset;
    }
    listRef.current?.scrollToOffset({ offset: step.offset, animated: false });
  }, []);
  const handleListScrollBeginDrag = useCallback((): void => {
    pendingRestoreRef.current = false;
  }, []);
  useEffect(
    () => () => {
      notifyRef.current.onScrollOffsetChange?.(scrollOffsetRef.current);
    },
    [],
  );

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
          <AnimatedPressable
            onPress={() => setConfirmClear(true)}
            style={styles.clearAllButton}
            innerStyle={styles.clearAllButtonInner}
          >
            <Trash2 size={17} color={theme.danger} strokeWidth={2} />
            <Text style={styles.clearAllText}>خالی کردن سطل زباله</Text>
          </AnimatedPressable>
          {confirmClear ? (
            <ConfirmBox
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

      {selectionMode && confirmBulk && selectedIds.size > 0 ? (
        <View style={styles.confirmWrap}>
          <ConfirmBox
            message={`${fa(selectedIds.size)} فایل انتخاب\u200cشده برای همیشه حذف می\u200cشوند و برنمی\u200cگردند.`}
            confirmLabel="حذف همیشگی"
            styles={styles}
            onConfirm={() => {
              onEraseMany([...selectedIds]);
              exitSelection();
            }}
            onCancel={() => setConfirmBulk(false)}
          />
        </View>
      ) : null}

      <FlatList<LibraryFile>
        ref={listRef}
        data={sorted}
        keyExtractor={(item) => String(item.id)}
        initialNumToRender={12}
        windowSize={5}
        maxToRenderPerBatch={12}
        contentContainerStyle={[styles.listContent, selectionMode ? styles.listContentSelected : null]}
        showsVerticalScrollIndicator={false}
        scrollEventThrottle={16}
        onScroll={handleListScroll}
        onScrollBeginDrag={handleListScrollBeginDrag}
        onLayout={(event) => {
          layoutHeightRef.current = event.nativeEvent.layout.height;
        }}
        onContentSizeChange={handleListContentSizeChange}
        ListEmptyComponent={
          <FadeRise style={styles.emptyBox}>
            <Text style={styles.emptyTitle}>سطل زباله خالی است</Text>
            <Text style={styles.emptyText}>فایل‌های حذف‌شده اینجا می‌مانند تا خودت برگردانی یا پاک کنی.</Text>
          </FadeRise>
        }
        renderItem={({ item, index }) => {
          const deleted = deletedLabel(item.deletedAt);
          const selected = selectionMode && selectedIds.has(item.id);
          return (
            <FadeRise delay={Math.min(index, 8) * 35}>
            <SelectedSurface selected={selected}>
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
                    <ConfirmBox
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
            </SelectedSurface>
            </FadeRise>
          );
        }}
      />

      {/* After the list so the dock is never covered by opaque rows;
          kept mounted while hidden so its dismissal can animate out. */}
      <SelectionDock
        visible={selectionMode}
        count={selectedIds.size}
        onClose={exitSelection}
        actions={[
          {
            key: 'selectAll',
            label: 'همه',
            accessibilityLabel: 'انتخاب همه',
            Icon: CheckCheck,
            disabled: selectedIds.size === files.length,
            onPress: () => setSelectedIds(new Set(files.map((f) => f.id))),
          },
          {
            key: 'restore',
            label: 'بازیابی',
            Icon: RotateCcw,
            disabled: selectedIds.size === 0,
            onPress: () => {
              onRestoreMany([...selectedIds]);
              exitSelection();
            },
          },
          {
            key: 'erase',
            label: 'حذف',
            accessibilityLabel: 'حذف همیشگی',
            Icon: Trash2,
            danger: true,
            disabled: selectedIds.size === 0,
            onPress: () => setConfirmBulk(true),
          },
        ]}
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
      paddingTop: theme.spacing.sm,
      paddingBottom: theme.spacing.xl,
    },
    listContentSelected: {
      paddingBottom: 120,
    },
    confirmWrap: {
      paddingHorizontal: theme.spacing.lg,
      paddingTop: theme.spacing.md,
    },
    emptyBox: {
      alignItems: 'center',
      paddingVertical: theme.spacing.xl + theme.spacing.xl,
      paddingHorizontal: theme.spacing.xl,
      gap: theme.spacing.md,
    },
    emptyTitle: {
      color: theme.text,
      fontFamily: theme.font.bold,
      fontSize: 19,
      lineHeight: 32,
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
      borderRadius: theme.radius.md,
      backgroundColor: theme.dangerBg,
      minHeight: 50,
    },
    clearAllButtonInner: {
      flexDirection: 'row-reverse',
      alignItems: 'center',
      justifyContent: 'center',
      gap: theme.spacing.sm,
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
    confirmBox: {
      backgroundColor: theme.dangerBg,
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
      backgroundColor: theme.danger,
      borderRadius: theme.radius.sm,
      minHeight: 48,
      flex: 1,
    },
    confirmButtonInner: {
      flexDirection: 'row-reverse',
      alignItems: 'center',
      justifyContent: 'center',
      gap: theme.spacing.sm,
      paddingHorizontal: theme.spacing.lg,
    },
    confirmButtonPressed: {
      opacity: 0.8,
    },
    confirmButtonText: {
      color: theme.onDanger,
      fontFamily: theme.font.semiBold,
      fontSize: 14,
      lineHeight: 24,
    },
    cancelButton: {
      borderRadius: theme.radius.sm,
      minHeight: 48,
      backgroundColor: theme.surface,
    },
    cancelButtonInner: {
      paddingHorizontal: theme.spacing.lg,
    },
    cancelPressed: {
      opacity: 0.75,
    },
    cancelText: {
      color: theme.text,
      fontFamily: theme.font.medium,
      fontSize: 14,
      lineHeight: 24,
    },
    row: {
      borderBottomColor: theme.borderSoft,
      borderBottomWidth: 1,
      paddingHorizontal: theme.spacing.lg,
      paddingVertical: theme.spacing.md + 2,
    },
    rowPressed: {
      backgroundColor: theme.surface2,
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
      borderRadius: theme.radius.sm,
      minHeight: 44,
      justifyContent: 'center',
      paddingHorizontal: theme.spacing.sm,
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
      borderRadius: theme.radius.sm,
      minHeight: 44,
      justifyContent: 'center',
      paddingHorizontal: theme.spacing.sm,
    },
    erasePressed: {
      backgroundColor: theme.dangerBg,
    },
    eraseConfirm: {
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
