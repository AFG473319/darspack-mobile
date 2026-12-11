/**
 * Root component: fonts, the on-device catalog, and the screen state
 * machine (library ⇄ detail / edit / import review / trash).
 *
 * Hardware back: sub-screens always return to their parent; only the
 * library (home) lets the system exit the app. The filter sheet closes
 * on back through its own modal handling.
 *
 * Files shared to the app from other apps are imported like picked
 * files and land in the import review.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { JSX } from 'react';
import { ActivityIndicator, Alert, BackHandler, StyleSheet, Text, View } from 'react-native';
import { useFonts } from 'expo-font';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import * as Sharing from 'expo-sharing';
import { flagFileIssues } from './core/dedupe';
import { persianDigits } from './core/normalize';
import type { LibraryFile } from './core/types';
import { loadCatalog, saveCatalog } from './library/catalogStorage';
import type { Catalog } from './library/catalog';
import { subjectChoices } from './library/classify';
import type { ClassifyValues } from './library/classify';
import { baseName, storedNameFor } from './library/filenames';
import type { PickedSource } from './library/files';
import {
  copyIntoLibrary,
  eraseRecordFile,
  hashOf,
  moveRecordFile,
  pickFiles,
  pickFolderFiles,
  recordExists,
} from './library/files';
import { EditScreen } from './ui/EditScreen';
import { FileDetail } from './ui/FileDetail';
import { ImportReviewScreen } from './ui/ImportReviewScreen';
import { LibraryScreen } from './ui/LibraryScreen';
import { TrashScreen } from './ui/TrashScreen';
import { theme } from './ui/theme';

type Screen =
  | { name: 'home' }
  | { name: 'detail'; id: number }
  | { name: 'edit'; id: number }
  | { name: 'import'; ids: number[] }
  | { name: 'trash' };

const MIME_EXTENSIONS: Record<string, string> = {
  'application/pdf': '.pdf',
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'text/plain': '.txt',
  'application/msword': '.doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
  'application/zip': '.zip',
};

interface ShareSourcePayload {
  contentUri?: unknown;
  contentType?: unknown;
  contentMimeType?: unknown;
  originalName?: unknown;
}

function payloadToSource(payload: ShareSourcePayload, index: number): PickedSource | null {
  const uri = payload.contentUri;
  if (typeof uri !== 'string' || !uri) return null;
  const contentType = payload.contentType;
  if (contentType === 'text' || contentType === 'website') return null;

  let name = typeof payload.originalName === 'string' && payload.originalName ? payload.originalName : '';
  if (!name || name === baseName(uri)) {
    const mime = typeof payload.contentMimeType === 'string' ? payload.contentMimeType : '';
    const ext = MIME_EXTENSIONS[mime] ?? '';
    name = `فایل اشتراکی ${index + 1}${ext}`;
  }
  return { uri, name };
}

export default function App(): JSX.Element {
  // Rendered regardless of font load state/error (fallback font).
  useFonts({
    Vazirmatn: require('../assets/fonts/Vazirmatn-Regular.ttf'),
    'Vazirmatn-Medium': require('../assets/fonts/Vazirmatn-Medium.ttf'),
    'Vazirmatn-SemiBold': require('../assets/fonts/Vazirmatn-SemiBold.ttf'),
    'Vazirmatn-Bold': require('../assets/fonts/Vazirmatn-Bold.ttf'),
  });

  const [loaded, setLoaded] = useState(false);
  const [catalog, setCatalog] = useState<Catalog>({ files: [], nextId: 1 });
  const catalogRef = useRef<Catalog>(catalog);
  const [screen, setScreen] = useState<Screen>({ name: 'home' });
  const [busy, setBusy] = useState<string | null>(null);
  const importingRef = useRef(false);
  const consumedSharesRef = useRef<Set<string>>(new Set());

  const persist = (next: Catalog): void => {
    catalogRef.current = next;
    setCatalog(next);
    saveCatalog(next);
  };

  // ----- load -----
  useEffect(() => {
    let cancelled = false;
    loadCatalog()
      .then((saved) => {
        if (cancelled) return;
        const files = saved.files.map((file) => ({
          ...file,
          available: recordExists(file),
        }));
        const next: Catalog = { files, nextId: saved.nextId };
        catalogRef.current = next;
        setCatalog(next);
      })
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) setLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // ----- derived collections -----
  const activeFiles = useMemo(
    () => catalog.files.filter((file) => !file.deletedAt),
    [catalog.files],
  );
  const trashedFiles = useMemo(
    () => catalog.files.filter((file) => Boolean(file.deletedAt)),
    [catalog.files],
  );
  const issues = useMemo(() => flagFileIssues(activeFiles), [activeFiles]);
  const subjects = useMemo(() => subjectChoices(catalog.files), [catalog.files]);

  const findFile = (id: number): LibraryFile | undefined =>
    catalog.files.find((file) => file.id === id);

  // ----- import -----
  const addSources = async (sources: PickedSource[]): Promise<void> => {
    if (sources.length === 0 || importingRef.current) return;
    importingRef.current = true;
    setBusy('در حال افزودن فایل‌ها…');
    const added: LibraryFile[] = [];
    let failed = 0;
    let firstError: string | null = null;
    let nextId = catalogRef.current.nextId;
    try {
      for (const source of sources) {
        const id = nextId;
        nextId += 1;
        const storedName = storedNameFor(id, source.name);
        try {
          const dest = await copyIntoLibrary(source.uri, storedName);
          const hash = await hashOf(dest);
          added.push({
            id,
            name: baseName(source.name) || source.name,
            storedName,
            subject: null,
            chapter: null,
            lesson: null,
            kind: null,
            size: dest.size,
            hash,
            available: true,
            importedAt: new Date().toISOString(),
          });
        } catch (e) {
          failed += 1;
          if (!firstError) {
            firstError = e instanceof Error ? e.message : String(e);
          }
        }
      }
    } finally {
      importingRef.current = false;
      setBusy(null);
    }

    if (added.length > 0) {
      persist({
        files: [...catalogRef.current.files, ...added],
        nextId,
      });
      setScreen({ name: 'import', ids: added.map((file) => file.id) });
    }
    if (failed > 0) {
      const summary =
        failed === 1
          ? 'یک فایل خوانده نشد و افزوده نشد.'
          : `${persianDigits(String(failed))} فایل خوانده نشد و افزوده نشد.`;
      Alert.alert(
        'افزودن فایل',
        firstError ? `${summary}\n\n${firstError.slice(0, 200)}` : summary,
      );
    }
  };

  const handleAddFiles = (): void => {
    pickFiles()
      .then((sources) => {
        if (sources) return addSources(sources);
        return undefined;
      })
      .catch(() => {
        Alert.alert('افزودن فایل', 'انتخاب فایل ناموفق بود؛ دوباره تلاش کنید.');
      });
  };

  const handleAddFolder = (): void => {
    pickFolderFiles()
      .then((sources) => {
        if (sources === null) return undefined;
        if (sources.length === 0) {
          Alert.alert('افزودن پوشه', 'فایلی داخل این پوشه پیدا نشد.');
          return undefined;
        }
        return addSources(sources);
      })
      .catch(() => {
        Alert.alert('افزودن پوشه', 'خواندن پوشه ناموفق بود؛ دوباره تلاش کنید.');
      });
  };

  // ----- shared-to-app intake -----
  const share = Sharing.useIncomingShare();

  const processSharePayloads = (payloads: ShareSourcePayload[]): void => {
    const sources: PickedSource[] = [];
    payloads.forEach((payload, index) => {
      const source = payloadToSource(payload, index);
      if (!source) return;
      if (consumedSharesRef.current.has(source.uri)) return;
      consumedSharesRef.current.add(source.uri);
      sources.push(source);
    });
    if (sources.length === 0) return;
    // Clear only after the import copy has read the shared content:
    // clearing first can invalidate access to the shared URIs.
    void addSources(sources).finally(() => {
      try {
        Sharing.clearSharedPayloads();
      } catch {
        // Nothing to clear anymore — the consumed set above still
        // prevents a duplicate import.
      }
    });
  };

  useEffect(() => {
    if (!loaded || share.isResolving) return;
    if (share.resolvedSharedPayloads.length > 0) {
      processSharePayloads(share.resolvedSharedPayloads as unknown as ShareSourcePayload[]);
    }
  }, [loaded, share.isResolving, share.resolvedSharedPayloads]);

  useEffect(() => {
    if (!loaded) return;
    let cancelled = false;
    Sharing.getResolvedSharedPayloadsAsync()
      .then((payloads) => {
        if (!cancelled && payloads.length > 0) {
          processSharePayloads(payloads as unknown as ShareSourcePayload[]);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
    // One-shot cold-start check; the hook above covers warm starts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded]);

  // ----- classification -----
  const applyDraft = (file: LibraryFile, draft: ClassifyValues): LibraryFile => ({
    ...file,
    name: draft.name.trim() ? draft.name.trim() : file.name,
    subject: draft.subject,
    chapter: draft.chapter,
    lesson: draft.lesson,
    kind: draft.kind,
    tags: draft.tags.length > 0 ? draft.tags : undefined,
    note: draft.note.trim() ? draft.note : undefined,
    schoolYear: draft.schoolYear,
  });

  const handleSaveImport = (drafts: Map<number, ClassifyValues>): void => {
    const files = catalogRef.current.files.map((file) => {
      const draft = drafts.get(file.id);
      return draft ? applyDraft(file, draft) : file;
    });
    persist({ ...catalogRef.current, files });
    setScreen({ name: 'home' });
  };

  const handleSaveEdit = (id: number, draft: ClassifyValues): void => {
    const files = catalogRef.current.files.map((file) =>
      file.id === id ? applyDraft(file, draft) : file,
    );
    persist({ ...catalogRef.current, files });
    setScreen({ name: 'detail', id });
  };

  // ----- trash -----
  const handleTrash = (id: number): void => {
    const file = findFile(id);
    if (!file) return;
    void moveRecordFile(file, true).catch(() => undefined);
    const files = catalogRef.current.files.map((entry) =>
      entry.id === id ? { ...entry, deletedAt: new Date().toISOString() } : entry,
    );
    persist({ ...catalogRef.current, files });
    setScreen({ name: 'home' });
  };

  const handleRestore = (id: number): void => {
    const file = findFile(id);
    if (!file) return;
    void moveRecordFile(file, false).catch(() => undefined);
    const files = catalogRef.current.files.map((entry) =>
      entry.id === id ? { ...entry, deletedAt: null } : entry,
    );
    persist({ ...catalogRef.current, files });
  };

  const handleErase = (id: number): void => {
    const file = findFile(id);
    if (file) eraseRecordFile(file);
    const files = catalogRef.current.files.filter((entry) => entry.id !== id);
    persist({ ...catalogRef.current, files });
  };

  const handleRevalidate = (): void => {
    const files = catalogRef.current.files.map((file) => ({
      ...file,
      available: recordExists(file),
    }));
    persist({ ...catalogRef.current, files });
  };

  // ----- navigation / hardware back -----
  const goBack = (): void => {
    setScreen((current) => {
      switch (current.name) {
        case 'detail':
          return { name: 'home' };
        case 'edit':
          return findFile(current.id) ? { name: 'detail', id: current.id } : { name: 'home' };
        case 'import':
        case 'trash':
          return { name: 'home' };
        case 'home':
          return current;
      }
    });
  };

  useEffect(() => {
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (screen.name === 'home') return false; // the one place back may exit
      goBack();
      return true;
    });
    return () => subscription.remove();
  }, [screen]);

  // ----- render -----
  const detailFile = screen.name === 'detail' ? findFile(screen.id) : undefined;
  const editFile = screen.name === 'edit' ? findFile(screen.id) : undefined;
  const importFiles =
    screen.name === 'import'
      ? screen.ids
          .map((id) => findFile(id))
          .filter((file): file is LibraryFile => Boolean(file))
      : [];

  return (
    <SafeAreaProvider>
      <SafeAreaView style={styles.root}>
        <StatusBar style="light" />
        {!loaded ? (
          <View style={styles.loading}>
            <ActivityIndicator color={theme.accent} />
            <Text style={styles.loadingText}>در حال بارگذاری…</Text>
          </View>
        ) : screen.name === 'trash' ? (
          <TrashScreen
            files={trashedFiles}
            onBack={goBack}
            onRestore={handleRestore}
            onErase={handleErase}
          />
        ) : screen.name === 'import' ? (
          <ImportReviewScreen
            files={importFiles}
            subjects={subjects}
            issues={issues}
            onSaveAll={handleSaveImport}
            onBack={goBack}
          />
        ) : screen.name === 'edit' && editFile ? (
          <EditScreen
            file={editFile}
            subjects={subjects}
            onSave={(draft) => handleSaveEdit(editFile.id, draft)}
            onBack={goBack}
          />
        ) : screen.name === 'detail' && detailFile ? (
          <FileDetail
            file={detailFile}
            issue={issues.get(detailFile.id) ?? null}
            onBack={goBack}
            onEdit={() => setScreen({ name: 'edit', id: detailFile.id })}
            onTrash={() => handleTrash(detailFile.id)}
            onOpenFile={(id) => setScreen({ name: 'detail', id })}
          />
        ) : (
          <LibraryScreen
            files={activeFiles}
            issues={issues}
            trashCount={trashedFiles.length}
            busy={busy}
            onAddFiles={handleAddFiles}
            onAddFolder={handleAddFolder}
            onOpenTrash={() => setScreen({ name: 'trash' })}
            onSelectFile={(file) => setScreen({ name: 'detail', id: file.id })}
            onRevalidate={handleRevalidate}
          />
        )}
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: theme.background,
  },
  loading: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: theme.spacing.md,
  },
  loadingText: {
    color: theme.muted,
    fontFamily: theme.font.regular,
    fontSize: 14,
    lineHeight: 24,
    textAlign: 'right',
  },
});
