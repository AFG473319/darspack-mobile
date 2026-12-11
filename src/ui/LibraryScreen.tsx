/**
 * Main library screen (standalone, on-device files only).
 *
 * One compact header, one search field, and one filter bar that opens
 * the filter sheet — no permanent chip rows. The add-file panel offers
 * the file picker and the folder picker; shared files arrive on their
 * own and land in the import review.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { JSX } from 'react';
import {
  ActivityIndicator,
  Animated,
  BackHandler,
  FlatList,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { countBySubject, searchFiles, unclassifiedCount } from '../core/search';
import { persianDigits } from '../core/normalize';
import type { FileKind, LibraryFile } from '../core/types';
import type { FileIssue } from '../core/dedupe';
import { ChevronLeft, FileUp, FolderOpen, Pencil, Plus, Settings as SettingsIcon, SlidersHorizontal, Trash2, X } from 'lucide-react-native';
import { FileRow } from './FileRow';
import { FilterSheet } from './FilterSheet';
import type { SubjectFilter } from './FilterSheet';
import { useTheme } from './ThemeContext';
import type { ThemeTokens } from './theme';

export interface LibraryScreenProps {
  files: LibraryFile[];
  issues: Map<number, FileIssue>;
  trashCount: number;
  busy: string | null;
  onAddFiles: () => void;
  onAddFolder: () => void;
  onOpenTrash: () => void;
  onOpenSettings: () => void;
  onSelectFile: (file: LibraryFile) => void;
  onRevalidate: () => void;
  onBulkEdit: (ids: number[]) => void;
  onBulkTrash: (ids: number[]) => void;
  onCancelImport?: () => void;
  /** Optional starting UI state for preview harnesses; omitted in the app. */
  initialQuery?: string;
  initialKindFilter?: FileKind | null;
  initialSubjectFilter?: SubjectFilter;
  initialFilterOpen?: boolean;
  initialAddPanelOpen?: boolean;
  initialSelectedIds?: readonly number[];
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

/** Mount-entrance wrapper (fade/rise) for bars and panels. */
function AnimatedMount({ children, style }: { children: React.ReactNode; style?: object }): JSX.Element {
  const anim = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    anim.setValue(0);
    Animated.timing(anim, { toValue: 1, duration: 200, useNativeDriver: true }).start();
  }, [anim]);
  return (
    <Animated.View
      style={[
        style,
        {
          opacity: anim,
          transform: [
            {
              translateY: anim.interpolate({
                inputRange: [0, 1],
                outputRange: [8, 0],
              }),
            },
          ],
        },
      ]}
    >
      {children}
    </Animated.View>
  );
}

/** Add-method card with a staggered entrance animation when the panel opens. */
function AddOptionCard({
  delay,
  title,
  hint,
  onPress,
  styles,
  Icon,
  iconColor,
}: {
  delay: number;
  title: string;
  hint: string;
  onPress: () => void;
  styles: ReturnType<typeof createStyles>;
  Icon: typeof FileUp;
  iconColor: string;
}): JSX.Element {
  const anim = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    anim.setValue(0);
    Animated.timing(anim, {
      toValue: 1,
      duration: 240,
      delay,
      useNativeDriver: true,
    }).start();
  }, [anim, delay]);

  const translateY = useMemo(
    () => anim.interpolate({ inputRange: [0, 1], outputRange: [14, 0] }),
    [anim],
  );
  const scale = useMemo(
    () => anim.interpolate({ inputRange: [0, 1], outputRange: [0.96, 1] }),
    [anim],
  );
  return (
    <Animated.View
      style={{
        opacity: anim,
        transform: [{ translateY }, { scale }],
      }}
    >
      <Pressable
        accessibilityRole="button"
        onPress={onPress}
        style={({ pressed }) => [styles.addOption, pressed ? styles.addOptionPressed : null]}
      >
        <View style={styles.addOptionIconTile}>
          <Icon size={24} color={iconColor} strokeWidth={2} />
        </View>
        <View style={styles.addOptionText}>
          <Text style={styles.addOptionTitle}>{title}</Text>
          <Text style={styles.addOptionHint}>{hint}</Text>
        </View>
        <ChevronLeft size={20} color={iconColor} strokeWidth={2.2} />
      </Pressable>
    </Animated.View>
  );
}

