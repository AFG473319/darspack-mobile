/**
 * Main library screen.
 *
 * Two data sources, chosen by whether a LAN config is saved:
 * - Remote (config present): createLanClient search + subjects, refetched
 *   on filter/config changes; the search input is debounced (~300ms).
 * - Sample (no config): in-memory search over SAMPLE_FILES.
 *
 * Subject/kind filters, the header status line, the error banner and the
 * empty/loading states all live here; App owns only screen navigation.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { JSX } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { ALLOWED_KINDS } from '../core/types';
import type { FileKind, LibraryFile, SubjectSummary } from '../core/types';
import {
  countBySubject,
  searchFiles,
  unclassifiedCount,
} from '../core/search';
import { persianDigits } from '../core/normalize';
import { SAMPLE_FILES } from '../data/sample';
import { createLanClient, LanError } from '../api/client';
import type { LanConfig } from './ConnectScreen';
import { FileRow } from './FileRow';
import { theme } from './theme';

export interface LibraryScreenProps {
  /** Saved LAN config, or null in sample mode. */
  lanConfig: LanConfig | null;
  /** Bumped by App on every save/disconnect so fetching always reruns. */
  refreshKey: number;
  onOpenConnect: () => void;
  onSelectFile: (file: LibraryFile, fileUrl: string | null) => void;
}

type SubjectSelection =
  | { mode: 'all' }
  | { mode: 'unclassified' }
  | { mode: 'subject'; subjectId: number | null; subjectName: string };

interface ErrorInfo {
  message: string;
  code: string | null;
}

interface NormalizedSubject {
  id: number | null;
  name: string;
  count: number;
}

function fa(n: number): string {
  return persianDigits(String(n));
}

function toErrorInfo(e: unknown): ErrorInfo {
  if (e instanceof LanError) {
    return { message: e.message, code: e.code };
  }
  if (typeof e === 'object' && e !== null) {
    const record = e as Record<string, unknown>;
    if (typeof record['message'] === 'string') {
      return {
        message: record['message'],
        code: typeof record['code'] === 'string' ? record['code'] : null,
      };
    }
  }
  return {
    message: 'دریافت فایل‌ها با خطا روبه‌رو شد؛ اتصال وای‌فای را بررسی کنید.',
    code: null,
  };
}

