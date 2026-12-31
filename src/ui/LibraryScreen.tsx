/**
 * Main library screen (standalone, on-device files only).
 *
 * One header, one search field, and one quiet filter row that opens
 * the filter sheet — no permanent chip rows. The add panel offers the
 * file picker and the folder picker; shared files arrive on their own
 * and land in the import review. Files are listed as ruled rows, not
 * cards: a hairline between files, a coloured spine for the kind.
 */
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ComponentRef, JSX } from 'react';
import {
  ActivityIndicator,
  Animated,
  BackHandler,
  Easing,
  FlatList,
  PanResponder,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  TextInput,
  View,
  type GestureResponderEvent,
  type ListRenderItemInfo,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
import { countBySubject, searchFiles, unclassifiedCount } from '../core/search';
import { persianDigits } from '../core/normalize';
import type { FileKind, LibraryFile } from '../core/types';
import type { FileIssue } from '../core/dedupe';
import { CheckCheck, ChevronLeft, FileUp, FolderOpen, Pencil, Plus, Search, Settings as SettingsIcon, SlidersHorizontal, Sparkles, Trash2, X } from 'lucide-react-native';
import { FileRow } from './FileRow';
import { AnimatedPressable, FadeRise } from './motion';
import { SECTION_SWITCH_HEIGHT, SectionSwitch } from './SectionSwitch';
import { SelectionDock } from './SelectionDock';
import { FilterSheet } from './FilterSheet';
import type { SubjectFilter } from './FilterSheet';
import { nextRestoreStep } from './scrollRestore';
import { useTheme } from './ThemeContext';
import type { ThemeTokens } from './theme';
import { stylesForTheme } from './styleCache';

export interface LibraryScreenProps {
  files: LibraryFile[];
  issues: Map<number, FileIssue>;
  trashCount: number;
  busy: string | null;
  onAddFiles: () => void;
  onAddFolder: () => void;
  onOpenTrash: () => void;
  onOpenSettings: () => void;
  /** Opens a fresh AI chat; omitted in preview harnesses. */
  onOpenAiChat?: () => void;
  onOpenPlanner: () => void;
  /** Overdue + due-today tasks, shown as the planner switch badge. */
  plannerBadge: number;
  onSelectFile: (file: LibraryFile) => void;
  onRevalidate: () => void;
  onBulkEdit: (ids: number[]) => void;
  onBulkTrash: (ids: number[]) => void;
  onCancelImport?: () => void;
  importCancelling?: boolean;
  /** Optional starting UI state for preview harnesses; omitted in the app. */
  initialQuery?: string;
  initialKindFilter?: FileKind | null;
  initialSubjectFilter?: SubjectFilter;
  initialFilterOpen?: boolean;
  initialAddPanelOpen?: boolean;
  initialSelectedIds?: readonly number[];
  /**
   * Whether this section is the visible one. An inactive section
   * ignores hardware back; omitted in previews (treated as active).
   */
  active?: boolean;
  /**
   * Reserve the section-switch slot without rendering the switch:
   * the app shell draws one shared switch over both home sections.
   */
  hideSectionSwitch?: boolean;
  /** Reports the reserved slot's Y offset within this screen. */
  onSectionSwitchLayout?: (y: number) => void;
  /**
   * Screen-local state to restore on mount (held by the app shell
   * while this screen is unmounted). All optional; omitted in previews.
   */
  initialScrollOffset?: number;
  onQueryChange?: (query: string) => void;
  onKindFilterChange?: (kind: FileKind | null) => void;
  onSubjectFilterChange?: (subject: SubjectFilter) => void;
  onSelectionChange?: (ids: readonly number[]) => void;
  onScrollOffsetChange?: (offset: number) => void;
  onFilterOpenChange?: (open: boolean) => void;
  onAddPanelOpenChange?: (open: boolean) => void;
}

/** Screen-local UI state the app shell can hold across unmounts. */
export interface LibraryScreenUiState {
  query: string;
  kindFilter: FileKind | null;
  subjectFilter: SubjectFilter;
  filterOpen: boolean;
  addPanelOpen: boolean;
  selectedIds: readonly number[];
  scrollOffset: number;
}

function keyExtractor(item: LibraryFile): string {
  return String(item.id);
}

function fa(n: number): string {
  return persianDigits(String(n));
}

function filterSummary(
  kindFilter: FileKind | null,
  subjectFilter: SubjectFilter,
): string {
  const parts: string[] = [];
  if (subjectFilter === 'unclassified') parts.push('بدون درس');
  else if (subjectFilter) parts.push(subjectFilter);
  if (kindFilter) parts.push(kindFilter);
  return parts.length > 0 ? parts.join(' · ') : 'همهٔ فایل‌ها';
}

/** One way to add files, as a plain list row inside the add panel. */
function AddOptionRow({
  title,
  hint,
  onPress,
  styles,
  Icon,
  iconColor,
}: {
  title: string;
  hint: string;
  onPress: () => void;
  styles: ReturnType<typeof createStyles>;
  Icon: typeof FileUp;
  iconColor: string;
}): JSX.Element {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [styles.addOption, pressed ? styles.addOptionPressed : null]}
    >
      <Icon size={21} color={iconColor} strokeWidth={1.9} />
      <View style={styles.addOptionText}>
        <Text style={styles.addOptionTitle}>{title}</Text>
        <Text style={styles.addOptionHint}>{hint}</Text>
      </View>
      <ChevronLeft size={19} color={iconColor} strokeWidth={2.2} />
    </Pressable>
  );
}