export function LibraryScreen({
  files,
  issues,
  trashCount,
  busy,
  onAddFiles,
  onAddFolder,
  onOpenTrash,
  onOpenSettings,
  onSelectFile,
  onRevalidate,
  onBulkEdit,
  onBulkTrash,
  onCancelImport,
  initialQuery,
  initialKindFilter,
  initialSubjectFilter,
  initialFilterOpen,
  initialAddPanelOpen,
  initialSelectedIds,
}: LibraryScreenProps): JSX.Element {
  const { theme } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const [query, setQuery] = useState(initialQuery ?? '');
  const [kindFilter, setKindFilter] = useState<FileKind | null>(initialKindFilter ?? null);
  const [subjectFilter, setSubjectFilter] = useState<SubjectFilter>(initialSubjectFilter ?? null);
  const [filterOpen, setFilterOpen] = useState(initialFilterOpen ?? false);
  const [addPanelOpen, setAddPanelOpen] = useState(initialAddPanelOpen ?? false);
  const [selectionMode, setSelectionMode] = useState((initialSelectedIds?.length ?? 0) > 0);
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<number>>(() => new Set(initialSelectedIds ?? []));

  // Back with the filter sheet open only closes the sheet — it must
  // never fall through to the app-level handler and exit the app.
  useEffect(() => {
    if (!filterOpen) return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      setFilterOpen(false);
      return true;
    });
    return () => subscription.remove();
  }, [filterOpen]);

  // Multi-selection: long-press a row to enter, taps toggle. Hardware
  // back exits selection mode (never the app from here).
  useEffect(() => {
    if (!selectionMode) return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      setSelectionMode(false);
      setSelectedIds(new Set());
      return true;
    });
    return () => subscription.remove();
  }, [selectionMode]);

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

  const enterSelection = (file: LibraryFile): void => {
    setSelectionMode(true);
    setSelectedIds(new Set([file.id]));
  };

  const toggleSelection = (file: LibraryFile): void => {
    const next = new Set(selectedIds);
    if (next.has(file.id)) next.delete(file.id);
    else next.add(file.id);
    setSelectedIds(next);
    if (next.size === 0) setSelectionMode(false);
  };

  const exitSelection = (): void => {
    setSelectionMode(false);
    setSelectedIds(new Set());
  };

  const handleRowPress = (file: LibraryFile): void => {
    if (selectionMode) toggleSelection(file);
    else onSelectFile(file);
  };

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

  const hasActiveFilter = Boolean(query.trim() || kindFilter || subjectFilter !== null);
  const summary = filterSummary(kindFilter, subjectFilter);

  const clearFilters = (): void => {
    setQuery('');
    setKindFilter(null);
    setSubjectFilter(null);
  };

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
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="سطل زباله"
          onPress={onOpenTrash}
          style={({ pressed }) => [styles.iconButton, pressed ? styles.ghostPressed : null]}
        >
          <Trash2 size={19} color={theme.text} strokeWidth={2} />
          {trashCount > 0 ? (
            <View style={styles.trashBadge}>
              <Text style={styles.trashBadgeText}>{fa(trashCount)}</Text>
            </View>
          ) : null}
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="تنظیمات"
          onPress={onOpenSettings}
          style={({ pressed }) => [styles.iconButton, pressed ? styles.ghostPressed : null]}
        >
          <SettingsIcon size={19} color={theme.text} strokeWidth={2} />
        </Pressable>
        <Pressable
          accessibilityRole="button"
          onPress={() => setAddPanelOpen((open) => !open)}
          style={({ pressed }) => [styles.addButton, pressed ? styles.addPressed : null]}
        >
          <Plus size={17} color={theme.onAccent} strokeWidth={2.6} />
          <Text style={styles.addText}>فایل</Text>
        </Pressable>
      </View>

      {selectionMode ? (
        <AnimatedMount style={styles.selectionBarWrap}>
        <View style={styles.selectionBar}>
          <Text style={styles.selectionCount}>
            {fa(selectedIds.size)} انتخاب شده
          </Text>
          <Pressable
            accessibilityRole="button"
            disabled={selectedIds.size === 0}
            onPress={() => onBulkEdit([...selectedIds])}
            style={({ pressed }) => [
              styles.selectionAction,
              selectedIds.size === 0 ? styles.selectionActionDisabled : null,
              pressed ? styles.ghostPressed : null,
            ]}
          >
            <Pencil size={16} color={theme.text} strokeWidth={2} />
            <Text style={styles.selectionActionText}>ویرایش گروهی</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            disabled={selectedIds.size === 0}
            onPress={() => {
              onBulkTrash([...selectedIds]);
              exitSelection();
            }}
            style={({ pressed }) => [
              styles.selectionActionDanger,
              selectedIds.size === 0 ? styles.selectionActionDisabled : null,
              pressed ? styles.dangerPressedSoft : null,
            ]}
          >
            <Trash2 size={16} color={theme.danger} strokeWidth={2} />
            <Text style={styles.selectionActionDangerText}>سطل زباله</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            onPress={exitSelection}
            style={({ pressed }) => [styles.selectionAction, pressed ? styles.ghostPressed : null]}
          >
            <Text style={styles.selectionActionText}>لغو انتخاب</Text>
          </Pressable>
        </View>
        </AnimatedMount>
      ) : null}

      {addPanelOpen ? (
        <View style={styles.addPanel}>
          <AddOptionCard
            delay={0}
            styles={styles}
            Icon={FileUp}
            iconColor={theme.accent}
            title="انتخاب فایل‌ها"
            hint="یک یا چند فایل از گوشی انتخاب کنید"
            onPress={() => {
              setAddPanelOpen(false);
              onAddFiles();
            }}
          />
          <AddOptionCard
            delay={70}
            styles={styles}
            Icon={FolderOpen}
            iconColor={theme.accent}
            title="انتخاب پوشه"
            hint="همهٔ فایل‌های داخل یک پوشه افزوده می‌شوند"
            onPress={() => {
              setAddPanelOpen(false);
              onAddFolder();
            }}
          />
        </View>
      ) : null}

      {busy ? (
        <View style={styles.busyRow}>
          <ActivityIndicator color={theme.accent} />
          <Text style={styles.busyText}>{busy}</Text>
          {onCancelImport ? (
            <Pressable
              accessibilityRole="button"
              onPress={onCancelImport}
              style={({ pressed }) => [styles.busyCancel, pressed ? styles.dangerPressedSoft : null]}
            >
              <Text style={styles.busyCancelText}>لغو افزودن</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}

      {/* Search */}
      <View style={styles.searchWrap}>
        <TextInput
          value={query}
          onChangeText={setQuery}
          placeholder="جست‌وجو در فایل‌ها…"
          placeholderTextColor={theme.faint}
          returnKeyType="search"
          style={styles.searchInput}
        />
        {query ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="پاک کردن جست‌وجو"
            onPress={() => setQuery('')}
            style={styles.clearButton}
          >
            <X size={20} color={theme.faint} strokeWidth={2.2} />
          </Pressable>
        ) : null}
      </View>

      {/* Filter bar (single bar; opens the sheet) */}
      <Pressable
        accessibilityRole="button"
        onPress={() => setFilterOpen(true)}
        style={({ pressed }) => [styles.filterBar, pressed ? styles.filterBarPressed : null]}
      >
        <SlidersHorizontal size={18} color={theme.accent} strokeWidth={2} />
        <Text style={styles.filterSummary} numberOfLines={1}>
          {summary}
          {hasActiveFilter ? ` · ${fa(visibleFiles.length)} نتیجه` : ''}
        </Text>
        <Text style={styles.filterAction}>فیلتر</Text>
      </Pressable>

      {unclassified > 0 && subjectFilter !== 'unclassified' ? (
        <Pressable
          accessibilityRole="button"
          onPress={() => setSubjectFilter('unclassified')}
          style={styles.nudgeRow}
        >
          <Text style={styles.nudgeText}>
            {fa(unclassified)} فایل هنوز درس ندارد — نمایش آن‌ها
          </Text>
        </Pressable>
      ) : null}

      {/* File list */}
      <FlatList<LibraryFile>
        data={visibleFiles}
        keyExtractor={(item) => String(item.id)}
        renderItem={({ item, index }) => (
          <FileRow
            file={item}
            issueKind={issues.get(item.id)?.kind ?? null}
            index={index}
            selected={selectionMode && selectedIds.has(item.id)}
            onPress={handleRowPress}
            onLongPress={enterSelection}
          />
        )}
        contentContainerStyle={styles.listContent}
        refreshControl={
          <RefreshControl
            refreshing={false}
            onRefresh={onRevalidate}
            tintColor={theme.accent}
            colors={[theme.accent]}
          />
        }
        ListEmptyComponent={
          files.length === 0 ? (
            <View style={styles.emptyBox}>
              <Text style={styles.emptyTitle}>هنوز فایلی در کتابخانه نیست</Text>
              <Text style={styles.emptyText}>
                فایل‌های درسی‌ات را اضافه کن تا همیشه پیداشان کنی؛ مثلاً جزوه‌ها و نمونه‌سوال‌ها.
              </Text>
              <View style={styles.emptyButtons}>
                <Pressable
                  accessibilityRole="button"
                  onPress={onAddFiles}
                  style={({ pressed }) => [styles.emptyPrimary, pressed ? styles.primaryPressed : null]}
                >
                  <Text style={styles.emptyPrimaryText}>انتخاب فایل‌ها</Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  onPress={onAddFolder}
                  style={({ pressed }) => [styles.emptySecondary, pressed ? styles.ghostPressed : null]}
                >
                  <Text style={styles.emptySecondaryText}>انتخاب پوشه</Text>
                </Pressable>
              </View>
              <Text style={styles.emptyHint}>
                از برنامه‌های دیگر هم می‌توانی با «اشتراک‌گذاری» فایل بفرستی به درس‌پک.
              </Text>
            </View>
          ) : (
            <View style={styles.emptyBox}>
              <Text style={styles.emptyTitle}>فایلی پیدا نشد</Text>
              {hasActiveFilter ? (
                <Pressable
                  accessibilityRole="button"
                  onPress={clearFilters}
                  style={styles.clearFiltersButton}
                >
                  <Text style={styles.clearFiltersText}>پاک کردن فیلترها</Text>
                </Pressable>
              ) : null}
            </View>
          )
        }
        ListFooterComponent={
          visibleFiles.length > 0 ? (
            <Text style={styles.footer}>
              {hasActiveFilter
                ? `نمایش ${fa(visibleFiles.length)} از ${fa(files.length)} فایل`
                : `${fa(visibleFiles.length)} فایل`}
            </Text>
          ) : undefined
        }
      />

      <FilterSheet
        visible={filterOpen}
        kindFilter={kindFilter}
        subjectFilter={subjectFilter}
        kindCounts={kindCounts}
        subjectCounts={subjectCounts}
        unclassifiedCount={unclassified}
        totalCount={files.length}
        onSelectKind={setKindFilter}
        onSelectSubject={setSubjectFilter}
        onClearAll={() => {
          setKindFilter(null);
          setSubjectFilter(null);
        }}
        onClose={() => setFilterOpen(false)}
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
  header: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    backgroundColor: theme.surface,
    borderBottomColor: theme.borderSoft,
    borderBottomWidth: 1,
    paddingHorizontal: theme.spacing.lg,
    paddingVertical: theme.spacing.md,
    gap: theme.spacing.sm,
  },
  headerText: {
    flex: 1,
    minWidth: 0,
  },
  title: {
    color: theme.text,
    fontFamily: theme.font.bold,
    fontSize: 18,
    lineHeight: 30,
    textAlign: 'right',
  },
  subtitle: {
    color: theme.muted,
    fontFamily: theme.font.regular,
    fontSize: 12,
    lineHeight: 20,
    textAlign: 'right',
  },
  ghostButton: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: theme.spacing.xs + 2,
    borderColor: theme.border,
    borderWidth: 1,
    borderRadius: theme.radius.sm,
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: theme.spacing.md,
  },
  iconButtonActive: {
    backgroundColor: theme.accent,
    borderColor: theme.accent,
  },
  selectionBarWrap: {
    marginHorizontal: theme.spacing.lg,
    marginTop: theme.spacing.md,
  },
  selectionBar: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: theme.spacing.sm,
    backgroundColor: theme.surface2,
    borderColor: theme.border,
    borderWidth: 1,
    borderRadius: theme.radius.md,
    paddingHorizontal: theme.spacing.md,
    paddingVertical: theme.spacing.sm,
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
    gap: theme.spacing.xs + 2,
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
    gap: theme.spacing.xs + 2,
    borderColor: theme.danger,
    borderWidth: 1,
    borderRadius: theme.radius.sm,
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: theme.spacing.md,
  },
  selectionActionDisabled: {
    opacity: 0.45,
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
  dangerPressedSoft: {
    backgroundColor: theme.dangerBg,
  },
  busyCancel: {
    borderColor: theme.danger,
    borderWidth: 1,
    borderRadius: theme.radius.sm,
    minHeight: 40,
    justifyContent: 'center',
    paddingHorizontal: theme.spacing.md,
    marginStart: theme.spacing.md,
  },
  busyCancelText: {
    color: theme.danger,
    fontFamily: theme.font.medium,
    fontSize: 13,
    lineHeight: 22,
  },
  iconButton: {
    borderColor: theme.border,
    borderWidth: 1,
    borderRadius: theme.radius.sm,
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  ghostPressed: {
    backgroundColor: theme.surface2,
  },
  ghostText: {
    color: theme.text,
    fontFamily: theme.font.medium,
    fontSize: 12.5,
    lineHeight: 21,
    textAlign: 'right',
  },
  addButton: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: theme.spacing.xs,
    backgroundColor: theme.accent,
    borderRadius: theme.radius.sm,
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: theme.spacing.md,
  },
  addPressed: {
    opacity: 0.85,
  },
  addText: {
    color: theme.onAccent,
    fontFamily: theme.font.bold,
    fontSize: 13,
    lineHeight: 22,
    textAlign: 'right',
  },
  addPanel: {
    gap: theme.spacing.sm,
    paddingHorizontal: theme.spacing.lg,
    paddingTop: theme.spacing.md,
  },
  addOption: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: theme.spacing.md,
    backgroundColor: theme.surface,
    borderColor: theme.border,
    borderWidth: 1,
    borderRadius: theme.radius.lg,
    minHeight: 78,
    paddingHorizontal: theme.spacing.md,
    paddingVertical: theme.spacing.md,
  },
  addOptionIconTile: {
    width: 48,
    height: 48,
    borderRadius: theme.radius.md,
    backgroundColor: theme.accentDim,
    alignItems: 'center',
    justifyContent: 'center',
  },
  addOptionText: {
    flex: 1,
    minWidth: 0,
  },
  trashBadge: {
    position: 'absolute',
    top: -6,
    end: -6,
    minWidth: 19,
    height: 19,
    borderRadius: 999,
    backgroundColor: theme.danger,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 4,
  },
  trashBadgeText: {
    color: '#ffffff',
    fontFamily: theme.font.bold,
    fontSize: 10,
    lineHeight: 14,
    textAlign: 'center',
  },
  addOptionPressed: {
    backgroundColor: theme.surface2,
  },
  addOptionTitle: {
    color: theme.text,
    fontFamily: theme.font.semiBold,
    fontSize: 14.5,
    lineHeight: 25,
    textAlign: 'right',
  },
  addOptionHint: {
    color: theme.muted,
    fontFamily: theme.font.regular,
    fontSize: 11.5,
    lineHeight: 19,
    textAlign: 'right',
    marginTop: 2,
  },
  busyRow: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: theme.spacing.sm,
    paddingHorizontal: theme.spacing.lg,
    paddingTop: theme.spacing.md,
  },
  busyText: {
    color: theme.muted,
    fontFamily: theme.font.regular,
    fontSize: 13,
    lineHeight: 22,
    textAlign: 'right',
  },
  searchWrap: {
    paddingHorizontal: theme.spacing.lg,
    paddingTop: theme.spacing.md,
  },
  searchInput: {
    backgroundColor: theme.surface2,
    borderColor: theme.border,
    borderWidth: 1,
    borderRadius: theme.radius.md,
    color: theme.text,
    fontFamily: theme.font.regular,
    fontSize: 15.5,
    lineHeight: 26,
    minHeight: 54,
    textAlign: 'right',
    paddingHorizontal: theme.spacing.md,
    paddingVertical: theme.spacing.md,
  },
  clearButton: {
    position: 'absolute',
    left: theme.spacing.lg + theme.spacing.xs,
    top: theme.spacing.md + 8,
    width: 40,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
  },
  clearText: {
    color: theme.muted,
    fontFamily: theme.font.regular,
    fontSize: 22,
    lineHeight: 26,
  },
  filterBar: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: theme.spacing.sm,
    backgroundColor: theme.surface,
    borderColor: theme.border,
    borderWidth: 1,
    borderRadius: theme.radius.md,
    minHeight: 48,
    marginHorizontal: theme.spacing.lg,
    marginTop: theme.spacing.md,
    paddingHorizontal: theme.spacing.md,
    paddingVertical: theme.spacing.sm,
  },
  filterBarPressed: {
    backgroundColor: theme.surface2,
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
    fontSize: 13,
    lineHeight: 22,
    textAlign: 'right',
    marginStart: theme.spacing.md,
  },
  nudgeRow: {
    marginHorizontal: theme.spacing.lg,
    marginTop: theme.spacing.sm,
    minHeight: 44,
    justifyContent: 'center',
  },
  nudgeText: {
    color: theme.warning,
    fontFamily: theme.font.medium,
    fontSize: 13,
    lineHeight: 22,
    textAlign: 'right',
  },
  listContent: {
    paddingHorizontal: theme.spacing.lg,
    paddingTop: theme.spacing.md,
    paddingBottom: theme.spacing.xl,
  },
  emptyBox: {
    alignItems: 'center',
    paddingVertical: theme.spacing.xl + theme.spacing.md,
    paddingHorizontal: theme.spacing.md,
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
  emptyButtons: {
    flexDirection: 'row-reverse',
    gap: theme.spacing.md,
    marginTop: theme.spacing.sm,
  },
  emptyPrimary: {
    backgroundColor: theme.accent,
    borderRadius: theme.radius.md,
    minHeight: 50,
    justifyContent: 'center',
    paddingHorizontal: theme.spacing.lg,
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
    borderColor: theme.border,
    borderWidth: 1,
    borderRadius: theme.radius.md,
    minHeight: 50,
    justifyContent: 'center',
    paddingHorizontal: theme.spacing.lg,
  },
  emptySecondaryText: {
    color: theme.text,
    fontFamily: theme.font.medium,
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
    borderColor: theme.border,
    borderWidth: 1,
    borderRadius: theme.radius.sm,
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: theme.spacing.lg,
  },
  clearFiltersText: {
    color: theme.text,
    fontFamily: theme.font.medium,
    fontSize: 13.5,
    lineHeight: 23,
    textAlign: 'right',
  },
  footer: {
    color: theme.muted,
    fontFamily: theme.font.regular,
    fontSize: 12.5,
    lineHeight: 21,
    textAlign: 'right',
    marginTop: theme.spacing.sm,
  },
  });
}