export function LibraryScreen({
  lanConfig,
  refreshKey,
  onOpenConnect,
  onSelectFile,
}: LibraryScreenProps): JSX.Element {
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [kindFilter, setKindFilter] = useState<FileKind | null>(null);
  const [subjectSelection, setSubjectSelection] = useState<SubjectSelection>({
    mode: 'all',
  });

  const isRemote = Boolean(lanConfig?.baseUrl && lanConfig?.pin);
  const baseUrl = lanConfig?.baseUrl ?? '';
  const pin = lanConfig?.pin ?? '';

  // Reset the subject filter whenever the connection source changes.
  useEffect(() => {
    setSubjectSelection({ mode: 'all' });
  }, [isRemote, refreshKey]);

  // Debounce the search input (~300ms, like the phone-web client).
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQuery(query), 300);
    return () => clearTimeout(timer);
  }, [query]);

  // ----- remote state -----
  const [remoteFiles, setRemoteFiles] = useState<LibraryFile[]>([]);
  const [remoteTotal, setRemoteTotal] = useState<number | null>(null);
  const [remoteTruncated, setRemoteTruncated] = useState(false);
  const [remoteSubjects, setRemoteSubjects] = useState<SubjectSummary[]>([]);
  const [remoteUnclassified, setRemoteUnclassified] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<ErrorInfo | null>(null);
  const [manualRefreshTick, setManualRefreshTick] = useState(0);
  const searchSeqRef = useRef(0);

  // Subjects for the chips (remote refreshes with the config; sample is static).
  useEffect(() => {
    if (!isRemote) {
      setRemoteSubjects([]);
      setRemoteUnclassified(0);
      return;
    }
    let cancelled = false;
    const client = createLanClient({ baseUrl, pin });
    client
      .subjects()
      .then((data) => {
        if (cancelled) return;
        setRemoteSubjects(data.subjects);
        setRemoteUnclassified(data.unclassified);
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        setError(toErrorInfo(e));
      });
    return () => {
      cancelled = true;
    };
  }, [isRemote, baseUrl, pin, refreshKey]);

  // Remote search on filter/config change. A sequence number keeps a slow
  // earlier reply from overwriting a newer one (desktop M29 lesson).
  useEffect(() => {
    if (!isRemote) return;
    const mySeq = ++searchSeqRef.current;
    setLoading(true);

    const params: {
      query?: string;
      subjectId?: number;
      kind?: FileKind;
      unclassified?: boolean;
    } = {};
    const trimmedQuery = debouncedQuery.trim();
    if (trimmedQuery) params.query = trimmedQuery;
    if (kindFilter) params.kind = kindFilter;
    if (subjectSelection.mode === 'unclassified') {
      params.unclassified = true;
    } else if (
      subjectSelection.mode === 'subject' &&
      subjectSelection.subjectId != null
    ) {
      params.subjectId = subjectSelection.subjectId;
    }

    const client = createLanClient({ baseUrl, pin });
    client
      .search(params)
      .then((data) => {
        if (mySeq !== searchSeqRef.current) return;
        setRemoteFiles(data.files);
        setRemoteTotal(data.total);
        setRemoteTruncated(data.truncated);
        setError(null);
      })
      .catch((e: unknown) => {
        if (mySeq !== searchSeqRef.current) return;
        setError(toErrorInfo(e));
      })
      .finally(() => {
        if (mySeq === searchSeqRef.current) setLoading(false);
      });
  }, [
    isRemote,
    baseUrl,
    pin,
    refreshKey,
    manualRefreshTick,
    debouncedQuery,
    kindFilter,
    subjectSelection,
  ]);

  // ----- sample (local) data -----
  const sampleFiles = useMemo<LibraryFile[]>(() => {
    const filters: {
      subjectName?: string;
      kind?: FileKind;
      unclassifiedOnly?: boolean;
    } = {};
    if (kindFilter) filters.kind = kindFilter;
    if (subjectSelection.mode === 'unclassified') {
      filters.unclassifiedOnly = true;
    } else if (subjectSelection.mode === 'subject') {
      filters.subjectName = subjectSelection.subjectName;
    }
    return searchFiles(SAMPLE_FILES, debouncedQuery, filters);
  }, [debouncedQuery, kindFilter, subjectSelection]);

  const sampleSubjects = useMemo<NormalizedSubject[]>(
    () =>
      countBySubject(SAMPLE_FILES).map((s) => ({
        id: null,
        name: s.name,
        count: s.count,
      })),
    [],
  );
  const sampleUnclassified = useMemo(
    () => unclassifiedCount(SAMPLE_FILES),
    [],
  );

  const files = isRemote ? remoteFiles : sampleFiles;
  const subjects: NormalizedSubject[] = isRemote
    ? remoteSubjects.map((s) => ({ id: s.id, name: s.name, count: s.count }))
    : sampleSubjects;
  const unclassified = isRemote ? remoteUnclassified : sampleUnclassified;

  const knownTotal = subjects.reduce((sum, s) => sum + s.count, 0) + unclassified;
  const hasActiveFilter = Boolean(
    query.trim() || kindFilter || subjectSelection.mode !== 'all',
  );

  const statusText = !isRemote
    ? 'داده نمونه'
    : error
      ? 'آفلاین'
      : 'متصل به کامپیوتر';
  const statusColor = !isRemote
    ? theme.muted
    : error
      ? theme.danger
      : theme.accent;

  const footerText = isRemote
    ? remoteTruncated && remoteTotal != null
      ? `نمایش ${fa(files.length)} از ${fa(remoteTotal)} فایل`
      : `${fa(remoteTotal ?? files.length)} فایل`
    : hasActiveFilter
      ? `نمایش ${fa(files.length)} از ${fa(SAMPLE_FILES.length)} فایل`
      : `${fa(files.length)} فایل`;

  const isPinError = error != null && (error.code === 'pin' || error.code === 'lockout');

  const clearFilters = (): void => {
    setQuery('');
    setDebouncedQuery('');
    setKindFilter(null);
    setSubjectSelection({ mode: 'all' });
  };

  const handleSelectFile = (file: LibraryFile): void => {
    const fileUrl = isRemote
      ? createLanClient({ baseUrl, pin }).fileUrl(file.id)
      : null;
    onSelectFile(file, fileUrl);
  };

  const isSubjectActive = (selection: SubjectSelection): boolean => {
    if (selection.mode !== subjectSelection.mode) return false;
    if (selection.mode === 'subject' && subjectSelection.mode === 'subject') {
      return selection.subjectName === subjectSelection.subjectName;
    }
    return true;
  };

  const renderChip = (
    key: string,
    label: string,
    count: number | null,
    active: boolean,
    onPress: () => void,
  ): JSX.Element => (
    <Pressable
      key={key}
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      onPress={onPress}
      style={[styles.chip, active ? styles.chipActive : null]}
    >
      <Text style={[styles.chipText, active ? styles.chipTextActive : null]}>
        {label}
        {count != null ? <Text style={styles.chipCount}> {fa(count)}</Text> : null}
      </Text>
    </Pressable>
  );

  return (
    <View style={styles.root}>
      {/* Header */}
      <View style={styles.header}>
        <View style={styles.headerText}>
          <Text style={styles.title}>درسپک</Text>
          <View style={styles.statusRow}>
            <View style={[styles.statusDot, { backgroundColor: statusColor }]} />
            <Text style={styles.statusText}>{statusText}</Text>
          </View>
        </View>
        <Pressable
          accessibilityRole="button"
          onPress={onOpenConnect}
          style={({ pressed }) => [
            styles.connectButton,
            pressed ? styles.connectButtonPressed : null,
          ]}
        >
          <Text style={styles.connectText}>اتصال</Text>
        </Pressable>
      </View>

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
            <Text style={styles.clearText}>×</Text>
          </Pressable>
        ) : null}
      </View>

      {/* Kind chips */}
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.chipRow}
      >
        {renderChip('kind-all', 'همه', null, kindFilter == null, () =>
          setKindFilter(null),
        )}
        {ALLOWED_KINDS.map((kind) =>
          renderChip(
            `kind-${kind}`,
            kind,
            null,
            kindFilter === kind,
            () => setKindFilter(kind),
          ),
        )}
      </ScrollView>

      {/* Subject chips */}
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.chipRow}
      >
        {renderChip('subject-all', 'همه', knownTotal, isSubjectActive({ mode: 'all' }), () =>
          setSubjectSelection({ mode: 'all' }),
        )}
        {renderChip(
          'subject-unclassified',
          'بدون درس',
          unclassified,
          isSubjectActive({ mode: 'unclassified' }),
          () => setSubjectSelection({ mode: 'unclassified' }),
        )}
        {subjects.map((subject) =>
          renderChip(
            `subject-${subject.id ?? subject.name}`,
            subject.name,
            subject.count,
            isSubjectActive({
              mode: 'subject',
              subjectId: subject.id,
              subjectName: subject.name,
            }),
            () =>
              setSubjectSelection({
                mode: 'subject',
                subjectId: subject.id,
                subjectName: subject.name,
              }),
          ),
        )}
      </ScrollView>

      {/* Error banner */}
      {error ? (
        <View style={styles.errorBanner}>
          <Text style={styles.errorText}>{error.message}</Text>
          {isPinError ? (
            <Pressable
              accessibilityRole="button"
              onPress={onOpenConnect}
              style={styles.pinButton}
            >
              <Text style={styles.pinButtonText}>وارد کردن پین</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}

      {/* File list */}
      <FlatList<LibraryFile>
        data={files}
        keyExtractor={(item) => String(item.id)}
        renderItem={({ item }) => (
          <FileRow file={item} onPress={handleSelectFile} />
        )}
        contentContainerStyle={styles.listContent}
        refreshControl={
          isRemote ? (
            <RefreshControl
              refreshing={loading}
              onRefresh={() => setManualRefreshTick((t) => t + 1)}
              tintColor={theme.accent}
              colors={[theme.accent]}
            />
          ) : undefined
        }
        ListEmptyComponent={
          loading && isRemote ? (
            <View style={styles.emptyBox}>
              <ActivityIndicator color={theme.accent} />
              <Text style={styles.emptyText}>در حال دریافت فایل‌ها…</Text>
            </View>
          ) : error ? undefined : (
            <View style={styles.emptyBox}>
              <Text style={styles.emptyText}>فایلی پیدا نشد</Text>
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
          files.length > 0 ? (
            <Text style={styles.footer}>{footerText}</Text>
          ) : undefined
        }
      />
    </View>
  );
}

const styles = StyleSheet.create({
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
  },
  headerText: {
    flex: 1,
    minWidth: 0,
  },
  title: {
    color: theme.text,
    fontFamily: theme.font.bold,
    fontSize: 18,
    lineHeight: 27,
    textAlign: 'right',
  },
  statusRow: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    marginTop: 2,
  },
  statusDot: {
    width: 8,
    height: 8,
    borderRadius: theme.radius.pill,
    marginStart: theme.spacing.sm,
  },
  statusText: {
    color: theme.muted,
    fontFamily: theme.font.regular,
    fontSize: 12,
    lineHeight: 18,
    textAlign: 'right',
  },
  connectButton: {
    borderColor: theme.border,
    borderWidth: 1,
    borderRadius: theme.radius.sm,
    paddingHorizontal: theme.spacing.md,
    paddingVertical: theme.spacing.sm,
    marginStart: theme.spacing.md,
  },
  connectButtonPressed: {
    backgroundColor: theme.surface2,
  },
  connectText: {
    color: theme.text,
    fontFamily: theme.font.medium,
    fontSize: 13,
    lineHeight: 19,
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
    lineHeight: 24,
    textAlign: 'right',
    paddingHorizontal: theme.spacing.md,
    paddingVertical: theme.spacing.md + 1,
  },
  clearButton: {
    position: 'absolute',
    left: theme.spacing.lg + theme.spacing.xs,
    top: theme.spacing.md + 6,
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },
  clearText: {
    color: theme.muted,
    fontFamily: theme.font.regular,
    fontSize: 22,
    lineHeight: 26,
  },
  chipRow: {
    paddingHorizontal: theme.spacing.lg,
    paddingTop: theme.spacing.sm,
    gap: theme.spacing.sm,
  },
  chip: {
    backgroundColor: theme.chip,
    borderColor: theme.chipBorder,
    borderWidth: 1,
    borderRadius: theme.radius.pill,
    paddingHorizontal: theme.spacing.md,
    paddingVertical: theme.spacing.sm,
  },
  chipActive: {
    backgroundColor: theme.chipActive,
    borderColor: theme.chipActiveBorder,
  },
  chipText: {
    color: theme.text,
    fontFamily: theme.font.medium,
    fontSize: 13,
    lineHeight: 19,
    textAlign: 'right',
  },
  chipTextActive: {
    color: theme.text,
  },
  chipCount: {
    color: theme.muted,
    fontFamily: theme.font.medium,
    fontSize: 12.5,
  },
  errorBanner: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    backgroundColor: theme.dangerBg,
    borderColor: theme.danger,
    borderWidth: 1,
    borderRadius: theme.radius.md,
    marginHorizontal: theme.spacing.lg,
    marginTop: theme.spacing.md,
    paddingHorizontal: theme.spacing.md,
    paddingVertical: theme.spacing.sm,
  },
  errorText: {
    flex: 1,
    color: theme.danger,
    fontFamily: theme.font.regular,
    fontSize: 13,
    lineHeight: 20,
    textAlign: 'right',
  },
  pinButton: {
    borderColor: theme.danger,
    borderWidth: 1,
    borderRadius: theme.radius.sm,
    paddingHorizontal: theme.spacing.md,
    paddingVertical: theme.spacing.sm,
    marginStart: theme.spacing.sm,
  },
  pinButtonText: {
    color: theme.danger,
    fontFamily: theme.font.medium,
    fontSize: 13,
    lineHeight: 19,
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
    gap: theme.spacing.md,
  },
  emptyText: {
    color: theme.muted,
    fontFamily: theme.font.regular,
    fontSize: 14.5,
    lineHeight: 22,
    textAlign: 'center',
  },
  clearFiltersButton: {
    borderColor: theme.border,
    borderWidth: 1,
    borderRadius: theme.radius.sm,
    paddingHorizontal: theme.spacing.lg,
    paddingVertical: theme.spacing.sm,
  },
  clearFiltersText: {
    color: theme.text,
    fontFamily: theme.font.medium,
    fontSize: 13.5,
    lineHeight: 20,
    textAlign: 'right',
  },
  footer: {
    color: theme.muted,
    fontFamily: theme.font.regular,
    fontSize: 12.5,
    lineHeight: 19,
    textAlign: 'right',
    marginTop: theme.spacing.sm,
  },
});