export const LibraryScreen = memo(function LibraryScreen({
  files,
  issues,
  trashCount,
  busy,
  onAddFiles,
  onAddFolder,
  onOpenTrash,
  onOpenSettings,
  onOpenAiChat,
  onOpenPlanner,
  plannerBadge,
  onSelectFile,
  onRevalidate,
  onBulkEdit,
  onBulkTrash,
  onCancelImport,
  importCancelling,
  initialQuery,
  initialKindFilter,
  initialSubjectFilter,
  initialFilterOpen,
  initialAddPanelOpen,
  initialSelectedIds,
  active = true,
  hideSectionSwitch = false,
  onSectionSwitchLayout,
  initialScrollOffset,
  onQueryChange,
  onKindFilterChange,
  onSubjectFilterChange,
  onSelectionChange,
  onScrollOffsetChange,
  onFilterOpenChange,
  onAddPanelOpenChange,
}: LibraryScreenProps): JSX.Element {
  const { theme } = useTheme();
  const styles = stylesForTheme(createStyles, theme);
  const [query, setQuery] = useState(initialQuery ?? '');
  const [kindFilter, setKindFilter] = useState<FileKind | null>(initialKindFilter ?? null);
  const [subjectFilter, setSubjectFilter] = useState<SubjectFilter>(initialSubjectFilter ?? null);
  const [filterOpen, setFilterOpen] = useState(initialFilterOpen ?? false);
  const [addPanelOpen, setAddPanelOpen] = useState(initialAddPanelOpen ?? false);
  const [selectionMode, setSelectionMode] = useState((initialSelectedIds?.length ?? 0) > 0);
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<number>>(() => new Set(initialSelectedIds ?? []));

  // Latest notify callbacks for stable wrapper setters: the app shell
  // may inline these, and the wrappers must not churn when it does.
  const notifyRef = useRef({ onQueryChange, onKindFilterChange, onSubjectFilterChange, onSelectionChange, onScrollOffsetChange, onFilterOpenChange, onAddPanelOpenChange });
  notifyRef.current.onQueryChange = onQueryChange;
  notifyRef.current.onKindFilterChange = onKindFilterChange;
  notifyRef.current.onSubjectFilterChange = onSubjectFilterChange;
  notifyRef.current.onSelectionChange = onSelectionChange;
  notifyRef.current.onScrollOffsetChange = onScrollOffsetChange;
  notifyRef.current.onFilterOpenChange = onFilterOpenChange;
  notifyRef.current.onAddPanelOpenChange = onAddPanelOpenChange;

  const changeQuery = useCallback((next: string): void => {
    setQuery(next);
    notifyRef.current.onQueryChange?.(next);
  }, []);
  const changeKindFilter = useCallback((kind: FileKind | null): void => {
    setKindFilter(kind);
    notifyRef.current.onKindFilterChange?.(kind);
  }, []);
  const changeSubjectFilter = useCallback((subject: SubjectFilter): void => {
    setSubjectFilter(subject);
    notifyRef.current.onSubjectFilterChange?.(subject);
  }, []);
  const clearKindAndSubject = useCallback((): void => {
    changeKindFilter(null);
    changeSubjectFilter(null);
  }, [changeKindFilter, changeSubjectFilter]);
  const changeFilterOpen = useCallback((open: boolean): void => {
    setFilterOpen(open);
    notifyRef.current.onFilterOpenChange?.(open);
  }, []);
  const changeAddPanelOpen = useCallback((open: boolean): void => {
    setAddPanelOpen(open);
    notifyRef.current.onAddPanelOpenChange?.(open);
  }, []);

  // Add panel mount/anim: closing plays a short fade+rises out before
  // unmounting instead of vanishing in one frame.
  const [addPanelMounted, setAddPanelMounted] = useState(initialAddPanelOpen ?? false);
  const addPanelAnim = useRef(new Animated.Value(initialAddPanelOpen ? 1 : 0)).current;
  useEffect(() => {
    if (addPanelOpen) {
      setAddPanelMounted(true);
      addPanelAnim.setValue(0);
      Animated.timing(addPanelAnim, {
        toValue: 1,
        duration: 210,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }).start();
    } else {
      Animated.timing(addPanelAnim, {
        toValue: 0,
        duration: 150,
        easing: Easing.in(Easing.cubic),
        useNativeDriver: true,
      }).start(({ finished }) => {
        if (finished) setAddPanelMounted(false);
      });
    }
  }, [addPanelOpen, addPanelAnim]);

  // Hold-and-slide range selection: a long-press arms a scrub session;
  // sliding the still-held finger extends the selection from the
  // anchor row and auto-scrolls near the list edges. Refs (not state)
  // drive the responder handlers so they never see stale values.
  const listRef = useRef<FlatList<LibraryFile> | null>(null);
  const listWrapRef = useRef<ComponentRef<typeof View>>(null);
  const rowHeightsRef = useRef(new Map<number, number>());
  const scrollOffsetRef = useRef(initialScrollOffset ?? 0);
  const restoreTargetRef = useRef(initialScrollOffset ?? 0);
  const pendingRestoreRef = useRef((initialScrollOffset ?? 0) > 0);
  const scrollNotifyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const visibleFilesRef = useRef<LibraryFile[]>([]);
  const onSelectFileRef = useRef(onSelectFile);
  onSelectFileRef.current = onSelectFile;
  const selectionModeRef = useRef(selectionMode);
  const selectedIdsRef = useRef(selectedIds);
  selectionModeRef.current = selectionMode;
  selectedIdsRef.current = selectedIds;
  const scrubArmedRef = useRef(false);
  const scrubAnchorRef = useRef(0);
  const scrubFilesRef = useRef<LibraryFile[]>([]);
  const scrubAddedRef = useRef<ReadonlySet<number>>(new Set());
  const scrubPageYRef = useRef<number | null>(null);
  const listWindowRef = useRef({ y: 0, height: 0 });
  const autoScrollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const autoScrollDirRef = useRef(0);

  const handleListScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>): void => {
    scrollOffsetRef.current = event.nativeEvent.contentOffset.y;
    // Transient offsets from the restore ratchet below must not be
    // reported as the reader's position.
    if (pendingRestoreRef.current) return;
    if (scrollNotifyTimerRef.current) return;
    scrollNotifyTimerRef.current = setTimeout(() => {
      scrollNotifyTimerRef.current = null;
      notifyRef.current.onScrollOffsetChange?.(scrollOffsetRef.current);
    }, 400);
  }, []);

  const layoutHeightRef = useRef(0);
  const restoreAttemptsRef = useRef(0);
  const handleListContentSizeChange = useCallback((_width: number, height: number): void => {
    if (!pendingRestoreRef.current) return;
    // The list only renders a window of cells, so a deep offset is
    // clamped until scrolling renders enough content: ratchet toward
    // the target as the content grows, and give up after a few rounds
    // (the offset may simply no longer exist). The finished offset is
    // clamped to the rendered content, so a shorter list lands at its
    // reachable bottom instead of past the end.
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

  // A user drag before the restore lands takes over the list; the
  // ratchet must not keep pulling it back to the saved offset.
  const handleListScrollBeginDrag = useCallback((): void => {
    pendingRestoreRef.current = false;
  }, []);

  useEffect(
    () => () => {
      if (scrollNotifyTimerRef.current) clearTimeout(scrollNotifyTimerRef.current);
      notifyRef.current.onScrollOffsetChange?.(scrollOffsetRef.current);
    },
    [],
  );

  const stopAutoScroll = useCallback((): void => {
    if (autoScrollTimerRef.current) {
      clearInterval(autoScrollTimerRef.current);
      autoScrollTimerRef.current = null;
    }
    autoScrollDirRef.current = 0;
  }, []);

  const endScrub = useCallback((): void => {
    scrubArmedRef.current = false;
    scrubPageYRef.current = null;
    stopAutoScroll();
  }, [stopAutoScroll]);

  useEffect(() => stopAutoScroll, []);

  // Back with the filter sheet open only closes the sheet — it must
  // never fall through to the app-level handler and exit the app.
  useEffect(() => {
    if (!filterOpen || !active) return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      changeFilterOpen(false);
      return true;
    });
    return () => subscription.remove();
  }, [filterOpen, active, changeFilterOpen]);

  // Multi-selection: long-press a row to enter, taps toggle. Hardware
  // back exits selection mode (never the app from here).
  useEffect(() => {
    if (!selectionMode) {
      endScrub();
      return;
    }
    if (!active) return undefined;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      setSelectionMode(false);
      setSelectedIds(new Set());
      return true;
    });
    return () => subscription.remove();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectionMode, active]);

  // Prune stale ids (files trashed/edited away) so the bar never counts ghosts.
  useEffect(() => {
    if (!selectionMode) return;
    const existing = new Set(files.map((f) => f.id));
    const next = new Set([...selectedIds].filter((id) => existing.has(id)));
    if (next.size !== selectedIds.size) {
      setSelectedIds(next);
      if (next.size === 0) setSelectionMode(false);
    }
  }, [files, selectionMode, selectedIds]);

  useEffect(() => {
    notifyRef.current.onSelectionChange?.([...selectedIds]);
  }, [selectedIds]);

  const enterSelection = useCallback((file: LibraryFile): void => {
    const next = new Set([file.id]);
    selectedIdsRef.current = next;
    setSelectionMode(true);
    setSelectedIds(next);
  }, []);

  const toggleSelection = useCallback((file: LibraryFile): void => {
    const next = new Set(selectedIdsRef.current);
    if (next.has(file.id)) next.delete(file.id);
    else next.add(file.id);
    selectedIdsRef.current = next;
    setSelectedIds(next);
    if (next.size === 0) setSelectionMode(false);
  }, []);

  const exitSelection = useCallback((): void => {
    endScrub();
    selectedIdsRef.current = new Set();
    setSelectionMode(false);
    setSelectedIds(new Set());
  }, [endScrub]);

  const handleRowPress = useCallback(
    (file: LibraryFile): void => {
      if (selectionModeRef.current) toggleSelection(file);
      else onSelectFileRef.current(file);
    },
    [toggleSelection],
  );

  const kindCounts = useMemo(() => {
    const counts = new Map<FileKind, number>();
    for (const file of files) {
      if (file.kind) counts.set(file.kind, (counts.get(file.kind) ?? 0) + 1);
    }
    return counts;
  }, [files]);

  const subjectCounts = useMemo(() => countBySubject(files), [files]);
  const unclassified = useMemo(() => unclassifiedCount(files), [files]);

  const visibleFiles = useMemo(() => {
    const filters: { kind?: FileKind; subjectName?: string; unclassifiedOnly?: boolean } = {};
    if (kindFilter) filters.kind = kindFilter;
    if (subjectFilter === 'unclassified') filters.unclassifiedOnly = true;
    else if (subjectFilter) filters.subjectName = subjectFilter;
    return searchFiles(files, query, filters);
  }, [files, query, kindFilter, subjectFilter]);

  visibleFilesRef.current = visibleFiles;

  const selectAllVisible = useCallback((): void => {
    const next = new Set(visibleFilesRef.current.map((f) => f.id));
    selectedIdsRef.current = next;
    setSelectedIds(next);
  }, []);

  /** Index of the scrubbed file under a content Y, from measured row heights. */
  const indexAtContentY = useCallback((contentY: number): number => {
    const scrubFiles = scrubFilesRef.current;
    if (scrubFiles.length === 0) return 0;
    const measured = [...rowHeightsRef.current.values()];
    const fallback = measured.length > 0 ? measured.reduce((a, b) => a + b, 0) / measured.length : 61;
    let y = theme.spacing.xs; // listContent paddingTop
    for (let i = 0; i < scrubFiles.length; i += 1) {
      const h = rowHeightsRef.current.get(scrubFiles[i].id) ?? fallback;
      if (contentY < y + h) return i;
      y += h;
    }
    return scrubFiles.length - 1;
  }, [theme]);

  /** Selection = pre-scrub selection plus the anchor..index range. */
  const applyScrubRange = useCallback((index: number): void => {
    const scrubFiles = scrubFilesRef.current;
    const anchor = scrubAnchorRef.current;
    const lo = Math.min(anchor, index);
    const hi = Math.max(anchor, index);
    const desired = new Set(scrubFiles.slice(lo, hi + 1).map((f) => f.id));
    const next = new Set(selectedIdsRef.current);
    scrubAddedRef.current.forEach((id) => next.delete(id));
    desired.forEach((id) => next.add(id));
    scrubAddedRef.current = desired;
    selectedIdsRef.current = next;
    setSelectedIds(next);
  }, []);

  const scrubToPageY = useCallback((pageY: number): void => {
    if (!scrubArmedRef.current) return;
    scrubPageYRef.current = pageY;
    const win = listWindowRef.current;
    if (win.height <= 0) return;
    const relY = pageY - win.y;
    applyScrubRange(indexAtContentY(scrollOffsetRef.current + relY));
    // Near either edge, keep scrolling under the held finger.
    const edge = 72;
    const dir = relY < edge ? -1 : relY > win.height - edge ? 1 : 0;
    if (dir === 0) {
      stopAutoScroll();
      return;
    }
    if (autoScrollTimerRef.current && autoScrollDirRef.current === dir) return;
    stopAutoScroll();
    autoScrollDirRef.current = dir;
    autoScrollTimerRef.current = setInterval(() => {
      const y = scrubPageYRef.current;
      if (y === null || !scrubArmedRef.current) {
        stopAutoScroll();
        return;
      }
      const nextOffset = Math.max(0, scrollOffsetRef.current + autoScrollDirRef.current * 12);
      listRef.current?.scrollToOffset({ offset: nextOffset, animated: false });
      const rel = y - listWindowRef.current.y;
      applyScrubRange(indexAtContentY(nextOffset + rel));
    }, 16);
  }, [applyScrubRange, indexAtContentY, stopAutoScroll]);

  /** Long-press: enter selection (or re-anchor), then arm slide-scrubbing. */
  const handleRowLongPress = useCallback(
    (file: LibraryFile, index: number): void => {
      if (!selectionModeRef.current) enterSelection(file);
      const visible = visibleFilesRef.current;
      const found = visible.findIndex((f) => f.id === file.id);
      scrubFilesRef.current = visible;
      scrubAnchorRef.current = found >= 0 ? found : index;
      scrubAddedRef.current = new Set();
      scrubArmedRef.current = true;
      scrubPageYRef.current = null;
      listWrapRef.current?.measureInWindow((_x, y, _w, h) => {
        listWindowRef.current = { y, height: h };
      });
    },
    [enterSelection],
  );

  const handleRowMeasure = useCallback((fileId: number, height: number): void => {
    rowHeightsRef.current.set(fileId, height);
  }, []);

  const handleListTouchMove = useCallback(
    (event: GestureResponderEvent): void => {
      scrubToPageY(event.nativeEvent.pageY);
    },
    [scrubToPageY],
  );
  const handleListTouchEnd = useCallback((): void => {
    endScrub();
  }, [endScrub]);

  // The wrapper only claims the touch stream while a scrub session is
  // armed (a long-press is being held); otherwise taps and native
  // scrolling behave exactly as before. Handlers read refs only, so
  // the responder is created once.
  const listPanResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponderCapture: () => scrubArmedRef.current,
        onMoveShouldSetPanResponderCapture: () => scrubArmedRef.current,
        onPanResponderTerminationRequest: () => scrubArmedRef.current,
        onPanResponderGrant: (event) => scrubToPageY(event.nativeEvent.pageY),
        onPanResponderMove: (event) => scrubToPageY(event.nativeEvent.pageY),
        onPanResponderRelease: () => endScrub(),
        onPanResponderTerminate: () => endScrub(),
      }),
    [scrubToPageY, endScrub],
  );

  const hasActiveFilter = Boolean(query.trim() || kindFilter || subjectFilter !== null);
  const summary = useMemo(() => filterSummary(kindFilter, subjectFilter), [kindFilter, subjectFilter]);

  const clearFilters = useCallback((): void => {
    changeQuery('');
    changeKindFilter(null);
    changeSubjectFilter(null);
  }, [changeQuery, changeKindFilter, changeSubjectFilter]);

  const renderFileRow = useCallback(
    ({ item, index }: ListRenderItemInfo<LibraryFile>) => (
      <FileRow
        file={item}
        issueKind={issues.get(item.id)?.kind ?? null}
        index={index}
        selected={selectionMode && selectedIds.has(item.id)}
        onPress={handleRowPress}
        onLongPress={handleRowLongPress}
        onMeasureRow={handleRowMeasure}
      />
    ),
    [issues, selectionMode, selectedIds, handleRowPress, handleRowLongPress, handleRowMeasure],
  );

  const listExtraData = useMemo(
    () => ({ issues, selectionMode, selectedIds }),
    [issues, selectionMode, selectedIds],
  );

  const listContentStyle = useMemo(
    () => [styles.listContent, selectionMode ? styles.listContentSelected : null],
    [styles, selectionMode],
  );

  const refreshControl = useMemo(
    () => (
      <RefreshControl
        refreshing={false}
        onRefresh={onRevalidate}
        tintColor={theme.accent}
        colors={[theme.accent]}
      />
    ),
    [onRevalidate, theme.accent],
  );

  const listEmpty = useMemo(
    () =>
      files.length === 0 ? (
        <FadeRise style={styles.emptyBox}>
          <Text style={styles.emptyTitle}>کتابخانه‌ات خالی است</Text>
          <Text style={styles.emptyText}>
            فایل‌های درسی‌ات را اضافه کن تا همیشه پیداشان کنی؛ مثلاً جزوه‌ها و نمونه‌سوال‌ها.
          </Text>
          <View style={styles.emptyButtons}>
            <AnimatedPressable onPress={onAddFiles} style={styles.emptyPrimary} innerStyle={styles.emptyPrimaryInner}>
              <Text style={styles.emptyPrimaryText}>انتخاب فایل‌ها</Text>
            </AnimatedPressable>
            <AnimatedPressable onPress={onAddFolder} style={styles.emptySecondary} innerStyle={styles.emptySecondaryInner}>
              <Text style={styles.emptySecondaryText}>انتخاب پوشه</Text>
            </AnimatedPressable>
          </View>
          <Text style={styles.emptyHint}>
            از برنامه‌های دیگر هم می‌توانی با «اشتراک‌گذاری» فایل بفرستی به درس‌پک.
          </Text>
        </FadeRise>
      ) : (
        <FadeRise style={styles.emptyBox}>
          <Text style={styles.emptyTitle}>فایلی پیدا نشد</Text>
          {hasActiveFilter ? (
            <AnimatedPressable onPress={clearFilters} style={styles.clearFiltersButton} innerStyle={styles.clearFiltersButtonInner}>
              <Text style={styles.clearFiltersText}>پاک کردن فیلترها</Text>
            </AnimatedPressable>
          ) : null}
        </FadeRise>
      ),
    [files.length, hasActiveFilter, styles, onAddFiles, onAddFolder, clearFilters],
  );

  const visibleCount = visibleFiles.length;
  const totalCount = files.length;
  const listFooter = useMemo(
    () =>
      visibleCount > 0 ? (
        <Text style={styles.footer}>
          {hasActiveFilter
            ? `نمایش ${fa(visibleCount)} از ${fa(totalCount)} فایل`
            : `${fa(visibleCount)} فایل`}
        </Text>
      ) : undefined,
    [visibleCount, totalCount, hasActiveFilter, styles],
  );

  const dockActions = useMemo(
    () => [
      {
        key: 'selectAll',
        label: 'همه',
        accessibilityLabel: 'انتخاب همه',
        Icon: CheckCheck,
        disabled: selectedIds.size === visibleFiles.length,
        onPress: selectAllVisible,
      },
      {
        key: 'edit',
        label: 'ویرایش',
        accessibilityLabel: 'ویرایش گروهی',
        Icon: Pencil,
        disabled: selectedIds.size === 0,
        onPress: () => onBulkEdit([...selectedIds]),
      },
      {
        key: 'trash',
        label: 'حذف',
        accessibilityLabel: 'انتقال به سطل زباله',
        Icon: Trash2,
        danger: true,
        disabled: selectedIds.size === 0,
        onPress: () => {
          onBulkTrash([...selectedIds]);
          exitSelection();
        },
      },
    ],
    [selectedIds, visibleFiles.length, onBulkEdit, onBulkTrash, selectAllVisible, exitSelection],
  );

  return (
    <View style={styles.root}>
      {/* Header */}
      <View style={styles.header}>
        <View style={styles.headerText}>
          <Text style={styles.title} numberOfLines={1}>
            درس‌پک
          </Text>
          <Text style={styles.subtitle} numberOfLines={1}>
            {fa(files.length)} فایل در کتابخانه
          </Text>
        </View>
        <AnimatedPressable
          accessibilityLabel="سطل زباله"
          onPress={onOpenTrash}
          style={styles.iconButton}
        >
          <Trash2 size={20} color={theme.text} strokeWidth={1.9} />
          {trashCount > 0 ? (
            <View style={styles.trashBadge}>
              <Text style={styles.trashBadgeText}>{fa(trashCount)}</Text>
            </View>
          ) : null}
        </AnimatedPressable>
        {onOpenAiChat ? (
          <AnimatedPressable
            accessibilityLabel="دستیار هوشمند"
            onPress={onOpenAiChat}
            style={styles.iconButton}
          >
            <Sparkles size={20} color={theme.accent} strokeWidth={1.9} />
          </AnimatedPressable>
        ) : null}
        <AnimatedPressable
          accessibilityLabel="تنظیمات"
          onPress={onOpenSettings}
          style={styles.iconButton}
        >
          <SettingsIcon size={20} color={theme.text} strokeWidth={1.9} />
        </AnimatedPressable>
        <AnimatedPressable
          accessibilityLabel="افزودن فایل"
          onPress={() => changeAddPanelOpen(!addPanelOpen)}
          style={styles.addButton}
          innerStyle={styles.addButtonInner}
        >
          <Plus size={17} color={theme.onAccent} strokeWidth={2.6} />
          <Text style={styles.addText}>فایل</Text>
        </AnimatedPressable>
      </View>

      {hideSectionSwitch ? (
        <View
          style={[styles.switchMount, styles.switchSpacer]}
          onLayout={(event) => onSectionSwitchLayout?.(event.nativeEvent.layout.y)}
        />
      ) : (
        <FadeRise delay={30} style={styles.switchMount}>
          <SectionSwitch
            active="library"
            onSelect={(section) => { if (section === 'planner') onOpenPlanner(); }}
            plannerBadge={plannerBadge}
          />
        </FadeRise>
      )}

      {addPanelMounted ? (
        <Animated.View
          style={[
            styles.addPanel,
            {
              opacity: addPanelAnim,
              transform: [
                { translateY: addPanelAnim.interpolate({ inputRange: [0, 1], outputRange: [10, 0] }) },
                { scale: addPanelAnim.interpolate({ inputRange: [0, 1], outputRange: [0.985, 1] }) },
              ],
            },
          ]}
        >
          <FadeRise delay={40} rise={14} scaleFrom={0.97}>
            <AddOptionRow
              styles={styles}
              Icon={FileUp}
              iconColor={theme.accent}
              title="انتخاب فایل‌ها"
              hint="یک یا چند فایل از گوشی"
              onPress={() => {
                changeAddPanelOpen(false);
                onAddFiles();
              }}
            />
          </FadeRise>
          <FadeRise delay={100} rise={14} scaleFrom={0.97}>
            <AddOptionRow
              styles={styles}
              Icon={FolderOpen}
              iconColor={theme.accent}
              title="انتخاب پوشه"
              hint="همهٔ فایل‌های داخل یک پوشه"
              onPress={() => {
                changeAddPanelOpen(false);
                onAddFolder();
              }}
            />
          </FadeRise>
        </Animated.View>
      ) : null}

      {busy ? (
        <FadeRise rise={6} style={styles.busyRow}>
          <ActivityIndicator color={theme.accent} />
          <Text style={styles.busyText}>{busy}</Text>
          {onCancelImport ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="لغو افزودن فایل‌ها"
              accessibilityState={{ disabled: Boolean(importCancelling) }}
              disabled={importCancelling}
              onPress={onCancelImport}
              style={({ pressed }) => [
                styles.busyCancel,
                importCancelling ? styles.busyCancelDisabled : null,
                pressed ? styles.busyCancelPressed : null,
              ]}
            >
              <X size={15} color={theme.danger} strokeWidth={2.2} />
              <Text style={styles.busyCancelText}>
                {importCancelling ? 'در حال لغو…' : 'لغو افزودن'}
              </Text>
            </Pressable>
          ) : null}
        </FadeRise>
      ) : null}

      {/* Search */}
      <FadeRise delay={60} style={styles.searchMount}>
      <View style={styles.searchWrap}>
        <Search size={19} color={theme.faint} strokeWidth={2} />
        <TextInput
          value={query}
          onChangeText={changeQuery}
          placeholder="جست‌وجو در فایل‌ها…"
          placeholderTextColor={theme.faint}
          returnKeyType="search"
          style={styles.searchInput}
        />
        {query ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="پاک کردن جست‌وجو"
            onPress={() => changeQuery('')}
            style={styles.clearButton}
          >
            <X size={19} color={theme.muted} strokeWidth={2.2} />
          </Pressable>
        ) : null}
      </View>
      </FadeRise>

      {/* Filter row (opens the sheet) */}
      <FadeRise delay={120} style={styles.filterMount}>
      <Pressable
        accessibilityRole="button"
        onPress={() => changeFilterOpen(true)}
        style={({ pressed }) => [styles.filterBar, pressed ? styles.filterBarPressed : null]}
      >
        <SlidersHorizontal size={17} color={theme.accent} strokeWidth={2} />
        <Text style={styles.filterSummary} numberOfLines={1}>
          {summary}
          {hasActiveFilter ? ` · ${fa(visibleFiles.length)} نتیجه` : ''}
        </Text>
        <Text style={styles.filterAction}>فیلتر</Text>
      </Pressable>
      </FadeRise>

      {unclassified > 0 && subjectFilter !== 'unclassified' ? (
        <FadeRise rise={6} style={styles.nudgeMount}>
          <Pressable
            accessibilityRole="button"
            onPress={() => changeSubjectFilter('unclassified')}
            style={styles.nudgeRow}
          >
            <Text style={styles.nudgeText}>
              {fa(unclassified)} فایل هنوز درس ندارد — نمایش آن‌ها
            </Text>
          </Pressable>
        </FadeRise>
      ) : null}

      {/* File list */}
      <View style={styles.listWrap} ref={listWrapRef} {...listPanResponder.panHandlers}>
      <FlatList<LibraryFile>
        ref={listRef}
        data={visibleFiles}
        keyExtractor={keyExtractor}
        extraData={listExtraData}
        initialNumToRender={12}
        windowSize={5}
        maxToRenderPerBatch={12}
        onScroll={handleListScroll}
        onScrollBeginDrag={handleListScrollBeginDrag}
        onLayout={(event) => {
          layoutHeightRef.current = event.nativeEvent.layout.height;
        }}
        onContentSizeChange={handleListContentSizeChange}
        scrollEventThrottle={16}
        onTouchMove={handleListTouchMove}
        onTouchEnd={handleListTouchEnd}
        renderItem={renderFileRow}
        contentContainerStyle={listContentStyle}
        refreshControl={refreshControl}
        ListEmptyComponent={listEmpty}
        ListFooterComponent={listFooter}
      />
      </View>

      <FilterSheet
        visible={filterOpen}
        kindFilter={kindFilter}
        subjectFilter={subjectFilter}
        kindCounts={kindCounts}
        subjectCounts={subjectCounts}
        unclassifiedCount={unclassified}
        totalCount={files.length}
        onSelectKind={changeKindFilter}
        onSelectSubject={changeSubjectFilter}
        onClearAll={clearKindAndSubject}
        onClose={() => changeFilterOpen(false)}
      />

      {/* Mounted last so the dock draws above the list's opaque rows;
          kept mounted while hidden so its dismissal can animate out. */}
      <SelectionDock
        visible={selectionMode}
        count={selectedIds.size}
        onClose={exitSelection}
        actions={dockActions}
      />
    </View>
  );
});

function createStyles(theme: ThemeTokens) {
  return StyleSheet.create({
    root: {
      flex: 1,
      backgroundColor: theme.background,
    },
    header: {
      flexDirection: 'row-reverse',
      alignItems: 'flex-end',
      backgroundColor: theme.background,
      paddingHorizontal: theme.spacing.lg,
      paddingTop: theme.spacing.sm,
      paddingBottom: theme.spacing.xs,
      gap: theme.spacing.xs,
    },
    headerText: {
      flex: 1,
      minWidth: 0,
    },
    title: {
      color: theme.text,
      fontFamily: theme.font.bold,
      fontSize: 23,
      lineHeight: 34,
      textAlign: 'right',
    },
    subtitle: {
      color: theme.muted,
      fontFamily: theme.font.regular,
      fontSize: 12,
      lineHeight: 19,
      textAlign: 'right',
    },
    iconButton: {
      width: 44,
      height: 44,
      borderRadius: theme.radius.pill,
    },
    ghostPressed: {
      backgroundColor: theme.surface2,
    },
    trashBadge: {
      position: 'absolute',
      top: 2,
      right: 2,
      minWidth: 18,
      height: 18,
      borderRadius: 999,
      backgroundColor: theme.danger,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: 4,
    },
    trashBadgeText: {
      color: theme.onDanger,
      fontFamily: theme.font.bold,
      fontSize: 10,
      lineHeight: 14,
      textAlign: 'center',
    },
    addButton: {
      backgroundColor: theme.accent,
      borderRadius: theme.radius.pill,
      minHeight: 40,
      marginRight: theme.spacing.sm,
    },
    addButtonInner: {
      flexDirection: 'row-reverse',
      alignItems: 'center',
      gap: theme.spacing.xs,
      paddingHorizontal: theme.spacing.lg,
    },
    addPressed: {
      opacity: 0.85,
    },
    addText: {
      color: theme.onAccent,
      fontFamily: theme.font.bold,
      fontSize: 13.5,
      lineHeight: 23,
      textAlign: 'right',
    },
    listContentSelected: {
      paddingBottom: 96,
    },
    listWrap: {
      flex: 1,
    },
    switchMount: {
      marginHorizontal: theme.spacing.lg,
      marginTop: theme.spacing.xs,
    },
    switchSpacer: {
      height: SECTION_SWITCH_HEIGHT,
    },
    searchMount: {
      marginHorizontal: theme.spacing.lg,
      marginTop: theme.spacing.sm,
    },
    filterMount: {
      marginHorizontal: theme.spacing.lg,
      marginTop: 2,
    },
    nudgeMount: {
      marginHorizontal: theme.spacing.lg,
      marginTop: 2,
    },
    addPanel: {
      backgroundColor: theme.surface,
      borderTopColor: theme.borderSoft,
      borderTopWidth: 1,
      borderBottomColor: theme.borderSoft,
      borderBottomWidth: 1,
      paddingHorizontal: theme.spacing.lg,
      marginTop: theme.spacing.sm,
    },
    addOption: {
      flexDirection: 'row-reverse',
      alignItems: 'center',
      gap: theme.spacing.md,
      minHeight: 64,
      paddingVertical: theme.spacing.sm,
      borderBottomColor: theme.borderSoft,
      borderBottomWidth: 1,
    },
    addOptionPressed: {
      opacity: 0.6,
    },
    addOptionText: {
      flex: 1,
      minWidth: 0,
    },
    addOptionTitle: {
      color: theme.text,
      fontFamily: theme.font.semiBold,
      fontSize: 15,
      lineHeight: 25,
      textAlign: 'right',
    },
    addOptionHint: {
      color: theme.muted,
      fontFamily: theme.font.regular,
      fontSize: 12,
      lineHeight: 20,
      textAlign: 'right',
    },
    busyRow: {
      flexDirection: 'row-reverse',
      alignItems: 'center',
      gap: theme.spacing.sm,
      paddingHorizontal: theme.spacing.lg,
      paddingTop: theme.spacing.md,
    },
    busyText: {
      flex: 1,
      color: theme.muted,
      fontFamily: theme.font.regular,
      fontSize: 13,
      lineHeight: 22,
      textAlign: 'right',
    },
    busyCancel: {
      flexDirection: 'row-reverse',
      alignItems: 'center',
      gap: theme.spacing.xs,
      minHeight: 40,
      justifyContent: 'center',
      paddingHorizontal: theme.spacing.md,
      borderRadius: theme.radius.pill,
      backgroundColor: theme.dangerBg,
    },
    busyCancelPressed: {
      opacity: 0.75,
    },
    busyCancelDisabled: {
      opacity: 0.55,
    },
    busyCancelText: {
      color: theme.danger,
      fontFamily: theme.font.semiBold,
      fontSize: 13,
      lineHeight: 22,
    },
    searchWrap: {
      flexDirection: 'row-reverse',
      alignItems: 'center',
      gap: theme.spacing.sm,
      backgroundColor: theme.surface2,
      borderRadius: theme.radius.md,
      minHeight: 48,
      paddingHorizontal: theme.spacing.md,
    },
    searchInput: {
      flex: 1,
      color: theme.text,
      fontFamily: theme.font.regular,
      fontSize: 15.5,
      lineHeight: 26,
      minHeight: 48,
      textAlign: 'right',
      paddingVertical: theme.spacing.sm,
    },
    clearButton: {
      width: 36,
      height: 36,
      alignItems: 'center',
      justifyContent: 'center',
    },
    filterBar: {
      flexDirection: 'row-reverse',
      alignItems: 'center',
      gap: theme.spacing.sm,
      minHeight: 44,
      paddingHorizontal: theme.spacing.xs,
    },
    filterBarPressed: {
      opacity: 0.6,
    },
    filterSummary: {
      flex: 1,
      color: theme.text,
      fontFamily: theme.font.medium,
      fontSize: 13.5,
      lineHeight: 23,
      textAlign: 'right',
    },
    filterAction: {
      color: theme.accent,
      fontFamily: theme.font.semiBold,
      fontSize: 13.5,
      lineHeight: 23,
    },
    nudgeRow: {
      backgroundColor: theme.warningBg,
      borderRadius: theme.radius.sm,
      minHeight: 44,
      justifyContent: 'center',
      paddingHorizontal: theme.spacing.md,
    },
    nudgeText: {
      color: theme.warning,
      fontFamily: theme.font.medium,
      fontSize: 13,
      lineHeight: 22,
      textAlign: 'right',
    },
    listContent: {
      paddingTop: theme.spacing.xs,
      paddingBottom: theme.spacing.xl,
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
      lineHeight: 24,
      textAlign: 'center',
    },
    emptyButtons: {
      flexDirection: 'row-reverse',
      alignItems: 'center',
      gap: theme.spacing.md,
      marginTop: theme.spacing.sm,
    },
    emptyPrimary: {
      backgroundColor: theme.accent,
      borderRadius: theme.radius.pill,
      minHeight: 50,
    },
    emptyPrimaryInner: {
      paddingHorizontal: theme.spacing.xl,
    },
    primaryPressed: {
      opacity: 0.85,
    },
    emptyPrimaryText: {
      color: theme.onAccent,
      fontFamily: theme.font.bold,
      fontSize: 14.5,
      lineHeight: 25,
    },
    emptySecondary: {
      borderRadius: theme.radius.pill,
      minHeight: 50,
    },
    emptySecondaryInner: {
      paddingHorizontal: theme.spacing.md,
    },
    emptySecondaryText: {
      color: theme.accent,
      fontFamily: theme.font.semiBold,
      fontSize: 14.5,
      lineHeight: 25,
    },
    emptyHint: {
      color: theme.faint,
      fontFamily: theme.font.regular,
      fontSize: 12,
      lineHeight: 20,
      textAlign: 'center',
    },
    clearFiltersButton: {
      minHeight: 44,
    },
    clearFiltersButtonInner: {
      paddingHorizontal: theme.spacing.md,
    },
    clearFiltersText: {
      color: theme.accent,
      fontFamily: theme.font.semiBold,
      fontSize: 13.5,
      lineHeight: 23,
      textAlign: 'right',
    },
    footer: {
      color: theme.muted,
      fontFamily: theme.font.regular,
      fontSize: 12.5,
      lineHeight: 21,
      textAlign: 'center',
      paddingVertical: theme.spacing.lg,
    },
  });
}
