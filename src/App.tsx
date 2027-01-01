/**
 * Root component: fonts, the on-device catalog and task store, and
 * the screen state machine (library ⇄ planner ⇄ task form / detail /
 * edit / import review / trash / settings / sync).
 *
 * Hardware back: sub-screens always return to their parent; only the
 * library (home) lets the system exit the app. The filter sheet closes
 * on back through its own modal handling.
 *
 * Files shared to the app from other apps are imported like picked
 * files and land in the import review.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { JSX } from 'react';
import { ActivityIndicator, Alert, Animated, AppState, BackHandler, Easing, Keyboard, Pressable, StyleSheet, Text, View } from 'react-native';
import { useFonts } from 'expo-font';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import * as Sharing from 'expo-sharing';
import { Directory, File, Paths } from 'expo-file-system';
import { Sparkles, X } from 'lucide-react-native';
import { flagFileIssues } from './core/dedupe';
import { detectFromText } from './core/detect';
import type { DetectionResult } from './core/detect';
import { persianDigits } from './core/normalize';
import { loadHintsFromVotes, voteHint } from './core/suggest';
import type { HintVotes } from './core/suggest';
import type { FileKind, LibraryFile } from './core/types';
import {
  clearCatalogWriteProtection,
  loadCatalogDetailed,
  saveCatalog,
  type LoadedCatalog,
} from './library/catalogStorage';
import { createCatalogStore, type CatalogStore } from './library/catalogMutations';
import {
  clearSweepHold,
  decideBlockerRestoreOutcome,
  evaluateCatalogLoad,
  isIncompleteCatalogHoldReason,
  loadSweepHold,
  setSweepHold,
  type SweepHoldReason,
} from './library/catalogBoot';
import {
  acquireLibraryOperation,
  activeLibraryOperationKind,
  cancelLibraryOperation,
  isLibraryOperationActive,
  releaseLibraryOperation,
  type LibraryOperationHandle,
} from './library/libraryOperationLock';
import type { Catalog } from './library/catalog';
import { todayDateKey } from './core/jalali';
import { loadTaskStoreDetailed, saveTaskStore, snapshotTaskStoreRaw } from './planner/tasksStorage';
import {
  applyTaskValues,
  normalizeTaskValues,
  taskValuesFromTask,
  urgentTaskCount,
  withTaskDone,
} from './planner/tasks';
import type { PlannerTask, TaskStore, TaskValues } from './planner/tasks';
import { canonicalSubject, classifyLimitIssue, classifyLimitIssueMessage, subjectChoices, hintTokensFor } from './library/classify';
import type { BulkApplyValues, ClassifyValues } from './library/classify';
import { openBackup } from './library/backup';
import { extensionForMime, isSupportedDirectFileMime, isSvgHead, sniffMimeType } from './ai/mimeSniff';
import {
  ensureExtension,
  extensionOf,
  mimeTypeOf,
  originalNameOfRecord,
  recordNameFrom,
  shareIntakeName,
  stemOf,
  storedNameFor,
} from './library/filenames';
import type { PickedSource } from './library/files';
import {
  IMPORT_CANCELLED,
  copyIntoLibrary,
  eraseRecordFile,
  exportBackupToDirectory,
  hashOf,
  libraryDir,
  migrateLibrary,
  moveRecordFile,
  pickBackupFile,
  ensureDarsPackDownloadsDirectory,
  openFileRangeReader,
  findDownloadsDirectory,
  isDarsPackDownloadsUri,
  pickDownloadsDirectory,
  openRecordFile,
  openStoredFileWriter,
  pickFiles,
  pickFolderFilesDetailed,
  readStoredFileBase64,
  storedFileChunkSource,
  isLibraryFileOperationActive,
  isMigratingLibrary,
  reconcileLibraryFiles,
  raceWithCancellation,
  removeStoredCopy,
  restoreBackupEntryToStored,
  readFileBytes,
  recordExists,
  sampleTextFor,
  saveRecordToDirectory,
  setLibraryRoot,
  shareRecordFile,
  trashDir,
  storedFileFor,
  sweepOrphanedStoredFiles,
  listStoredEntryNames,
  quarantineOrphanedStoredFiles,
} from './library/files';
import {
  applyMetaFillLocal,
  downloadWriteGuardFor,
  fillIsEmpty,
  metaValuesOfFile,
  normalizeHash,
  planSync,
} from './library/syncPlan';
import type { SyncPlan, SyncProgress, SyncResult, SyncSelection } from './library/syncPlan';
import {
  MAX_SYNC_UPLOAD_BYTES,
  SyncError,
  downloadRemoteFileToSink,
  fetchManifest,
  isLocalSyncAddress,
  parseSyncAddress,
  postSyncMeta,
  syncErrorFa,
  uploadLocalFileFromSource,
  validPin,
} from './library/syncClient';
import {
  loadAppSettingsDetailed,
  loadHintVotesDetailed,
  saveOnboardingDone,
  saveDetectFromContent,
  saveBackupUri,
  saveDownloadsUri,
  saveHintVotes,
  saveLibraryUri,
  saveSyncAddress,
  libraryUriReadFailed,
} from './settings/appSettings';
import {
  loadAiSettingsDetailed,
  saveAiDefaultTier,
  saveAiModel,
  saveAiProvider,
  saveAiTitleModel,
  saveAiTitleProvider,
} from './ai/aiSettings';
import { runAgentTurn, type AgentEvent } from './ai/agent';
import {
  loadAiChatsDetailed,
  preserveRawChatSnapshot,
  saveAiChat,
  deleteAiChat,
  autoTitle,
  settleDanglingToolCalls,
  trimMessagesToTurnBoundary,
  MAX_MESSAGES_PER_CHAT,
} from './ai/chatStore';
import { loadApiKey, loadApiKeyDetailed, saveApiKey } from './ai/keyStore';
import { createChatPersistenceQueue, type ChatPersistenceQueue } from './ai/chatPersistenceQueue';
import { createRetryableSave, type RetryableSave } from './core/retryableSave';
import { invalidateModelCatalog } from './ai/modelCatalog';
import { assertNotAborted, createLibraryToolExecutor, describeToolAction, MAX_DIRECT_FILE_BYTES, type AiToolContext } from './ai/libraryTools';
import { delimitedFileNameForModel, generateChatTitle } from './ai/providers';
import { TOOL_MAP } from './ai/tools';
import type { AiAccessTier, AiChat, AiChatMessage, AiProviderId, AiSettings, ToolCall } from './ai/types';
import { DEFAULT_AI_SETTINGS, cleanSingleLineField, newAiId } from './ai/types';
import type { OpenBackup } from './library/backup';
import { AiChatListScreen, type AiChatListScreenUiState } from './ui/AiChatListScreen';
import { AiChatScreen, type AiChatScreenUiState, type AiLiveTool } from './ui/AiChatScreen';
import { AiConfirmCard, AiPinCard, confirmFallbackText } from './ui/AiConfirmCard';
import { appendStorageError, removeStorageError } from './ui/storageErrors';
import { OPENROUTER_ROUTING_NOTICE_FA, TIER_META, TITLE_MODEL_NOTICE_FA, tierRiskLabel } from './ui/tierMeta';
import { acceptShareSources, isShareConsumed, markShareConsumed, mergeFailedShares, partitionShareOutcome, shareDrainDisposition, shareRetryDelayMs, shouldAutoRetryShare, MAX_SHARE_BLOCKED_POLLS } from './ui/shareIntake';
import { trashedFileIds } from './ui/trashSelection';
import { missingEntityKind } from './ui/missingEntity';
import { answerHeadPrompt, dropPromptsForChat, enqueuePrompt, type QueuedPrompt } from './ui/confirmQueue';
import type { ShareImportOutcome } from './ui/shareIntake';
import { ltr, ltrRun } from './ui/bidi';
import { BulkEditScreen } from './ui/BulkEditScreen';
import { ConfirmSheet } from './ui/ConfirmSheet';
import { EditScreen } from './ui/EditScreen';
import { SettingsScreen, type SettingsScreenUiState } from './ui/SettingsScreen';
import { SyncScreen, type SyncScreenUiState } from './ui/SyncScreen';
import { FileDetail } from './ui/FileDetail';
import { ImportReviewScreen } from './ui/ImportReviewScreen';
import { LibraryScreen, type LibraryScreenUiState } from './ui/LibraryScreen';
import { NoticeSheet } from './ui/NoticeSheet';
import { OnboardingScreen } from './ui/OnboardingScreen';
import { PlannerScreen, type PlannerScreenUiState } from './ui/PlannerScreen';
import { TaskFormScreen } from './ui/TaskFormScreen';
import { TrashScreen, type TrashScreenUiState } from './ui/TrashScreen';
import { FadeRise, SECTION_SPRING, useReducedMotion } from './ui/motion';
import { SectionSwitch } from './ui/SectionSwitch';
import type { HomeSection } from './ui/SectionSwitch';
import type { SubjectFilter } from './ui/FilterSheet';
import { ThemeProvider, setThemeStorageErrorListener, useTheme } from './ui/ThemeContext';
import { isLightPalette } from './ui/theme';
import type { ThemeTokens } from './ui/theme';
import { stylesForTheme } from './ui/styleCache';

type Screen =
  | { name: 'home' }
  | { name: 'planner' }
  | { name: 'taskNew' }
  | { name: 'taskEdit'; id: number }
  | { name: 'detail'; id: number }
  | { name: 'edit'; id: number }
  | { name: 'import'; ids: number[] }
  | { name: 'trash' }
  | { name: 'settings' }
  | { name: 'sync' }
  | { name: 'bulkEdit'; ids: number[] }
  | { name: 'aiChat'; id: string }
  | { name: 'aiList' };

interface NoticeRequest {
  id: number;
  title: string;
  message: string;
  detail?: string;
}

/** Handlers bound to one chat id, cached so their identity is stable. */
interface AiChatBoundCallbacks {
  onTierChange: (tier: AiAccessTier | null) => void;
  onSend: (text: string, attachments: readonly PickedSource[]) => Promise<void>;
  onStop: () => void;
  onOpenHistory: () => void;
  onDraftChange: (draft: string) => void;
  onStagedChange: (staged: readonly PickedSource[]) => void;
  onScrollOffsetChange: (offset: number) => void;
}

/** Detected chapter/lesson/kind at or above this score are stored at
 * import; filename-only hits stay suggestions. Subject never stores. */
const STORE_CONFIDENCE = 0.6;

const CATALOG_SAVE_ERROR = 'ذخیرهٔ فهرست کتابخانه ناموفق بود؛ تغییرات در حافظه مانده است و به‌صورت خودکار دوباره امتحان می‌شود.';
const CHAT_SAVE_ERROR = 'ذخیرهٔ گفتگوها ناموفق بود؛ تغییرات در صف ذخیره مانده است و دوباره امتحان می‌شود.';
const TASK_SAVE_ERROR = 'ذخیرهٔ برنامه‌ها ناموفق بود؛ تغییرات در صف ذخیره مانده است و دوباره امتحان می‌شود.';
const SETTINGS_SAVE_ERROR = 'ذخیرهٔ تنظیمات ناموفق بود؛ تغییر فقط در حافظهٔ این جلسه مانده است.';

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

  const mime = typeof payload.contentMimeType === 'string' ? payload.contentMimeType : '';
  const ext = MIME_EXTENSIONS[mime] ?? '';
  const name = shareIntakeName(payload.originalName, uri, ext, index);
  return { uri, name };
}

function AppShell(): JSX.Element {
  const { theme, paletteName, family, setFamily, scheme, setScheme, followSystem, setFollowSystem } = useTheme();
  const styles = stylesForTheme(createStyles, theme);

  const [loaded, setLoaded] = useState(false);
  const [showOnboarding, setShowOnboarding] = useState(false);
  const [catalog, setCatalog] = useState<Catalog>({ files: [], nextId: 1 });
  const catalogRef = useRef<Catalog>(catalog);
  const [taskStore, setTaskStore] = useState<TaskStore>({ tasks: [], nextId: 1 });
  const taskStoreRef = useRef<TaskStore>(taskStore);
  const [screen, setScreen] = useState<Screen>({ name: 'home' });
  /** Which top-level section opened Settings, so Back returns there. */
  const settingsOriginRef = useRef<'home' | 'planner' | 'chat'>('home');
  const settingsChatIdRef = useRef<string | null>(null);
  /** Which home section opened the trash, so Back returns there. */
  const trashOriginRef = useRef<'home' | 'planner'>('home');
  // Screen-local library state, held across unmounts in a ref: the
  // change callbacks fire per keystroke and during scrolling, so they
  // must not set state.
  const libraryUiStateRef = useRef<LibraryScreenUiState>({
    query: '',
    kindFilter: null,
    subjectFilter: null,
    filterOpen: false,
    addPanelOpen: false,
    selectedIds: [],
    scrollOffset: 0,
  });
  const handleLibraryQueryChange = useCallback((query: string): void => {
    libraryUiStateRef.current.query = query;
  }, []);
  const handleLibraryKindFilterChange = useCallback((kindFilter: FileKind | null): void => {
    libraryUiStateRef.current.kindFilter = kindFilter;
  }, []);
  const handleLibrarySubjectFilterChange = useCallback((subjectFilter: SubjectFilter): void => {
    libraryUiStateRef.current.subjectFilter = subjectFilter;
  }, []);
  const handleLibraryFilterOpenChange = useCallback((filterOpen: boolean): void => {
    libraryUiStateRef.current.filterOpen = filterOpen;
  }, []);
  const handleLibraryAddPanelOpenChange = useCallback((addPanelOpen: boolean): void => {
    libraryUiStateRef.current.addPanelOpen = addPanelOpen;
  }, []);
  const handleLibrarySelectionChange = useCallback((selectedIds: readonly number[]): void => {
    libraryUiStateRef.current.selectedIds = selectedIds;
  }, []);
  const handleLibraryScrollOffsetChange = useCallback((scrollOffset: number): void => {
    libraryUiStateRef.current.scrollOffset = scrollOffset;
  }, []);
  // Same held-across-unmount pattern for the planner, trash, settings
  // and chat-list screens, plus the sync address draft. The sync PIN
  // and API key drafts are never held here.
  const plannerUiStateRef = useRef<PlannerScreenUiState>({ query: '', scrollOffset: 0 });
  const handlePlannerQueryChange = useCallback((query: string): void => {
    plannerUiStateRef.current.query = query;
  }, []);
  const handlePlannerScrollOffsetChange = useCallback((scrollOffset: number): void => {
    plannerUiStateRef.current.scrollOffset = scrollOffset;
  }, []);
  const trashUiStateRef = useRef<TrashScreenUiState>({ selectedIds: [], confirmId: null, scrollOffset: 0 });
  const handleTrashSelectionChange = useCallback((selectedIds: readonly number[]): void => {
    trashUiStateRef.current.selectedIds = selectedIds;
  }, []);
  const handleTrashConfirmIdChange = useCallback((confirmId: number | null): void => {
    trashUiStateRef.current.confirmId = confirmId;
  }, []);
  const handleTrashScrollOffsetChange = useCallback((scrollOffset: number): void => {
    trashUiStateRef.current.scrollOffset = scrollOffset;
  }, []);
  const settingsUiStateRef = useRef<SettingsScreenUiState>({ scrollOffset: 0 });
  const handleSettingsScrollOffsetChange = useCallback((scrollOffset: number): void => {
    settingsUiStateRef.current.scrollOffset = scrollOffset;
  }, []);
  const syncAddressDraftRef = useRef<string | null>(null);
  const handleSyncAddressDraftChange = useCallback((address: string): void => {
    syncAddressDraftRef.current = address;
  }, []);
  // Sync phase and checkbox selection, held across unmounts like the
  // address draft; the PIN is never held here.
  const syncUiStateRef = useRef<SyncScreenUiState>({
    phase: { kind: 'connect' },
    checkedDownloads: [],
    checkedUploads: [],
    connectedBaseUrl: '',
  });
  const handleSyncSavedPhaseChange = useCallback((phase: SyncScreenUiState['phase']): void => {
    syncUiStateRef.current.phase = phase;
  }, []);
  const handleSyncSelectionChange = useCallback(
    (checkedDownloads: readonly string[], checkedUploads: readonly string[], connectedBaseUrl: string): void => {
      syncUiStateRef.current.checkedDownloads = checkedDownloads;
      syncUiStateRef.current.checkedUploads = checkedUploads;
      syncUiStateRef.current.connectedBaseUrl = connectedBaseUrl;
    },
    [],
  );
  const aiChatListUiStateRef = useRef<AiChatListScreenUiState>({
    scrollOffset: 0,
    editingId: null,
    draftTitle: '',
  });
  const handleAiChatListScrollOffsetChange = useCallback((scrollOffset: number): void => {
    aiChatListUiStateRef.current.scrollOffset = scrollOffset;
  }, []);
  const handleAiChatListEditingChange = useCallback((editingId: string | null, draftTitle: string): void => {
    aiChatListUiStateRef.current.editingId = editingId;
    aiChatListUiStateRef.current.draftTitle = draftTitle;
  }, []);
  const [busy, setBusy] = useState<string | null>(null);
  const [importProgress, setImportProgress] = useState<{ done: number; total: number; name: string } | null>(null);
  const [importCancelling, setImportCancelling] = useState(false);
  const [detectEnabled, setDetectEnabled] = useState(false);
  const [libraryUri, setLibraryUriState] = useState<string | null>(null);
  const libraryUriRef = useRef<string | null>(null);
  const [downloadsUri, setDownloadsUriState] = useState<string | null>(null);
  const downloadsUriRef = useRef<string | null>(null);
  const [backupUri, setBackupUriState] = useState<string | null>(null);
  const backupUriRef = useRef<string | null>(null);
  const [syncAddress, setSyncAddressState] = useState<string | null>(null);
  const syncAddressRef = useRef<string | null>(null);
  // Refs mirror these persisted folder/address values so successive
  // assistant tool calls in one run never read a render-closed value.
  const updateLibraryUri = (uri: string | null): void => {
    libraryUriRef.current = uri;
    setLibraryUriState(uri);
  };
  const updateDownloadsUri = (uri: string | null): void => {
    downloadsUriRef.current = uri;
    setDownloadsUriState(uri);
  };
  const updateBackupUri = (uri: string | null): void => {
    backupUriRef.current = uri;
    setBackupUriState(uri);
  };
  const updateSyncAddress = (address: string | null): void => {
    syncAddressRef.current = address;
    setSyncAddressState(address);
  };
  const [aiSettings, setAiSettings] = useState<AiSettings>({ ...DEFAULT_AI_SETTINGS });
  const aiSettingsRef = useRef<AiSettings>(aiSettings);
  aiSettingsRef.current = aiSettings;
  const [aiKeyPresent, setAiKeyPresent] = useState<Record<AiProviderId, boolean>>({
    openrouter: false,
    google: false,
  });
  const [aiChats, setAiChats] = useState<AiChat[]>([]);
  const aiChatsRef = useRef<AiChat[]>([]);
  // Per-chat composer state (draft, staged files, scroll), held across
  // unmounts in a ref keyed by chat id; deleted chats drop their entry.
  const aiChatUiStateRef = useRef<Map<string, AiChatScreenUiState>>(new Map());
  const aiChatBoundRef = useRef<Map<string, AiChatBoundCallbacks>>(new Map());
  const [currentAiChatId, setCurrentAiChatId] = useState<string | null>(null);
  // Agent runs live at App level so leaving the chat screen never
  // stops them; streaming/live/confirm state is keyed by chat id.
  const aiRunsRef = useRef<Map<string, { controller: AbortController }>>(new Map());
  const [aiRunningByChat, setAiRunningByChat] = useState<Record<string, boolean>>({});
  const [aiStreamingByChat, setAiStreamingByChat] = useState<Record<string, string>>({});
  const [aiLiveByChat, setAiLiveByChat] = useState<Record<string, AiLiveTool[]>>({});
  // Streaming text is buffered per chat and flushed into state on a
  // short coalesced timer (and at run events), so tokens do not
  // re-render per delta.
  const aiStreamBufferRef = useRef<Map<string, string>>(new Map());
  const aiStreamTimerRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const flushAiStreaming = (chatId: string): void => {
    const timer = aiStreamTimerRef.current.get(chatId);
    if (timer) {
      clearTimeout(timer);
      aiStreamTimerRef.current.delete(chatId);
    }
    const buffered = aiStreamBufferRef.current.get(chatId);
    if (!buffered) return;
    aiStreamBufferRef.current.delete(chatId);
    // A flush for a deleted chat must not recreate its state.
    if (!aiChatsRef.current.some((c) => c.id === chatId)) return;
    setAiStreamingByChat((prev) => ({ ...prev, [chatId]: (prev[chatId] ?? '') + buffered }));
  };
  const discardAiStreaming = (chatId: string): void => {
    const timer = aiStreamTimerRef.current.get(chatId);
    if (timer) {
      clearTimeout(timer);
      aiStreamTimerRef.current.delete(chatId);
    }
    aiStreamBufferRef.current.delete(chatId);
  };
  const scheduleAiStreamingFlush = (chatId: string): void => {
    if (aiStreamTimerRef.current.has(chatId)) return;
    const timer = setTimeout(() => {
      aiStreamTimerRef.current.delete(chatId);
      flushAiStreaming(chatId);
    }, 100);
    aiStreamTimerRef.current.set(chatId, timer);
  };
  const [pendingAiConfirm, setPendingAiConfirm] = useState<{
    chatId: string;
    call: ToolCall;
    lines: string[] | null;
    contextLines: string[] | null;
    riskLabel: string | null;
    egressNotice: string | null;
  } | null>(null);
  const aiConfirmQueueRef = useRef<
    Array<{
      chatId: string;
      call: ToolCall;
      lines: string[] | null;
      contextLines: string[] | null;
      riskLabel: string | null;
      egressNotice: string | null;
      resolve: (allowed: boolean) => void;
    }>
  >([]);
  const pumpAiConfirmQueue = (): void => {
    const head = aiConfirmQueueRef.current[0];
    setPendingAiConfirm(
      head
        ? {
            chatId: head.chatId,
            call: head.call,
            lines: head.lines,
            contextLines: head.contextLines,
            riskLabel: head.riskLabel,
            egressNotice: head.egressNotice,
          }
        : null,
    );
  };
  const [aiPinOpen, setAiPinOpen] = useState(false);
  const [aiPinAddress, setAiPinAddress] = useState<string | null>(null);
  const [aiPinChatTitle, setAiPinChatTitle] = useState<string | null>(null);
  const [downloadsConfirmOpen, setDownloadsConfirmOpen] = useState(false);
  const downloadsConfirmQueueRef = useRef<QueuedPrompt<boolean>[]>([]);
  const pumpDownloadsConfirmQueue = (): void => {
    setDownloadsConfirmOpen(downloadsConfirmQueueRef.current.length > 0);
  };
  const aiPinQueueRef = useRef<
    Array<{ chatId: string | null; address: string | null; resolve: (pin: string | null) => void }>
  >([]);
  const pumpAiPinQueue = (): void => {
    const head = aiPinQueueRef.current[0];
    setAiPinAddress(head ? head.address : null);
    setAiPinChatTitle(
      head?.chatId
        ? (aiChatsRef.current.find((chat) => chat.id === head.chatId)?.title ?? null)
        : null,
    );
    setAiPinOpen(Boolean(head));
  };
  const dropQueuedAiPromptsForChat = (chatId: string): void => {
    const droppedConfirms = aiConfirmQueueRef.current.filter((entry) => entry.chatId === chatId);
    if (droppedConfirms.length > 0) {
      aiConfirmQueueRef.current = aiConfirmQueueRef.current.filter((entry) => entry.chatId !== chatId);
      for (const entry of droppedConfirms) entry.resolve(false);
      pumpAiConfirmQueue();
    }
    const droppedPins = aiPinQueueRef.current.filter((entry) => entry.chatId === chatId);
    if (droppedPins.length > 0) {
      aiPinQueueRef.current = aiPinQueueRef.current.filter((entry) => entry.chatId !== chatId);
      for (const entry of droppedPins) entry.resolve(null);
      pumpAiPinQueue();
    }
    // A stopped run must not leave its downloads-folder confirmation
    // waiting on a sheet that now belongs to a later caller.
    if (dropPromptsForChat(downloadsConfirmQueueRef.current, chatId, false) > 0) {
      pumpDownloadsConfirmQueue();
    }
  };
  const [storageError, setStorageError] = useState<string | null>(null);
  /** Accumulate a storage report on the banner instead of replacing unread ones. */
  const reportStorageError = (message: string): void => {
    setStorageError((prev) => appendStorageError(prev, message));
  };
  const dismissStorageError = useCallback((): void => setStorageError(null), []);
  const [catalogRecoveredWarning, setCatalogRecoveredWarning] = useState(false);
  const [catalogCorruptOpen, setCatalogCorruptOpen] = useState(false);
  const catalogCorruptBlockedRef = useRef(false);
  /** Whether unreferenced stored files await an explicit user decision. */
  const [sweepHoldOpen, setSweepHoldOpen] = useState(false);
  const AI_BACKUP_TTL_MS = 10 * 60 * 1000;
  /** False when the configured library root could not be read at load. */
  const libraryRootReliableRef = useRef(true);
  /**
   * Whether the loaded catalog accounts for every stored file, so
   * unreferenced files are safe to sweep. False whenever either
   * slot was corrupt, unreadable or divergent at load, and after
   * any recovery path that did not re-read both slots cleanly.
   */
  const catalogSweepSafeRef = useRef(false);
  const taskPersistenceBlockedRef = useRef(false);
  const chatPersistenceBlockedRef = useRef(false);
  const [taskPersistenceBlocked, setTaskPersistenceBlocked] = useState(false);
  const [chatPersistenceBlocked, setChatPersistenceBlocked] = useState(false);
  const taskMemoryEditedRef = useRef(false);
  const chatEditedWhileBlockedRef = useRef(false);
  const deletedChatIdsWhileBlockedRef = useRef<Set<string>>(new Set());
  const [sweepHoldReason, setSweepHoldReason] = useState<SweepHoldReason | null>(null);
  const sweepHoldReasonRef = useRef<SweepHoldReason | null>(null);
  const [unsavedStoragePending, setUnsavedStoragePending] = useState(false);
  const taskSaverRef = useRef<RetryableSave<TaskStore> | null>(null);
  if (taskSaverRef.current === null) {
    taskSaverRef.current = createRetryableSave<TaskStore>({
      write: async (next) => {
        if (taskPersistenceBlockedRef.current) return false;
        return saveTaskStore(next);
      },
      onFailure: () => {
        setUnsavedStoragePending(true);
        if (!taskPersistenceBlockedRef.current) reportStorageError(TASK_SAVE_ERROR);
      },
      onRecovered: () => {
        setStorageError((prev) => removeStorageError(prev, TASK_SAVE_ERROR));
        setUnsavedStoragePending(false);
      },
    });
  }
  const chatQueueRef = useRef<ChatPersistenceQueue | null>(null);
  if (chatQueueRef.current === null) {
    chatQueueRef.current = createChatPersistenceQueue({
      save: async (chat) => saveAiChat(chat),
      remove: async (id) => deleteAiChat(id),
      isBlocked: () => chatPersistenceBlockedRef.current,
      onFailure: () => {
        setUnsavedStoragePending(true);
        if (!chatPersistenceBlockedRef.current) reportStorageError(CHAT_SAVE_ERROR);
      },
      onIdle: () => {
        setStorageError((prev) => removeStorageError(prev, CHAT_SAVE_ERROR));
        setUnsavedStoragePending(false);
      },
    });
  }
  const pendingShareRef = useRef<PickedSource[]>([]);
  const [aiNotice, setAiNotice] = useState<{ chatId: string } | null>(null);
  const screenRef = useRef<Screen>({ name: 'home' });
  screenRef.current = screen;
  // Prepared sync plans are scoped to the chat that prepared them and
  // expire: the PIN and plan are held only until use, failure or expiry.
  const AI_SYNC_PLAN_TTL_MS = 10 * 60 * 1000;
  const pendingSyncRef = useRef<
    Map<
      string,
      { planId: string; plan: SyncPlan; address: string; pin: string; chatId: string; expiresAt: number }
    >
  >(new Map());
  const prunePendingSyncPlans = (): void => {
    const now = Date.now();
    pendingSyncRef.current.forEach((entry, planId) => {
      if (entry.expiresAt <= now) pendingSyncRef.current.delete(planId);
    });
  };
  const clearPendingSyncForChat = (chatId: string): void => {
    pendingSyncRef.current.forEach((entry, planId) => {
      if (entry.chatId === chatId) pendingSyncRef.current.delete(planId);
    });
  };
  const getPendingSyncPlan = (chatId: string, planId: string) => {
    prunePendingSyncPlans();
    const entry = pendingSyncRef.current.get(planId);
    if (!entry || entry.chatId !== chatId) return null;
    return entry;
  };
  const storePendingSyncPlan = (entry: {
    planId: string;
    plan: SyncPlan;
    address: string;
    pin: string;
    chatId: string;
    expiresAt: number;
  }): void => {
    clearPendingSyncForChat(entry.chatId);
    prunePendingSyncPlans();
    pendingSyncRef.current.set(entry.planId, entry);
  };
  const pendingBackupRef = useRef<Map<string, { opened: OpenBackup; chatId: string; expiresAt: number }>>(new Map());
  const disposePreparedBackup = (entry: { opened: OpenBackup }): void => {
    try {
      entry.opened.close?.();
    } catch {
      // Releasing a range-reader handle is best-effort.
    }
  };
  const prunePreparedBackups = (chatIdFilter?: string): void => {
    const now = Date.now();
    pendingBackupRef.current.forEach((entry, id) => {
      if (entry.expiresAt <= now || (chatIdFilter !== undefined && entry.chatId === chatIdFilter)) {
        pendingBackupRef.current.delete(id);
        disposePreparedBackup(entry);
      }
    });
  };
  const [noticeQueue, setNoticeQueue] = useState<NoticeRequest[]>([]);
  const noticeIdRef = useRef(0);

  const [libraryBusy, setLibraryBusy] = useState<string | null>(null);
  const [detections, setDetections] = useState<Map<number, DetectionResult>>(new Map());
  const [hintVotes, setHintVotes] = useState<HintVotes>({});
  // Mirror of hintVotes that is always current for event handlers: two
  // confirmed saves in one tick must build on each other, not on the
  // state captured by the render that started them.
  const hintVotesRef = useRef<HintVotes>({});
  const importingRef = useRef(false);
  const importTokenRef = useRef<{ cancelled: boolean } | null>(null);
  const operationTokenRef = useRef<{ cancelled: boolean } | null>(null);
  const syncTokenRef = useRef<{ cancelled: boolean } | null>(null);
  const syncAbortRef = useRef<AbortController | null>(null);
  const [busyCancellable, setBusyCancellable] = useState(false);
  const consumedSharesRef = useRef<Map<string, number>>(new Map());
  const [failedShares, setFailedShares] = useState<PickedSource[]>([]);
  const failedSharesRef = useRef<PickedSource[]>([]);
  const setFailedSharesList = (list: PickedSource[]): void => {
    failedSharesRef.current = list;
    setFailedShares(list);
  };
  const shareAutoRetryRef = useRef(0);
  const shareBlockedPollRef = useRef(0);
  const shareFailedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Share intake: URIs whose copy is currently running, the drain-loop
  // guard (plus a re-request flag), and the blocked-retry timer.
  const shareInFlightRef = useRef<Set<string>>(new Set());
  const shareDrainingRef = useRef(false);
  const shareDrainRequestedRef = useRef(false);
  const shareRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const learned = useMemo(() => loadHintsFromVotes(hintVotes), [hintVotes]);

  // Screen transition: fade + slight rise on every screen change.
  // Switching between the two home sections is handled separately
  // below: both sections stay mounted as layers and cross-move on
  // one spring (into the planner from the left, back to the
  // library from the right), under one shared section switch.
  const reducedMotion = useReducedMotion();
  const screenAnim = useRef(new Animated.Value(1)).current;
  const prevScreenNameRef = useRef<Screen['name']>(screen.name);
  const [enterFrom, setEnterFrom] = useState({ x: 0, y: 12 });
  const screenTranslateX = useMemo(
    () => screenAnim.interpolate({ inputRange: [0, 1], outputRange: [enterFrom.x, 0] }),
    [screenAnim, enterFrom.x],
  );
  const screenTranslateY = useMemo(
    () => screenAnim.interpolate({ inputRange: [0, 1], outputRange: [enterFrom.y, 0] }),
    [screenAnim, enterFrom.y],
  );
  const screenContainerStyle = useMemo(
    () => ({
      flex: 1,
      opacity: screenAnim,
      transform: [{ translateX: screenTranslateX }, { translateY: screenTranslateY }],
    }),
    [screenAnim, screenTranslateX, screenTranslateY],
  );
  const screenKey = `${screen.name}:${screen.name === 'detail' || screen.name === 'edit' ? screen.id : ''}:${screen.name === 'import' ? screen.ids.join(',') : ''}:${screen.name === 'aiChat' ? screen.id : ''}`;
  useEffect(() => {
    const prev = prevScreenNameRef.current;
    const cur = screen.name;
    const isSectionSwitch =
      (prev === 'home' && cur === 'planner') || (prev === 'planner' && cur === 'home');
    prevScreenNameRef.current = cur;
    if (isSectionSwitch || reducedMotion) {
      // The section spring drives home ⇄ planner; with reduced
      // motion every screen simply appears in its final state.
      screenAnim.setValue(1);
      return undefined;
    }
    setEnterFrom({ x: 0, y: 12 });
    screenAnim.setValue(0);
    const animation = Animated.timing(screenAnim, {
      toValue: 1,
      duration: 220,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    });
    animation.start();
    return () => animation.stop();
  }, [screenKey, screenAnim, reducedMotion]);

  // Home-section layers: 0 = library, 1 = planner. The outgoing
  // layer drifts a little in the travel direction and fades first;
  // the incoming layer starts offset on the side it arrives from,
  // slightly scaled down, and settles as it fades in. The planner
  // layer mounts on first visit so its rows are not built upfront.
  const sectionProgress = useRef(new Animated.Value(0)).current;
  const [plannerVisited, setPlannerVisited] = useState(false);
  const [sectionSwitchTop, setSectionSwitchTop] = useState<number | null>(null);
  useEffect(() => {
    if (screen.name !== 'home' && screen.name !== 'planner') return undefined;
    // A focused search field in the layer being left must not keep
    // the keyboard up over the incoming section.
    Keyboard.dismiss();
    if (screen.name === 'planner') setPlannerVisited(true);
    const toValue = screen.name === 'planner' ? 1 : 0;
    if (reducedMotion) {
      sectionProgress.setValue(toValue);
      return undefined;
    }
    const animation = Animated.spring(sectionProgress, {
      toValue,
      ...SECTION_SPRING,
      useNativeDriver: true,
    });
    animation.start();
    return () => animation.stop();
  }, [screen.name, reducedMotion, sectionProgress]);
  const libraryLayerStyle = useMemo(
    () => ({
      opacity: sectionProgress.interpolate({
        inputRange: [0, 0.45],
        outputRange: [1, 0],
        extrapolate: 'clamp' as const,
      }),
      transform: [
        {
          translateX: sectionProgress.interpolate({
            inputRange: [0, 1],
            outputRange: [0, 44],
            extrapolate: 'clamp' as const,
          }),
        },
        {
          scale: sectionProgress.interpolate({
            inputRange: [0, 1],
            outputRange: [1, 0.985],
            extrapolate: 'clamp' as const,
          }),
        },
      ],
    }),
    [sectionProgress],
  );
  const plannerLayerStyle = useMemo(
    () => ({
      opacity: sectionProgress.interpolate({
        inputRange: [0.35, 1],
        outputRange: [0, 1],
        extrapolate: 'clamp' as const,
      }),
      transform: [
        {
          translateX: sectionProgress.interpolate({
            inputRange: [0, 1],
            outputRange: [-64, 0],
            extrapolate: 'clamp' as const,
          }),
        },
        {
          scale: sectionProgress.interpolate({
            inputRange: [0, 1],
            outputRange: [0.97, 1],
            extrapolate: 'clamp' as const,
          }),
        },
      ],
    }),
    [sectionProgress],
  );
  const selectSection = (section: HomeSection): void => {
    Keyboard.dismiss();
    setScreen(section === 'planner' ? { name: 'planner' } : { name: 'home' });
  };

  // Import progress bar fill eases toward the latest done/total.
  const importBarAnim = useRef(new Animated.Value(0)).current;
  const importDone = importProgress?.done ?? 0;
  const importTotal = importProgress?.total ?? 0;
  useEffect(() => {
    Animated.timing(importBarAnim, {
      toValue: importTotal > 0 ? Math.min(1, importDone / importTotal) : 0,
      duration: 300,
      useNativeDriver: false,
    }).start();
  }, [importDone, importTotal, importBarAnim]);
  const importBarWidth = importBarAnim.interpolate({
    inputRange: [0, 1],
    outputRange: ['0%', '100%'],
  });

  const catalogStoreRef = useRef<CatalogStore | null>(null);
  if (catalogStoreRef.current === null) {
    catalogStoreRef.current = createCatalogStore({
      initialCatalog: { files: [], nextId: 1 },
      save: async (next) => {
        // Throwing keeps the store's failed-pending state accurate so
        // later commits and explicit flushes retry the save.
        if (catalogCorruptBlockedRef.current) {
          throw new Error('Catalog persistence is blocked while the catalog is unreadable.');
        }
        await saveCatalog(next);
        setStorageError((prev) => removeStorageError(prev, CATALOG_SAVE_ERROR));
      },
      onChange: (next) => {
        catalogRef.current = next;
        setCatalog(next);
      },
      onSaveError: () => reportStorageError(CATALOG_SAVE_ERROR),
    });
  }
  const catalogStore = catalogStoreRef.current;

  /**
   * True while any work that writes stored files (import, restore,
   * sync, export, AI file operations, migration) may be in flight.
   * Orphan sweeps and library migration must not start then: a
   * writer's not-yet-referenced files look like orphans, and a
   * migration copies a moving target.
   */
  const isLibraryWorkActive = (): boolean =>
    importingRef.current ||
    operationTokenRef.current !== null ||
    syncTokenRef.current !== null ||
    aiRunsRef.current.size > 0 ||
    isMigratingLibrary() ||
    isLibraryOperationActive() ||
    isLibraryFileOperationActive();

  /**
   * Remove stored files no record references. Runs only when the
   * loaded catalog is known to account for every stored file
   * (both slots read cleanly, no corruption, no disagreement)
   * and no file-writing work is in flight.
   */
  const sweepOrphansIfIdle = (): void => {
    if (!catalogSweepSafeRef.current || isLibraryWorkActive()) return;
    void sweepOrphanedStoredFiles(catalogStore.getSnapshot().files).catch(() => undefined);
  };

  /**
   * Apply a loaded catalog to the store: mark whether sweeps are
   * safe, raise the corrupt-catalog blocker when no valid copy was
   * loaded, reconcile record availability with the folders, and
   * commit. Used by the startup load and by the blocker's retry.
   */
  const applyLoadedCatalog = async (
    detailed: LoadedCatalog,
    isCancelled?: () => boolean,
    reliability?: { rootReliable?: boolean; chatRefsReliable?: boolean },
  ): Promise<void> => {
    const rootReliable = reliability?.rootReliable ?? libraryRootReliableRef.current;
    const chatRefsReliable = reliability?.chatRefsReliable ?? !chatPersistenceBlockedRef.current;
    const persistedHold = await loadSweepHold();
    let missingHasLeftovers = false;
    if (detailed.status === 'missing') {
      const names = rootReliable ? listStoredEntryNames() : null;
      const chatRefIds: number[] = [];
      for (const chat of aiChatsRef.current) {
        for (const message of chat.messages) {
          if (typeof message.fileRefId === 'number') chatRefIds.push(message.fileRefId);
        }
      }
      // An unlistable folder counts as unknown contents, not as empty.
      missingHasLeftovers = names === null || names.length > 0 || chatRefIds.length > 0;
    }
    const evaluation = evaluateCatalogLoad({
      loaded: detailed,
      persistedHold: persistedHold !== null,
      missingHasLeftovers,
      rootReliable,
      chatRefsReliable,
    });
    let holdPersisted = true;
    if (evaluation.holdReasons.length > 0) {
      holdPersisted = await setSweepHold(evaluation.holdReasons[0]);
      if (!holdPersisted) {
        reportStorageError(
          'ثبت نگه‌داشت پاک‌سازی خودکار ناموفق بود؛ فایل‌های بدون سابقه تا رفع مشکل حذف نخواهند شد.',
        );
      }
    }
    const effectiveHoldReason: SweepHoldReason | null =
      evaluation.holdReasons[0] ?? (evaluation.holdActive ? (persistedHold?.reason ?? 'unknown') : null);
    sweepHoldReasonRef.current = effectiveHoldReason;
    setSweepHoldReason(effectiveHoldReason);
    catalogSweepSafeRef.current = evaluation.sweepSafe && holdPersisted;
    setCatalogRecoveredWarning(
      detailed.corrupt && detailed.recoveredFromBackup && detailed.primaryPreserved !== false,
    );
    catalogCorruptBlockedRef.current = evaluation.blocked;
    setCatalogCorruptOpen(evaluation.blocked);
    setSweepHoldOpen(evaluation.holdActive && !evaluation.blocked);
    // Availability is reconciled against the configured root only
    // when that root was read reliably; against a fallback root the
    // result would wrongly mark missing files and persist it.
    const files = rootReliable
      ? await reconcileLibraryFiles(detailed.catalog.files)
      : detailed.catalog.files;
    if (isCancelled?.()) return;
    catalogStore.replace(
      { files, nextId: detailed.catalog.nextId },
      { persist: evaluation.persistBootCatalog },
    );
  };

  /** Discard unreferenced stored files after explicit confirmation. */
  const performSweepHoldDiscard = (): void => {
    void (async () => {
      if (isLibraryWorkActive()) return;
      const cleared = await clearSweepHold();
      if (!cleared) {
        reportStorageError('برداشتن نگه‌داشت پاک‌سازی خودکار ناموفق بود؛ فایل‌ها دست‌نخورده ماندند.');
        return;
      }
      sweepHoldReasonRef.current = null;
      setSweepHoldReason(null);
      catalogSweepSafeRef.current = true;
      setSweepHoldOpen(false);
      sweepOrphansIfIdle();
    })();
  };

  /** Discard unreferenced files; incomplete-catalog holds always ask again first. */
  const handleSweepHoldDiscard = (): void => {
    if (isIncompleteCatalogHoldReason(sweepHoldReasonRef.current)) {
      Alert.alert(
        'فهرست کتابخانه کامل نیست',
        'فایل‌هایی که سابقه‌شان فقط در کپی خوانا‌نشده یا متفاوت فهرست است ممکن است در فهرست فعلی دیده نشوند. حذف دائمی می‌تواند این فایل‌ها را برای همیشه پاک کند؛ «بردن به پوشهٔ نگه‌داری» آن‌ها را حذف نمی‌کند.',
        [
          { text: 'انصراف', style: 'cancel' },
          { text: 'حذف دائمی فایل‌ها', style: 'destructive', onPress: performSweepHoldDiscard },
        ],
      );
      return;
    }
    performSweepHoldDiscard();
  };

  /** Move unreferenced stored files to the holding folder by explicit user decision. */
  const handleSweepHoldQuarantine = (): void => {
    void (async () => {
      if (isLibraryWorkActive()) return;
      const report = await quarantineOrphanedStoredFiles(catalogStore.getSnapshot().files, {
        isBusy: isLibraryWorkActive,
      });
      if (report.failed.length > 0 || isLibraryWorkActive()) {
        reportStorageError(
          `همهٔ فایل‌های اضافی جابه‌جا نشدند؛ نگه‌داشت پاک‌سازی خودکار همچنان فعال است.\n\n${report.failed.slice(0, 5).join('\n')}`,
        );
        return;
      }
      const cleared = await clearSweepHold();
      if (!cleared) {
        reportStorageError('برداشتن نگه‌داشت پاک‌سازی خودکار ناموفق بود.');
        return;
      }
      sweepHoldReasonRef.current = null;
      setSweepHoldReason(null);
      catalogSweepSafeRef.current = true;
      setSweepHoldOpen(false);
      if (report.moved.length > 0) {
        Alert.alert(
          'فایل‌های بدون سابقه',
          `${persianDigits(String(report.moved.length))} فایل به پوشهٔ «نگه‌داری» منتقل شد و حذف نشد.`,
        );
      }
      sweepOrphansIfIdle();
    })();
  };

  const reloadLibraryRootSetting = async (): Promise<boolean> => {
    const loadedSettings = await loadAppSettingsDetailed();
    if (libraryUriReadFailed(loadedSettings)) {
      libraryRootReliableRef.current = false;
      return false;
    }
    const uri = loadedSettings.settings.libraryUri;
    updateLibraryUri(uri);
    setLibraryRoot(uri);
    libraryRootReliableRef.current = true;
    return true;
  };

  // Flush and retry pending persistence on app backgrounding, activation and a
  // periodic tick, so changes never depend solely on a future UI edit.
  useEffect(() => {
    setThemeStorageErrorListener(() => reportStorageError(SETTINGS_SAVE_ERROR));
    const retryPendingWrites = (): void => {
      void catalogStore.retryPendingSave();
      void taskSaverRef.current?.retryNow();
      void chatQueueRef.current?.flushNow();
    };
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active' || state === 'background' || state === 'inactive') {
        retryPendingWrites();
      }
    });
    const timer = setInterval(() => {
      prunePreparedBackups();
      const pending =
        catalogStore.isSavePending() ||
        Boolean(taskSaverRef.current?.hasUnsaved()) ||
        Boolean(chatQueueRef.current?.hasPending());
      setUnsavedStoragePending(pending);
      if (catalogStore.isSavePending()) void catalogStore.retryPendingSave();
      if (taskSaverRef.current?.hasUnsaved()) void taskSaverRef.current.flush();
      if (chatQueueRef.current?.hasPending()) void chatQueueRef.current.flush();
    }, 10_000);
    return () => {
      subscription.remove();
      clearInterval(timer);
      setThemeStorageErrorListener(null);
    };
  }, [catalogStore]);

  /** A cancellation token that fires when the given signal aborts. */
  const tokenFromSignal = (signal?: AbortSignal): { cancelled: boolean } => {
    const token = { cancelled: Boolean(signal?.aborted) };
    if (signal && !signal.aborted && typeof signal.addEventListener === 'function') {
      signal.addEventListener('abort', () => {
        token.cancelled = true;
      }, { once: true });
    }
    return token;
  };

  /** Report a boolean save result through the storage banner on failure. */
  const reportFailedSave = (result: Promise<boolean>, message: string): void => {
    void result.then((ok) => {
      if (!ok) reportStorageError(message);
    });
  };

  const persistTasks = (next: TaskStore): boolean => {
    taskStoreRef.current = next;
    setTaskStore(next);
    taskSaverRef.current?.submit(next);
    if (taskPersistenceBlockedRef.current) return false;
    taskMemoryEditedRef.current = true;
    return true;
  };

  /** Retry reading and persistence for a blocked task store. */
  const recoverTaskPersistence = async (forceCurrent: boolean): Promise<boolean> => {
    const loaded = await loadTaskStoreDetailed();
    if (!forceCurrent && loaded.status !== 'ok' && loaded.status !== 'missing') {
      return false;
    }
    const snapshotted = await snapshotTaskStoreRaw('darspack.tasks.v1.beforeRecovery');
    if (!snapshotted) return false;
    if (!forceCurrent && !taskMemoryEditedRef.current) {
      taskStoreRef.current = loaded.store;
      setTaskStore(loaded.store);
    }
    taskPersistenceBlockedRef.current = false;
    setTaskPersistenceBlocked(false);
    taskMemoryEditedRef.current = false;
    taskSaverRef.current?.submit(taskStoreRef.current);
    return (await taskSaverRef.current?.flush()) ?? true;
  };

  const handleRetryTaskPersistence = (): void => {
    void (async () => {
      if (await recoverTaskPersistence(false)) {
        setStorageError((prev) => removeStorageError(prev, TASK_SAVE_ERROR));
        Alert.alert('برنامه‌ها', 'خواندن و ذخیره‌سازی برنامه‌ها دوباره فعال شد.');
        return;
      }
      Alert.alert(
        'برنامه‌ها هنوز خوانده نشدند',
        'فهرست ذخیره‌شدهٔ برنامه‌ها همچنان خوانا نیست و رونویسی نشد. می‌توانید بعداً دوباره تلاش کنید، یا اگر متن‌های خام خراب در قرنطینه نگه‌داری شده‌اند فهرست فعلی حافظه را جایگزین کنید.',
        [
          { text: 'باقی ماندن مسدود', style: 'cancel' },
          {
            text: 'جایگزینی با فهرست فعلی',
            style: 'destructive',
            onPress: () => {
              void recoverTaskPersistence(true).then((ok) => {
                if (!ok) reportStorageError(TASK_SAVE_ERROR);
                else Alert.alert('برنامه‌ها', 'فهرست فعلی روی حافظه ذخیره شد.');
              });
            },
          },
        ],
      );
    })();
  };

  const handleRetryChatPersistence = (): void => {
    void (async () => {
      if (!chatPersistenceBlockedRef.current) return;
      const loaded = await loadAiChatsDetailed();
      if (loaded.status === 'error') {
        Alert.alert('گفتگوها', 'خواندن فهرست گفتگوها همچنان ناموفق است؛ هیچ چیزی روی داده‌های قبلی نوشته نشد.');
        return;
      }
      const byId = new Map<string, AiChat>();
      for (const chat of loaded.chats) {
        if (!deletedChatIdsWhileBlockedRef.current.has(chat.id)) byId.set(chat.id, chat);
      }
      for (const local of aiChatsRef.current) {
        const stored = byId.get(local.id);
        if (!stored || local.updatedAt >= stored.updatedAt || chatEditedWhileBlockedRef.current) {
          byId.set(local.id, local);
        }
      }
      const merged = [...byId.values()].sort((a, b) => b.updatedAt - a.updatedAt);
      aiChatsRef.current = merged;
      setAiChats(merged);
      chatPersistenceBlockedRef.current = false;
      setChatPersistenceBlocked(false);
      chatEditedWhileBlockedRef.current = false;
      deletedChatIdsWhileBlockedRef.current.clear();
      for (const chat of merged) chatQueueRef.current?.upsert(chat);
      const ok = (await chatQueueRef.current?.flushNow()) ?? false;
      if (ok) setStorageError((prev) => removeStorageError(prev, CHAT_SAVE_ERROR));
      else reportStorageError(CHAT_SAVE_ERROR);
      Alert.alert(
        'گفتگوها',
        ok ? 'خواندن و ذخیره‌سازی گفتگوها دوباره فعال شد.' : 'فهرست خوانده شد اما نوشتن روی حافظه هنوز ناموفق است؛ تلاش خودکار ادامه دارد.',
      );
    })();
  };

  // ----- load -----
  useEffect(() => {
    let cancelled = false;
    Promise.all([
      loadCatalogDetailed(),
      loadAppSettingsDetailed(),
      loadHintVotesDetailed(),
      loadTaskStoreDetailed(),
      loadAiSettingsDetailed(),
      loadAiChatsDetailed(),
      loadApiKeyDetailed('openrouter'),
      loadApiKeyDetailed('google'),
    ])
      .then(
        async ([
          detailed,
          appSettings,
          hintVotesLoad,
          taskLoad,
          aiSettingsLoad,
          aiChatsLoad,
          openRouterKeyLoad,
          googleKeyLoad,
        ]) => {
          if (cancelled) return;
          const settings = appSettings.settings;
          setLibraryRoot(settings.libraryUri);
          updateLibraryUri(settings.libraryUri);
          updateDownloadsUri(settings.downloadsUri);
          updateBackupUri(settings.backupUri);
          setDetectEnabled(settings.detectFromContent);
          updateSyncAddress(settings.syncAddress);
          setShowOnboarding(!settings.onboardingDone);
          hintVotesRef.current = hintVotesLoad.votes;
          setHintVotes(hintVotesLoad.votes);
          taskStoreRef.current = taskLoad.store;
          setTaskStore(taskLoad.store);
          setAiSettings(aiSettingsLoad.settings);
          setAiKeyPresent({ openrouter: Boolean(openRouterKeyLoad.key), google: Boolean(googleKeyLoad.key) });

          const bootProblems: string[] = [];
          if (appSettings.readFailed) {
            bootProblems.push('بعضی از تنظیمات برنامه خوانده نشد؛ برای آن‌ها مقدار پیش‌فرض در نظر گرفته شد.');
          }
          if (libraryUriReadFailed(appSettings)) {
            bootProblems.push(
              'مسیر پوشهٔ کتابخانه خوانده نشد؛ تا تلاش دوباره، فهرست کتابخانه ذخیره نمی‌شود و پاک‌سازی خودکار انجام نمی‌شود.',
            );
          }
          if (hintVotesLoad.status === 'read-failed' || hintVotesLoad.corrupt) {
            bootProblems.push('داده‌های یادگیری دسته‌بندی خوانده نشد.');
          }
          if (aiSettingsLoad.readFailed) {
            bootProblems.push('بعضی از تنظیمات دستیار خوانده نشد؛ برای آن‌ها مقدار پیش‌فرض در نظر گرفته شد.');
          }
          if (taskLoad.status === 'read-failed' || taskLoad.status === 'corrupt') {
            taskPersistenceBlockedRef.current = true;
            setTaskPersistenceBlocked(true);
            bootProblems.push(
              'برنامه‌های ذخیره‌شده خوانا نبودند؛ تغییرات جدید برنامه‌ها در حافظه نگه‌داری می‌شوند و با دکمهٔ «بازیابی برنامه‌ها» می‌توانید دوباره تلاش کنید.',
            );
          } else if (taskLoad.recoveredFromBackup || taskLoad.repaired) {
            bootProblems.push(
              'فهرست برنامه‌ها از یک کپی سالم بازیابی یا اصلاح شد؛ نسخهٔ خوانا‌نشده یا خام قبلی در قرنطینه نگه‌داری شد.',
            );
          }
          if (openRouterKeyLoad.readFailed || googleKeyLoad.readFailed) {
            bootProblems.push('خواندن کلید دستیار از حافظهٔ امن ناموفق بود؛ کلید ممکن است همچنان ذخیره شده باشد.');
          }
          if (aiChatsLoad.status === 'error') {
            chatPersistenceBlockedRef.current = true;
            setChatPersistenceBlocked(true);
            bootProblems.push(
              'گفتگوهای ذخیره‌شده خوانده نشدند؛ ذخیره‌سازی گفتگوها در این جلسه متوقف است تا داده‌های قبلی رونویسی نشوند.',
            );
          } else if (aiChatsLoad.status === 'corrupt') {
            bootProblems.push('بعضی گفتگوهای ذخیره‌شده خوانا نبودند و نادیده گرفته شدند.');
          }
          if (detailed.status === 'ok' && detailed.readFailed) {
            bootProblems.push(
              detailed.error ? `خواندن فهرست کتابخانه ناقص بود: ${detailed.error}` : 'خواندن فهرست کتابخانه ناقص بود.',
            );
          }
          if (detailed.status === 'read-failed') {
            bootProblems.push(
              detailed.error ? `فهرست کتابخانه خوانده نشد: ${detailed.error}` : 'فهرست کتابخانه خوانده نشد.',
            );
          }
          if (
            detailed.corrupt &&
            detailed.recoveredFromBackup &&
            (detailed.primaryCorrupt && !detailed.primaryPreserved)
          ) {
            bootProblems.push(
              'یک کپی خوانا‌نشدهٔ فهرست کتابخانه کنار گذاشته نشد و تا بازیابی موفق آن، روی همان کپی نوشته نمی‌شود.',
            );
          }
          if (detailed.repaired) {
            bootProblems.push('بعضی از پرونده‌های فهرست کتابخانه نیاز به اصلاح داشتند و اصلاح شدند؛ هیچ فایلی حذف نشد.');
          }
          if (detailed.slotsDisagree) {
            bootProblems.push('دو کپی فهرست کتابخانه با هم یکسان نیستند؛ پاک‌سازی خودکار فایل‌های اضافی در این جلسه انجام نمی‌شود.');
          }
          if (bootProblems.length > 0) reportStorageError(bootProblems.join('\n'));

          const chats = aiChatsLoad.chats;
          const settledChats = settleDanglingToolCalls(chats);
          aiChatsRef.current = settledChats;
          setAiChats(settledChats);
          if (aiChatsLoad.status !== 'error') {
            settledChats.forEach((chat, index) => {
              if (chat === chats[index]) return;
              void preserveRawChatSnapshot(chat).then((preserved) => {
                if (!preserved) {
                  reportStorageError('نسخهٔ پیش از اصلاح یک گفتگو نگه‌داری نشد؛ جایگزینی خودکار انجام نشد.');
                  return;
                }
                saveChatToStore(chat);
              });
            });
          }
          libraryRootReliableRef.current = !libraryUriReadFailed(appSettings);
          await applyLoadedCatalog(detailed, () => cancelled, {
            rootReliable: libraryRootReliableRef.current,
            chatRefsReliable: aiChatsLoad.status !== 'error',
          });
          if (cancelled) return;
          sweepOrphansIfIdle();
        },
      )
      .catch((error: unknown) => {
        if (cancelled) return;
        const message = error instanceof Error ? error.message : String(error);
        reportStorageError(
          `بارگذاری اطلاعات ذخیره‌شده ناموفق بود؛ برای جلوگیری از رونویسی داده‌های قبلی، ذخیره‌سازی در این جلسه محدود است.\n\n${message.slice(0, 200)}`,
        );
        // A failed load must not let later saves overwrite stores
        // that may still hold the only readable copies.
        catalogCorruptBlockedRef.current = true;
        setCatalogCorruptOpen(true);
        void setSweepHold('unknown');
        taskPersistenceBlockedRef.current = true;
        chatPersistenceBlockedRef.current = true;
        setTaskPersistenceBlocked(true);
        setChatPersistenceBlocked(true);
      })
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

  const todayKey = todayDateKey();
  const plannerBadge = urgentTaskCount(taskStore.tasks, todayKey);

  // ----- import -----
  // Sources are processed by a small worker pool. Per file: copy into
  // the library, then hash (native digest) and sample text for
  // detection concurrently. Cancellation is honored at every phase:
  // streaming copies check the token per chunk, samples check while
  // reading, and native copy/digest waits are raced against the
  // token so cancel responds immediately even mid-operation.
  const addSources = async (sources: PickedSource[]): Promise<ShareImportOutcome<PickedSource>> => {
    if (isMigratingLibrary()) {
      Alert.alert('انتقال کتابخانه', 'انتقال کتابخانه در حال انجام است؛ کمی صبر کنید.');
      return { added: [], notAdded: [...sources], cancelled: false, blocked: true, blockedReason: 'migration' };
    }
    if (sources.length === 0) return { added: [], notAdded: [], cancelled: false, blocked: false };
    if (importingRef.current) {
      return { added: [], notAdded: [...sources], cancelled: false, blocked: true, blockedReason: 'busy' };
    }
    if (catalogCorruptBlockedRef.current) {
      // Importing into the placeholder empty catalog would reuse
      // ids and stored names that may belong to the unread catalog.
      Alert.alert(
        'فهرست کتابخانه',
        'فهرست کتابخانه خوانا نیست و تا حل این مشکل فایلی افزوده نمی‌شود. از گزینه‌های روی صفحه برای تلاش دوباره یا بازیابی فهرست استفاده کنید.',
      );
      return { added: [], notAdded: [...sources], cancelled: false, blocked: true, blockedReason: 'corrupt' };
    }
    const importOperation = acquireLibraryOperation('import');
    if (!importOperation) {
      return { added: [], notAdded: [...sources], cancelled: false, blocked: true, blockedReason: 'busy' };
    }
    importingRef.current = true;
    const token = { cancelled: false };
    importTokenRef.current = token;
    let cancelled = false;
    setImportCancelling(false);
    setBusy('در حال افزودن فایل‌ها…');
    const total = sources.length;
    let doneCount = 0;
    setImportProgress({ done: 0, total, name: sources[0]?.name ?? '' });
    const reservedIds = catalogStore.reserveIds(sources.length).ids;
    const slots: Array<LibraryFile | null> = sources.map(() => null);
    const foundDetections = new Map<number, DetectionResult>();
    // Added files start unclassified (subject null), so the subject
    // list for detection is the catalog's alone — compute it once.
    const detectSubjects = subjectChoices(catalogRef.current.files);
    let failed = 0;
    let firstError: string | null = null;
    // Workers assign firstError from closures; reading it back through
    // a call keeps the outer flow from narrowing it to its null init.
    const readFirstError = (): string | null => firstError;
    let cursor = 0;

    const eraseStored = (storedName: string): void => {
      try {
        const target = new File(libraryDir(), storedName);
        if (target.exists) target.delete();
      } catch {
        // Best-effort cleanup of a cancelled copy.
      }
    };

    const processSource = async (index: number): Promise<void> => {
      const source = sources[index];
      if (!source) return;
      const id = reservedIds[index];
      if (id === undefined) return;
      setImportProgress({ done: doneCount, total, name: source.name });
      // The record carries the picked file's own name as both display
      // and original name; the generated stored name is only the
      // on-disk address of the copy made below.
      const recordName = recordNameFrom(source.name);
      const storedName = storedNameFor(id, recordName);
      try {
        const dest = await raceWithCancellation(copyIntoLibrary(source.uri, storedName, token), token, () =>
          eraseStored(storedName),
        );
        if (token.cancelled) {
          eraseStored(storedName);
          throw new Error(IMPORT_CANCELLED);
        }
        // Hash and text sample read the same file independently;
        // running them together overlaps the native digest pass
        // with the detection reads instead of stacking both waits.
        const [hash, sample] = await Promise.all([
          raceWithCancellation(hashOf(dest), token),
          detectEnabled ? sampleTextFor(dest, recordName, token) : Promise.resolve(''),
        ]);
        if (token.cancelled) {
          eraseStored(storedName);
          throw new Error(IMPORT_CANCELLED);
        }

        // Content detection (suggestion only for subject; chapter /
        // lesson / kind at high confidence are stored right away).
        let detected: DetectionResult | null = null;
        if (detectEnabled) {
          try {
            detected = detectFromText(sample, stemOf(recordName), detectSubjects);
          } catch {
            detected = null;
          }
        }
        const confident = (field: 'chapter' | 'lesson' | 'kind'): boolean =>
          Boolean(
            detected &&
            detected.source !== 'none' &&
            detected[field] !== null &&
            (detected.fieldConfidence[field] ?? 0) >= STORE_CONFIDENCE,
          );
        if (detected && detected.source !== 'none') {
          foundDetections.set(id, detected);
        }

        const slotRecord: LibraryFile = {
          id,
          name: recordName,
          originalName: recordName,
          storedName,
          subject: null,
          chapter: confident('chapter') ? detected?.chapter ?? null : null,
          lesson: confident('lesson') ? detected?.lesson ?? null : null,
          kind: confident('kind') ? detected?.kind ?? null : null,
          size: dest.size,
          hash,
          available: true,
          importedAt: new Date().toISOString(),
        };
        slots[index] = slotRecord;
        catalogStore.appendFiles([slotRecord]);
      } catch (e) {
        if (e instanceof Error && e.message === IMPORT_CANCELLED) {
          // A cancel during hashing or sampling can arrive after the
          // copy finished, before the record was appended.
          eraseStored(storedName);
          cancelled = true;
          return;
        }
        failed += 1;
        if (!firstError) {
          firstError = e instanceof Error ? e.message : String(e);
        }
      } finally {
        doneCount += 1;
        setImportProgress((prev) => (prev ? { ...prev, done: doneCount } : prev));
      }
    };

    const worker = async (): Promise<void> => {
      for (;;) {
        if (token.cancelled) return;
        const index = cursor;
        cursor += 1;
        if (index >= total) return;
        await processSource(index);
      }
    };

    try {
      const workerCount = Math.min(3, total);
      await Promise.all(Array.from({ length: workerCount }, () => worker()));
    } finally {
      importingRef.current = false;
      if (importTokenRef.current === token) importTokenRef.current = null;
      setBusy(null);
      setImportProgress(null);
      setImportCancelling(false);
    }
    sweepOrphansIfIdle();

    const added = slots.filter((slot): slot is LibraryFile => slot !== null);
    if (added.length > 0) {
      if (foundDetections.size > 0) {
        setDetections((prev) => new Map([...prev, ...foundDetections]));
      }
      if (cancelled) {
        // Files that finished before the cancel stay in the library;
        // say so instead of silently landing on the review screen, so
        // the cancel reads as having worked.
        const addedIds = added.map((file) => file.id);
        Alert.alert(
          'افزودن لغو شد',
          `${persianDigits(String(added.length))} فایل کامل افزوده شده بود و در کتابخانه ماند؛ بقیهٔ فایل‌ها افزوده نشدند.`,
          [
            {
              text: 'مشاهده و دسته‌بندی',
              onPress: () => setScreen({ name: 'import', ids: addedIds }),
            },
            { text: 'بعداً', style: 'cancel' },
          ],
        );
      } else {
        setScreen({ name: 'import', ids: added.map((file) => file.id) });
      }
    } else {
      if (cancelled) {
        Alert.alert('افزودن لغو شد', 'هیچ فایلی افزوده نشد.');
      }
    }
    if (failed > 0 && !cancelled) {
      const summary =
        failed === 1
          ? 'یک فایل خوانده نشد و افزوده نشد.'
          : `${persianDigits(String(failed))} فایل خوانده نشد و افزوده نشد.`;
      const firstErrorMessage = readFirstError();
      Alert.alert(
        'افزودن فایل',
        firstErrorMessage ? `${summary}\n\n${firstErrorMessage.slice(0, 200)}` : summary,
      );
    }
    return {
      added: sources.filter((_source, index) => slots[index] !== null),
      notAdded: sources.filter((_source, index) => slots[index] === null),
      cancelled,
      blocked: false,
    };
  };

  /** Queued shares wait while any import, a migration, or the catalog blocker owns the library. */
  const shareImportBlocked = (): boolean =>
    importingRef.current ||
    isMigratingLibrary() ||
    isLibraryFileOperationActive() ||
    catalogCorruptBlockedRef.current;

  /** Retry a blocked queue shortly, up to a bounded number of polls. */
  const scheduleShareRetry = (): void => {
    if (shareRetryTimerRef.current) return;
    if (shareBlockedPollRef.current >= MAX_SHARE_BLOCKED_POLLS) return;
    shareBlockedPollRef.current += 1;
    shareRetryTimerRef.current = setTimeout(() => {
      shareRetryTimerRef.current = null;
      void drainPendingShares();
    }, shareRetryDelayMs(0));
  };

  /** Move held failed shares back to the front of the pending queue for one drain. */
  const moveFailedSharesToPending = (): void => {
    const held = failedSharesRef.current;
    if (held.length === 0) return;
    setFailedSharesList([]);
    const queued = new Set(pendingShareRef.current.map((source) => source.uri));
    const restored = held.filter(
      (source) =>
        !queued.has(source.uri) &&
        !shareInFlightRef.current.has(source.uri) &&
        !isShareConsumed(consumedSharesRef.current, source.uri),
    );
    pendingShareRef.current.unshift(...restored);
  };

  /** Schedule one bounded automatic retry of the held failed shares. */
  const scheduleFailedShareRetry = (): void => {
    if (shareFailedTimerRef.current) return;
    if (!shouldAutoRetryShare(shareAutoRetryRef.current)) return;
    const delay = shareRetryDelayMs(shareAutoRetryRef.current);
    shareFailedTimerRef.current = setTimeout(() => {
      shareFailedTimerRef.current = null;
      shareAutoRetryRef.current += 1;
      moveFailedSharesToPending();
      void drainPendingShares();
    }, delay);
  };

  const retryFailedShares = (): void => {
    if (shareFailedTimerRef.current) {
      clearTimeout(shareFailedTimerRef.current);
      shareFailedTimerRef.current = null;
    }
    shareAutoRetryRef.current = 0;
    shareBlockedPollRef.current = 0;
    moveFailedSharesToPending();
    void drainPendingShares();
  };

  const discardFailedShares = (): void => {
    if (shareFailedTimerRef.current) {
      clearTimeout(shareFailedTimerRef.current);
      shareFailedTimerRef.current = null;
    }
    shareAutoRetryRef.current = 0;
    setFailedSharesList([]);
    if (pendingShareRef.current.length === 0 && shareInFlightRef.current.size === 0) {
      try {
        Sharing.clearSharedPayloads();
      } catch {
        // Clearing is best-effort.
      }
    }
  };

  const drainPendingShares = async (): Promise<void> => {
    if (shareDrainingRef.current) {
      shareDrainRequestedRef.current = true;
      return;
    }
    shareDrainingRef.current = true;
    try {
      for (;;) {
        if (pendingShareRef.current.length === 0) break;
        if (shareImportBlocked()) {
          scheduleShareRetry();
          break;
        }
        const batch = pendingShareRef.current.splice(0, pendingShareRef.current.length);
        for (const source of batch) shareInFlightRef.current.add(source.uri);
        let outcome: ShareImportOutcome<PickedSource> = {
          added: [],
          notAdded: batch,
          cancelled: false,
          blocked: false,
        };
        try {
          outcome = await addSources(batch);
        } catch (e) {
          const message = e instanceof Error ? e.message : String(e);
          reportStorageError(`افزودن فایل‌های به‌اشتراک‌گذاشته‌شده ناموفق بود.\n\n${message.slice(0, 200)}`);
        }
        const { succeeded, remaining } = partitionShareOutcome(batch, outcome.added);
        for (const source of batch) shareInFlightRef.current.delete(source.uri);
        for (const source of succeeded) markShareConsumed(consumedSharesRef.current, source.uri);
        const disposition = shareDrainDisposition(outcome, remaining.length);
        if (disposition === 'blocked') {
          // The import never started; the batch stays queued for the retry.
          pendingShareRef.current.unshift(...batch);
          scheduleShareRetry();
          break;
        }
        // The blocked poll budget resets once a batch actually runs.
        shareBlockedPollRef.current = 0;
        if (disposition === 'cancelled') {
          // A user-cancelled batch is dropped, not queued again; the
          // cancellation already told the user what, if anything,
          // landed. Clearing below covers the dropped payloads.
          if (pendingShareRef.current.length === 0 && failedSharesRef.current.length === 0) {
            try {
              Sharing.clearSharedPayloads();
            } catch {
              // Clearing is best-effort.
            }
          }
          continue;
        }
        if (disposition === 'failed') {
          // Hold the failed sources surfaced (with retry/discard)
          // instead of silently re-queuing them for an unrelated
          // later drain. The shared payloads stay uncleared so the
          // files are not lost; automatic retries are bounded.
          setFailedSharesList(mergeFailedShares(failedSharesRef.current, remaining));
          scheduleFailedShareRetry();
          break;
        }
        // Every queued copy has landed. Clearing earlier could
        // invalidate the URIs of a share that arrived while this
        // batch was copying, so clear only with an empty queue and
        // no held failed shares waiting on those payloads.
        if (pendingShareRef.current.length === 0 && failedSharesRef.current.length === 0) {
          try {
            Sharing.clearSharedPayloads();
          } catch {
            // Clearing is best-effort; consumed URIs dedupe any redelivery.
          }
        }
      }
    } finally {
      shareDrainingRef.current = false;
    }
    if (shareDrainRequestedRef.current) {
      shareDrainRequestedRef.current = false;
      if (pendingShareRef.current.length > 0) void drainPendingShares();
    }
  };

  /** Tell the user a picked import never started because the library is held. */
  const reportBlockedImport = (outcome: ShareImportOutcome<PickedSource>): void => {
    if (outcome.blocked && outcome.blockedReason === 'busy') {
      Alert.alert(
        'افزودن فایل',
        'کتابخانه همین حالا در حال استفاده است (مثلاً دستیار در حال کار است)؛ کمی صبر کنید و دوباره تلاش کنید.',
      );
    }
  };

  const handleAddFiles = (): void => {
    pickFiles()
      .then(async (sources) => {
        if (!sources) return;
        // The picks are only dropped silently when the import never
        // started; say why instead.
        reportBlockedImport(await addSources(sources));
        await drainPendingShares();
      })
      .catch(() => {
        Alert.alert('افزودن فایل', 'انتخاب فایل ناموفق بود؛ دوباره تلاش کنید.');
      });
  };

  const handleAddFolder = (): void => {
    pickFolderFilesDetailed()
      .then(async (picked) => {
        if (picked === null) return undefined;
        const sources = picked.sources;
        if (sources.length === 0) {
          Alert.alert('افزودن پوشه', 'فایلی داخل این پوشه پیدا نشد.');
          return undefined;
        }
        if (picked.truncated) {
          const reasonText =
            picked.reason === 'size'
              ? 'فایل‌های بزرگ‌تر از حجم مجاز یا بیش از مجموع حجم مجاز کنار گذاشته شدند'
              : picked.reason === 'depth'
                ? 'فایل‌های داخل پوشه‌های عمیق‌تر از حد مجاز کنار گذاشته شدند'
                : 'فقط بخشی از فایل‌های پوشه برداشته شد (سقف تعداد فایل)';
          Alert.alert(
            'افزودن پوشه',
            `${persianDigits(String(sources.length))} فایل از پوشه افزوده می‌شود؛ ${reasonText} و در این افزودن نیستند.`,
          );
        }
        reportBlockedImport(await addSources(sources));
        await drainPendingShares();
        return undefined;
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
      if (source) sources.push(source);
    });
    // A URI is consumed only once its copy has succeeded (see the
    // drain loop), so a duplicate delivery while queued or copying
    // is skipped here without losing the file.
    const accepted = acceptShareSources(
      sources,
      pendingShareRef.current,
      shareInFlightRef.current,
      consumedSharesRef.current,
    );
    if (accepted.length === 0) {
      // Nothing new to copy (text payloads or a repeat delivery).
      // Clear the system payloads only when no copy is queued or
      // running and every file source already landed, so clearing
      // can never invalidate a pending source URI.
      const nothingPending =
        pendingShareRef.current.length === 0 &&
        shareInFlightRef.current.size === 0 &&
        failedSharesRef.current.length === 0;
      const allLanded = sources.every((source) => isShareConsumed(consumedSharesRef.current, source.uri));
      if (nothingPending && (sources.length === 0 || allLanded)) {
        try {
          Sharing.clearSharedPayloads();
        } catch {
          // Clearing is best-effort; consumed URIs dedupe any redelivery.
        }
      }
      return;
    }
    void drainPendingShares();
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
      .catch(() => {
        if (!cancelled) {
          reportStorageError('خواندن فایل به‌اشتراک‌گذاشته‌شده ناموفق بود؛ با باز شدن دوبارهٔ برنامه دوباره خوانده می‌شود.');
        }
      });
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
    // Subjects are normalized-unique (desktop subjects table): reuse the
    // known spelling for the same match key instead of duplicating it.
    subject: draft.subject
      ? canonicalSubject(draft.subject, subjectChoices(catalogRef.current.files))
      : null,
    chapter: draft.chapter,
    lesson: draft.lesson,
    kind: draft.kind,
    tags: draft.tags.length > 0 ? draft.tags : undefined,
    note: draft.note.trim() ? draft.note : undefined,
    schoolYear: draft.schoolYear,
  });

  /** Confirmed saves teach the hint store (filename tokens → subject). */
  const learnFromSaves = (saved: LibraryFile[]): void => {
    let next = hintVotesRef.current;
    for (const file of saved) {
      if (!file.subject) continue;
      for (const token of hintTokensFor(file.name)) {
        next = voteHint(next, token, file.subject);
      }
    }
    if (next !== hintVotesRef.current) {
      hintVotesRef.current = next;
      setHintVotes(next);
      reportFailedSave(saveHintVotes(next), SETTINGS_SAVE_ERROR);
    }
  };

  const rejectOverLimitDrafts = (drafts: Iterable<ClassifyValues>): boolean => {
    for (const draft of drafts) {
      const issue = classifyLimitIssue(draft);
      if (issue) {
        Alert.alert('ذخیره نشد', classifyLimitIssueMessage(issue));
        return true;
      }
    }
    return false;
  };

  const handleSaveImport = (drafts: Map<number, ClassifyValues>): void => {
    if (rejectOverLimitDrafts(drafts.values())) return;
    const saved: LibraryFile[] = [];
    catalogStore.mutateFiles((files) =>
      files.map((file) => {
        const draft = drafts.get(file.id);
        if (!draft) return file;
        const applied = applyDraft(file, draft);
        saved.push(applied);
        return applied;
      }),
    );
    learnFromSaves(saved);
    setScreen({ name: 'home' });
  };

  const handleSaveEdit = (id: number, draft: ClassifyValues): void => {
    if (rejectOverLimitDrafts([draft])) return;
    const applied = catalogStore.updateFile(id, (file) => applyDraft(file, draft));
    if (!applied) {
      // The file is gone (deleted while the form was open): refuse
      // the stale save instead of navigating to a missing detail.
      Alert.alert('ذخیره نشد', 'این فایل دیگر نیست؛ ممکن است حذف شده باشد.');
      setScreen({ name: 'home' });
      return;
    }
    learnFromSaves([applied]);
    setScreen({ name: 'detail', id });
  };

  // ----- planner -----
  const handleCreateTask = (values: TaskValues): void => {
    const clean = normalizeTaskValues(values);
    if (!clean.title) return;
    const id = taskStoreRef.current.nextId;
    const task: PlannerTask = {
      id,
      title: clean.title,
      dueDate: clean.dueDate,
      plannedAt: clean.plannedAt,
      done: false,
      createdAt: new Date().toISOString(),
    };
    if (clean.note) task.note = clean.note;
    persistTasks({ tasks: [...taskStoreRef.current.tasks, task], nextId: id + 1 });
    setScreen({ name: 'planner' });
  };

  const handleSaveTask = (id: number, values: TaskValues): void => {
    if (!taskStoreRef.current.tasks.some((task) => task.id === id)) {
      // The task is gone (deleted while the form was open): refuse
      // the stale save instead of silently dropping the edits.
      Alert.alert('ذخیره نشد', 'این وظیفه دیگر نیست؛ ممکن است حذف شده باشد.');
      setScreen({ name: 'planner' });
      return;
    }
    const tasks = taskStoreRef.current.tasks.map((task) =>
      task.id === id ? applyTaskValues(task, values) : task,
    );
    persistTasks({ tasks, nextId: taskStoreRef.current.nextId });
    setScreen({ name: 'planner' });
  };

  const handleToggleTask = (id: number, done: boolean): void => {
    const stamp = new Date().toISOString();
    const tasks = taskStoreRef.current.tasks.map((task) =>
      task.id === id ? withTaskDone(task, done, stamp) : task,
    );
    persistTasks({ tasks, nextId: taskStoreRef.current.nextId });
  };

  const handleDeleteTask = (id: number): void => {
    const tasks = taskStoreRef.current.tasks.filter((task) => task.id !== id);
    persistTasks({ tasks, nextId: taskStoreRef.current.nextId });
    setScreen({ name: 'planner' });
  };

  // ----- trash -----
  // Catalog-first ordering for trash/restore/erase: the record
  // change is committed before the file moves, so an interruption
  // between the two leaves a state startup reconciliation can
  // repair (it moves the file to the folder the record expects),
  // and a failed file operation reverts the record instead of
  // leaving the two halves disagreeing. For erase the record is
  // removed first: a failed file deletion then leaves only an
  // unreferenced copy, which the orphan sweep can remove later,
  // rather than a record pointing at a vanished file.
  const libraryBusyAlert = (title: string): void => {
    Alert.alert(title, 'کتابخانه در حال استفاده است؛ کمی صبر کنید و دوباره تلاش کنید.');
  };

  const handleTrash = (id: number): void => {
    void (async () => {
      const file = findFile(id);
      if (!file || file.deletedAt) return;
      if (isLibraryWorkActive()) {
        libraryBusyAlert('انتقال به سطل زباله');
        return;
      }
      const previousDeletedAt = file.deletedAt ?? null;
      catalogStore.updateFile(id, (entry) => ({ ...entry, deletedAt: new Date().toISOString() }));
      try {
        await moveRecordFile(file, true);
      } catch (e) {
        catalogStore.updateFile(id, (entry) => ({ ...entry, deletedAt: previousDeletedAt }));
        const message = e instanceof Error ? e.message : String(e);
        Alert.alert('انتقال به سطل زباله', `انتقال فایل ناموفق بود؛ فایل سر جایش ماند.\n\n${message.slice(0, 200)}`);
        return;
      }
      setScreen({ name: 'home' });
    })();
  };

  const handleRestore = (id: number): void => {
    void (async () => {
      const file = findFile(id);
      if (!file || !file.deletedAt) return;
      if (isLibraryWorkActive()) {
        libraryBusyAlert('بازگردانی فایل');
        return;
      }
      const previousDeletedAt = file.deletedAt ?? null;
      catalogStore.updateFile(id, (entry) => ({ ...entry, deletedAt: null }));
      try {
        await moveRecordFile(file, false);
      } catch (e) {
        catalogStore.updateFile(id, (entry) => ({ ...entry, deletedAt: previousDeletedAt }));
        const message = e instanceof Error ? e.message : String(e);
        Alert.alert('بازگردانی فایل', `بازگردانی فایل ناموفق بود؛ فایل در سطل زباله ماند.\n\n${message.slice(0, 200)}`);
        return;
      }
    })();
  };

  const handleErase = (id: number): void => {
    void (async () => {
      const file = findFile(id);
      if (!file) return;
      if (isLibraryWorkActive()) {
        libraryBusyAlert('حذف قطعی فایل');
        return;
      }
      catalogStore.mutateFiles((files) => files.filter((entry) => entry.id !== id));
      try {
        await eraseRecordFile(file);
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        Alert.alert(
          'حذف قطعی فایل',
          `پروندهٔ فایل از فهرست حذف شد، اما حذف خود فایل از حافظهٔ گوشی ناموفق بود؛ در پاک‌سازی بعدی برداشته می‌شود.\n\n${message.slice(0, 200)}`,
        );
      }
    })();
  };

  const handleCancelImport = useCallback((): void => {
    if (importTokenRef.current && !importTokenRef.current.cancelled) {
      importTokenRef.current.cancelled = true;
      setImportCancelling(true);
    }
  }, []);

  const handleCancelOperation = (): void => {
    if (operationTokenRef.current) operationTokenRef.current.cancelled = true;
  };

  const handleBulkTrash = useCallback((ids: number[]): void => {
    void (async () => {
      if (isLibraryWorkActive()) {
        libraryBusyAlert('انتقال به سطل زباله');
        return;
      }
      const now = new Date().toISOString();
      const idSet = new Set(ids);
      const targets = catalogRef.current.files.filter((file) => idSet.has(file.id) && !file.deletedAt);
      if (targets.length === 0) return;
      const targetIds = new Set(targets.map((file) => file.id));
      const previous = new Map(targets.map((file) => [file.id, file.deletedAt ?? null]));
      catalogStore.mutateFiles((files) =>
        files.map((entry) => (targetIds.has(entry.id) ? { ...entry, deletedAt: now } : entry)),
      );
      const results = await Promise.allSettled(targets.map((file) => moveRecordFile(file, true)));
      const failedIds = new Set<number>();
      results.forEach((result, index) => {
        const target = targets[index];
        if (result.status === 'rejected' && target) failedIds.add(target.id);
      });
      if (failedIds.size > 0) {
        catalogStore.mutateFiles((files) =>
          files.map((entry) =>
            failedIds.has(entry.id) ? { ...entry, deletedAt: previous.get(entry.id) ?? null } : entry,
          ),
        );
        Alert.alert('انتقال به سطل زباله', 'انتقال بعضی فایل‌ها ناموفق بود؛ آن فایل‌ها سر جایشان ماندند.');
      }
    })();
  }, [catalogStore]);

  const handleBulkApply = (ids: number[], values: BulkApplyValues): void => {
    const idSet = new Set(ids);
    const candidates = subjectChoices(catalogStore.getSnapshot().files);
    const saved: LibraryFile[] = [];
    catalogStore.mutateFiles((files) =>
      files.map((file) => {
        if (!idSet.has(file.id)) return file;
        const next: LibraryFile = { ...file };
        if (values.subject !== undefined) {
          next.subject = values.subject ? canonicalSubject(values.subject, candidates) : null;
        }
        if (values.chapter !== undefined) next.chapter = values.chapter;
        if (values.lesson !== undefined) next.lesson = values.lesson;
        if (values.kind !== undefined) next.kind = values.kind;
        if (values.schoolYear !== undefined) next.schoolYear = values.schoolYear;
        saved.push(next);
        return next;
      }),
    );
    learnFromSaves(saved);
    setScreen({ name: 'home' });
  };

  const handleBulkApplyPerFile = (
    items: Array<{ id: number; values: ClassifyValues }>,
  ): void => {
    if (rejectOverLimitDrafts(items.map((item) => item.values))) return;
    const byId = new Map(items.map((item) => [item.id, item.values]));
    const saved: LibraryFile[] = [];
    catalogStore.mutateFiles((files) =>
      files.map((file) => {
        const draft = byId.get(file.id);
        if (!draft) return file;
        const applied = applyDraft(file, draft);
        saved.push(applied);
        return applied;
      }),
    );
    learnFromSaves(saved);
    setScreen({ name: 'home' });
  };

  const handleRestoreMany = (ids: number[]): void => {
    void (async () => {
      if (isLibraryWorkActive()) {
        libraryBusyAlert('بازگردانی فایل‌ها');
        return;
      }
      const targetIds = trashedFileIds(catalogRef.current.files, ids);
      const idSet = new Set(targetIds);
      const targets = catalogRef.current.files.filter((file) => idSet.has(file.id));
      if (targets.length === 0) return;
      const previous = new Map(targets.map((file) => [file.id, file.deletedAt ?? null]));
      catalogStore.mutateFiles((files) =>
        files.map((entry) => (idSet.has(entry.id) ? { ...entry, deletedAt: null } : entry)),
      );
      const results = await Promise.allSettled(targets.map((file) => moveRecordFile(file, false)));
      const failedIds = new Set<number>();
      results.forEach((result, index) => {
        const target = targets[index];
        if (result.status === 'rejected' && target) failedIds.add(target.id);
      });
      if (failedIds.size > 0) {
        catalogStore.mutateFiles((files) =>
          files.map((entry) =>
            failedIds.has(entry.id) ? { ...entry, deletedAt: previous.get(entry.id) ?? null } : entry,
          ),
        );
        Alert.alert('بازگردانی فایل‌ها', 'بازگردانی بعضی فایل‌ها ناموفق بود؛ آن فایل‌ها در سطل زباله ماندند.');
      }
    })();
  };

  const handleEraseMany = (ids: number[]): void => {
    void (async () => {
      if (isLibraryWorkActive()) {
        libraryBusyAlert('حذف قطعی فایل‌ها');
        return;
      }
      const targetIds = trashedFileIds(catalogRef.current.files, ids);
      const idSet = new Set(targetIds);
      const targets = catalogRef.current.files.filter((file) => idSet.has(file.id));
      if (targets.length === 0) return;
      // Records go first (see handleErase): a failed deletion then
      // leaves an unreferenced copy for the sweep, not a record
      // pointing at a missing file.
      catalogStore.mutateFiles((files) => files.filter((entry) => !idSet.has(entry.id)));
      const results = await Promise.allSettled(
        targets.map(async (file) => {
          await eraseRecordFile(file);
        }),
      );
      const failedCount = results.filter((result) => result.status === 'rejected').length;
      if (failedCount > 0) {
        Alert.alert(
          'حذف قطعی فایل‌ها',
          'پروندهٔ بعضی فایل‌ها از فهرست حذف شد، اما حذف خودشان از حافظهٔ گوشی ناموفق بود؛ در پاک‌سازی بعدی برداشته می‌شوند.',
        );
      }
    })();
  };

  const handleEraseAllTrash = (): void => {
    handleEraseMany(catalogRef.current.files.filter((f) => f.deletedAt).map((f) => f.id));
  };

  const handleRevalidate = useCallback((): void => {
    catalogStore.mutateFiles((files) =>
      files.map((file) => ({
        ...file,
        available: recordExists(file),
      })),
    );
  }, [catalogStore]);

  // ----- file actions from the detail screen -----
  const handleShareFile = async (file: LibraryFile): Promise<void> => {
    await shareRecordFile(file);
  };

  /** Queue a one-message notice sheet; dismissing shows the next one. */
  const showNotice = (title: string, message: string, detail?: string): void => {
    noticeIdRef.current += 1;
    const id = noticeIdRef.current;
    setNoticeQueue((queue) => [...queue, { id, title, message, detail }]);
  };

  const dismissNotice = useCallback((): void => setNoticeQueue((queue) => queue.slice(1)), []);

  const currentNotice: NoticeRequest | null = noticeQueue[0] ?? null;

  const answerDownloadsConfirm = useCallback((allowed: boolean): void => {
    answerHeadPrompt(downloadsConfirmQueueRef.current, allowed);
    pumpDownloadsConfirmQueue();
  }, []);
  const confirmDownloadsFolder = useCallback((): void => answerDownloadsConfirm(true), [answerDownloadsConfirm]);
  const declineDownloadsFolder = useCallback((): void => answerDownloadsConfirm(false), [answerDownloadsConfirm]);

  /** One-time explanation before the system folder picker opens. */
  const confirmPickDownloadsFolder = (chatId: string | null = null): Promise<boolean> =>
    new Promise((resolve) => {
      enqueuePrompt(downloadsConfirmQueueRef.current, { chatId, resolve });
      pumpDownloadsConfirmQueue();
    });

  /** One-time explanation before the system folder picker opens for backups. */
  const confirmPickBackupFolder = (): Promise<boolean> =>
    new Promise((resolve) => {
      Alert.alert(
        'ذخیرهٔ پشتیبان روی گوشی',
        'پوشه‌ای را انتخاب کنید؛ فایل پشتیبان (ZIP) از این به بعد مستقیم آنجا ذخیره می‌شود و لازم نیست آن را جایی به اشتراک بگذاری.',
        [
          { text: 'لغو', style: 'cancel', onPress: () => resolve(false) },
          { text: 'انتخاب پوشه', onPress: () => resolve(true) },
        ],
      );
    });

  /**
   * Whether a folder-write failure looks like lost access to the
   * picked folder (as opposed to a full disk, a cancelled export
   * or a corrupt source). Only access-like failures forget the
   * remembered folder; other failures keep it for the next try.
   */
  const isAccessLikeError = (e: unknown): boolean => {
    const message = e instanceof Error ? e.message : String(e);
    return /access|permission|SecurityException|not found|No such|provider|grant/i.test(message);
  };

  const handleSaveToDownloads = async (file: LibraryFile, signal?: AbortSignal): Promise<void> => {
    assertNotAborted(signal);
    if (!file.available) {
      throw new Error('فایل روی گوشی پیدا نشد.');
    }
    let uri = downloadsUriRef.current;
    if (!uri) {
      // Prefer finding Downloads ourselves; the picker is the fallback
      // because Android 11+ disables "Use this folder" on its root.
      const found = await findDownloadsDirectory();
      if (found) {
        uri = found.uri;
        updateDownloadsUri(uri);
        if (!(await saveDownloadsUri(uri))) reportStorageError(SETTINGS_SAVE_ERROR);
        showNotice(
          'پوشهٔ ذخیره',
          `پوشهٔ دانلودها پیدا شد. فایل\u200cها از این به بعد در پوشهٔ ${ltr('DarsPack')} داخل دانلودها ذخیره می\u200cشوند و آنجا در برنامهٔ فایل\u200cها پیدا می\u200cشوند.`,
        );
      } else {
        if (!(await confirmPickDownloadsFolder())) return;
        const dir = await pickDownloadsDirectory();
        if (!dir) return;
        const target = await ensureDarsPackDownloadsDirectory(dir.uri);
        uri = target.uri;
        updateDownloadsUri(uri);
        if (!(await saveDownloadsUri(uri))) reportStorageError(SETTINGS_SAVE_ERROR);
        showNotice(
          'پوشهٔ ذخیره',
          `فایل\u200cها از این به بعد در پوشهٔ ${ltr('DarsPack')} داخل دانلودها ذخیره می\u200cشوند. می\u200cتوانی آن را از برنامهٔ فایل\u200cها پیدا کنی.`,
        );
      }
    } else if (!isDarsPackDownloadsUri(uri)) {
      // Migrate a folder URI saved by an older build into its DarsPack subfolder.
      const target = await ensureDarsPackDownloadsDirectory(uri);
      uri = target.uri;
      updateDownloadsUri(uri);
      if (!(await saveDownloadsUri(uri))) reportStorageError(SETTINGS_SAVE_ERROR);
    }
    assertNotAborted(signal);
    try {
      const dest = await saveRecordToDirectory(file, uri);
      showNotice(
        'ذخیره در دانلودها',
        `فایل در پوشهٔ ${ltr('DarsPack')} داخل دانلودها ذخیره شد:`,
        dest.name,
      );
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      if (isAccessLikeError(e)) {
        // The picked folder appears to have lost access; forget it
        // so the next tap asks for the folder again.
        updateDownloadsUri(null);
        if (!(await saveDownloadsUri(null))) reportStorageError(SETTINGS_SAVE_ERROR);
        throw new Error(
          `ذخیره در دانلودها ناموفق بود؛ پوشهٔ انتخاب‌شده در دسترس نیست و دفعهٔ بعد دوباره انتخابش می‌کنی.\n\n${message.slice(0, 200)}`,
        );
      }
      throw new Error(`ذخیره در دانلودها ناموفق بود.\n\n${message.slice(0, 200)}`);
    }
  };

  // ----- settings: detection, library directory, backup -----
  const handleDetectChange = (enabled: boolean): void => {
    setDetectEnabled(enabled);
    reportFailedSave(saveDetectFromContent(enabled), SETTINGS_SAVE_ERROR);
  };

  const handleChangeLibraryDirectory = (): void => {
    if (!libraryRootReliableRef.current) {
      Alert.alert('پوشهٔ کتابخانه خوانده نشد', 'مسیر پوشهٔ کتابخانهٔ فعلی قابل خواندن نیست؛ برای جلوگیری از انتقال از پوشهٔ اشتباه، انتقال متوقف شد. در حال تلاش دوباره برای خواندن تنظیمات…');
      void reloadLibraryRootSetting();
      return;
    }
    if (isLibraryWorkActive()) {
      libraryBusyAlert('تغییر پوشهٔ کتابخانه');
      return;
    }
    Directory.pickDirectoryAsync()
      .then(async (dir) => {
        if (!dir) return;
        const uri = dir.uri;
        setLibraryBusy('در حال انتقال کتابخانه…');
        try {
          if (isLibraryWorkActive()) {
            throw new Error('کتابخانه در حال استفاده است؛ انتقال انجام نشد.');
          }
          await migrateLibrary(catalogRef.current.files, uri, {
            persistNewRoot: async () => {
              const ok = await saveLibraryUri(uri);
              if (!ok) throw new Error('ذخیرهٔ پوشهٔ کتابخانه ناموفق بود.');
              updateLibraryUri(uri);
              libraryRootReliableRef.current = true;
            },
          });
          handleRevalidate();
          Alert.alert('پوشهٔ کتابخانه', 'کتابخانه به پوشهٔ انتخابی منتقل شد.');
        } catch (e) {
          const message = e instanceof Error ? e.message : String(e);
          Alert.alert('تغییر پوشهٔ کتابخانه', `انتقال ناموفق بود و کتابخانه سر جای خودش ماند.\n\n${message.slice(0, 200)}`);
        } finally {
          setLibraryBusy(null);
        }
      })
      .catch(() => {
        Alert.alert('تغییر پوشهٔ کتابخانه', 'انتخاب پوشه ناموفق بود؛ دوباره تلاش کنید.');
      });
  };

  const handleResetLibraryDirectory = (): void => {
    if (!libraryRootReliableRef.current) {
      Alert.alert('پوشهٔ کتابخانه خوانده نشد', 'مسیر پوشهٔ کتابخانهٔ فعلی قابل خواندن نیست؛ برای جلوگیری از انتقال از پوشهٔ اشتباه، انتقال متوقف شد. در حال تلاش دوباره برای خواندن تنظیمات…');
      void reloadLibraryRootSetting();
      return;
    }
    if (isLibraryWorkActive()) {
      libraryBusyAlert('بازگشت به فضای داخلی');
      return;
    }
    setLibraryBusy('در حال انتقال کتابخانه…');
    migrateLibrary(catalogRef.current.files, null, {
      persistNewRoot: async () => {
        const ok = await saveLibraryUri(null);
        if (!ok) throw new Error('ذخیرهٔ پوشهٔ کتابخانه ناموفق بود.');
        updateLibraryUri(null);
        libraryRootReliableRef.current = true;
      },
    })
      .then(async () => {
        handleRevalidate();
        Alert.alert('پوشهٔ کتابخانه', 'کتابخانه به فضای داخلی برنامه برگشت.');
      })
      .catch((e: unknown) => {
        const message = e instanceof Error ? e.message : String(e);
        Alert.alert('بازگشت به فضای داخلی', `انتقال ناموفق بود.\n\n${message.slice(0, 200)}`);
      })
      .finally(() => setLibraryBusy(null));
  };

  /** Backup export core shared by the settings button and the AI tool. */
  const runExportBackup = async (token?: { cancelled: boolean }): Promise<{
    fileName: string;
    included: number;
    missing: number;
    taskCount: number;
  }> => {
    const catalog = catalogRef.current;
    const taskCount = taskStoreRef.current.tasks.length;
    const includedEstimate = catalog.files.filter((file) => recordExists(file)).length;
    if (includedEstimate === 0 && taskCount === 0) throw new Error('فایلی برای پشتیبان‌گیری پیدا نشد.');
    let uri = backupUriRef.current;
    if (!uri) {
      if (!(await confirmPickBackupFolder())) throw new Error('انتخاب پوشهٔ پشتیبان لغو شد.');
      const dir = await pickDownloadsDirectory();
      if (!dir) throw new Error('انتخاب پوشهٔ پشتیبان لغو شد.');
      uri = dir.uri;
      updateBackupUri(uri);
      if (!(await saveBackupUri(uri))) reportStorageError(SETTINGS_SAVE_ERROR);
    }
    try {
      const result = await exportBackupToDirectory(uri, catalog, taskStoreRef.current, { token });
      return { fileName: result.file.name, included: result.included, missing: result.missing, taskCount };
    } catch (e) {
      if (e instanceof Error && e.message === IMPORT_CANCELLED) throw e;
      const message = e instanceof Error ? e.message : String(e);
      if (isAccessLikeError(e)) {
        // The picked folder appears to have lost access; forget it
        // so the next export asks for the folder again.
        updateBackupUri(null);
        if (!(await saveBackupUri(null))) reportStorageError(SETTINGS_SAVE_ERROR);
        throw new Error(
          `ذخیرهٔ پشتیبان ناموفق بود؛ پوشهٔ انتخاب‌شده در دسترس نیست و دفعهٔ بعد دوباره انتخابش می‌کنی.\n\n${message.slice(0, 200)}`,
        );
      }
      throw new Error(`ذخیرهٔ پشتیبان ناموفق بود.\n\n${message.slice(0, 200)}`);
    }
  };

  const handleExportBackup = (): void => {
    if (isLibraryWorkActive()) {
      libraryBusyAlert('ساخت پشتیبان');
      return;
    }
    const exportOperation = acquireLibraryOperation('backup-export');
    if (!exportOperation) {
      libraryBusyAlert('ساخت پشتیبان');
      return;
    }
    setLibraryBusy('در حال ساخت پشتیبان…');
    const token = { cancelled: false };
    operationTokenRef.current = token;
    setBusyCancellable(true);
    runExportBackup(token)
      .then(({ fileName, included, missing, taskCount }) => {
        const includedParts = [
          included > 0 ? `${persianDigits(String(included))} فایل` : null,
          taskCount > 0 ? `${persianDigits(String(taskCount))} برنامه` : null,
        ].filter(Boolean);
        const includedText = includedParts.join(' و ');
        Alert.alert(
          'پشتیبان ساخته شد',
          missing > 0
            ? `پشتیبان «${ltrRun(fileName)}» در پوشهٔ انتخاب‌شده ذخیره شد؛ ${includedText} در آن است و ${persianDigits(String(missing))} فایل روی گوشی پیدا نشد و در پشتیبان نیست.`
            : includedText
              ? `پشتیبان «${ltrRun(fileName)}» در پوشهٔ انتخاب‌شده ذخیره شد؛ ${includedText} در آن است.`
              : `پشتیبان «${ltrRun(fileName)}» در پوشهٔ انتخاب‌شده ذخیره شد.`,
        );
      })
      .catch((e: unknown) => {
        const message = e instanceof Error ? e.message : String(e);
        if (message !== IMPORT_CANCELLED && !message.includes('لغو شد')) {
          Alert.alert('ساخت پشتیبان', `ساخت پشتیبان ناموفق بود.\n\n${message.slice(0, 200)}`);
        }
      })
      .finally(() => {
        releaseLibraryOperation(exportOperation);
        if (operationTokenRef.current === token) operationTokenRef.current = null;
        setBusyCancellable(false);
        setLibraryBusy(null);
      });
  };

  /** Restore core shared by the settings button and the AI tools. */
  const applyBackupRestore = async (
    opened: OpenBackup,
    token: { cancelled: boolean },
  ): Promise<{
    restored: number;
    failed: number;
    restoredTasks: number;
    cancelled: boolean;
    tasksPersistenceBlocked: boolean;
  }> => {
    const entryNames = new Set(opened.entries.map((entry) => entry.name));
    const restored: LibraryFile[] = [];
    let failed = opened.missing + opened.droppedRecords + opened.droppedTasks;
    let cancelled = false;
    for (const record of opened.catalog.files) {
      if (token.cancelled) {
        cancelled = true;
        break;
      }
      const oldStoredName = record.storedName ?? `${record.id}-file`;
      if (!entryNames.has(`files/${oldStoredName}`)) continue; // already counted in missing
      const newId = catalogStore.reserveId();
      const storedName = storedNameFor(newId, originalNameOfRecord(record));
      try {
        const dest = await restoreBackupEntryToStored(
          opened,
          oldStoredName,
          storedName,
          Boolean(record.deletedAt),
          token,
        );
        const expectedHash = record.hash?.trim() ? record.hash.trim().toLowerCase() : null;
        const digest = await hashOf(dest);
        if (
          (expectedHash && (!digest || digest.toLowerCase() !== expectedHash)) ||
          (!expectedHash && record.size > 0 && dest.size !== record.size)
        ) {
          removeStoredCopy(storedName, Boolean(record.deletedAt));
          failed += 1;
          continue;
        }
        const restoredRecord = {
          ...record,
          id: newId,
          storedName,
          size: dest.size,
          hash: expectedHash ?? (digest ? digest.toLowerCase() : null),
          available: true,
        };
        restored.push(restoredRecord);
        catalogStore.appendFiles([restoredRecord]);
      } catch {
        if (token.cancelled) {
          cancelled = true;
          break;
        }
        failed += 1;
      }
    }
    // Tasks travel as one JSON entry; merge them atomically (fresh
    // ids, existing tasks kept) once the files are done.
    let restoredTasks = 0;
    if (!cancelled && opened.tasks && opened.tasks.tasks.length > 0) {
      let taskNextId = taskStoreRef.current.nextId;
      const incoming = opened.tasks.tasks.map((task: PlannerTask) => {
        const withId: PlannerTask = { ...task, id: taskNextId };
        taskNextId += 1;
        return withId;
      });
      restoredTasks = incoming.length;
      persistTasks({
        tasks: [...taskStoreRef.current.tasks, ...incoming],
        nextId: taskNextId,
      });
    }
    sweepOrphansIfIdle();
    return {
      restored: restored.length,
      failed,
      restoredTasks,
      cancelled,
      tasksPersistenceBlocked: taskPersistenceBlockedRef.current,
    };
  };

  const handleRestoreBackup = (): void => {
    pickBackupFile()
      .then(async (picked) => {
        if (!picked) return;
        if (isLibraryWorkActive()) {
          libraryBusyAlert('بازیابی پشتیبان');
          return;
        }
        const restoreOperation = acquireLibraryOperation('backup-restore');
        if (!restoreOperation) {
          libraryBusyAlert('بازیابی پشتیبان');
          return;
        }
        setLibraryBusy('در حال بازیابی پشتیبان…');
        const token = { cancelled: false };
        operationTokenRef.current = token;
        setBusyCancellable(true);
        let openedBackup: OpenBackup | null = null;
        try {
          const pickedFile = new File(picked.uri);
          if (pickedFile.size > 512 * 1024 * 1024) {
            throw new Error('فایل پشتیبان بزرگ‌تر از حد مجاز (۵۱۲ مگابایت) است.');
          }
          const opened = await openBackup(await openFileRangeReader(pickedFile), { token });
          openedBackup = opened;
          const { restored, failed, restoredTasks, cancelled, tasksPersistenceBlocked } = await applyBackupRestore(opened, token);
          const taskSuffix =
            restoredTasks > 0
              ? `\n${persianDigits(String(restoredTasks))} برنامه هم بازیابی شد.`
              : '';
          const taskBlockedNote = tasksPersistenceBlocked
            ? '\n\nذخیرهٔ برنامه‌ها همچنان مسدود است؛ برنامه‌های بازیابی‌شده تا رفع انسداد فقط در حافظهٔ این جلسه هستند.'
            : '';
          Alert.alert(
            'بازیابی پشتیبان',
            (cancelled
              ? `بازیابی لغو شد؛ ${persianDigits(String(restored))} فایل تا اینجا بازیابی شده است.${taskSuffix}`
              : failed > 0
                ? `${persianDigits(String(restored))} فایل بازیابی شد؛ ${persianDigits(String(failed))} فایل ناقص یا خراب بود و جا ماند.${taskSuffix}`
                : `${persianDigits(String(restored))} فایل با موفقیت بازیابی شد.${taskSuffix}`) + taskBlockedNote,
          );
        } catch (e) {
          const message = e instanceof Error ? e.message : String(e);
          Alert.alert('بازیابی پشتیبان', `بازیابی ناموفق بود.\n\n${message.slice(0, 200)}`);
        } finally {
          openedBackup?.close?.();
          releaseLibraryOperation(restoreOperation);
          if (operationTokenRef.current === token) operationTokenRef.current = null;
          setBusyCancellable(false);
          setLibraryBusy(null);
        }
      })
      .catch(() => {
        Alert.alert('بازیابی پشتیبان', 'انتخاب فایل پشتیبان ناموفق بود؛ دوباره تلاش کنید.');
      });
  };

  // ----- catalog recovery (the corrupt-catalog blocker) -----

  /** Re-read both catalog slots; unblocks only on a clean load. */
  const retryCatalogLoad = (): void => {
    void (async () => {
      if (!libraryRootReliableRef.current) await reloadLibraryRootSetting();
      const detailed = await loadCatalogDetailed();
      await applyLoadedCatalog(detailed);
      if (catalogCorruptBlockedRef.current) {
        reportStorageError(
          'خواندن فهرست کتابخانه دوباره ناموفق بود؛ فایل‌های کتابخانه دست‌نخورده ماندند. می‌توانید بازیابی از پشتیبان یا شروع تازه را انتخاب کنید.',
        );
        return;
      }
      sweepOrphansIfIdle();
      void drainPendingShares();
    })();
  };

  /**
   * Smallest safe next id after discarding an unreadable catalog:
   * past every numeric stored-file prefix still on disk and past
   * every file id referenced by a saved chat, so new imports can
   * neither overwrite a leftover stored copy nor be mistaken for
   * a chat attachment of the old library.
   */
  const catalogFloorNextId = (): number => {
    let floor = 1;
    const consider = (id: number): void => {
      if (Number.isFinite(id) && Math.trunc(id) >= floor) floor = Math.trunc(id) + 1;
    };
    // Folder names floor ids only when the configured root was
    // read reliably; against a fallback root they say nothing
    // about the real leftovers.
    if (libraryRootReliableRef.current) {
      for (const dir of [libraryDir(), trashDir()]) {
        try {
          for (const item of dir.list()) {
            const match = /^(\d+)-/.exec(item.name);
            if (match) consider(Number(match[1]));
          }
        } catch {
          // An unlistable folder contributes no floor; the chat scan
          // below still protects referenced ids.
        }
      }
    }
    for (const chat of aiChatsRef.current) {
      for (const message of chat.messages) {
        if (typeof message.fileRefId === 'number') consider(message.fileRefId);
      }
    }
    return floor;
  };

  /** Explicit fresh start: empty catalog, stored files untouched. */
  const handleFreshStartCatalog = (): void => {
    void (async () => {
      if (!libraryRootReliableRef.current) {
        const rootOk = await reloadLibraryRootSetting();
        if (!rootOk) {
          Alert.alert(
            'پوشهٔ کتابخانه خوانده نشد',
            'مسیر پوشهٔ کتابخانه قابل خواندن نیست؛ شروع تازه در این حالت انجام نمی‌شود تا فهرست تازه به پوشهٔ داخلی یا پوشهٔ دیگری وابسته نشود. ابتدا مسیر را بازیابی کنید.',
          );
          return;
        }
      }
      // The persisted hold is what stops the next launch from sweeping
      // the stored files this fresh catalog no longer references. Without
      // it durably stored, start nothing: an empty catalog plus leftover
      // files would look sweepable.
      const held = await setSweepHold('fresh-start');
      if (!held) {
        reportStorageError(
          'ثبت نگه‌داشت پاک‌سازی ناموفق بود؛ شروع تازه انجام نشد و فهرست دست‌نخورده ماند.',
        );
        return;
      }
      const floor = catalogFloorNextId();
      clearCatalogWriteProtection();
      catalogSweepSafeRef.current = false;
      catalogCorruptBlockedRef.current = false;
      setCatalogCorruptOpen(false);
      setCatalogRecoveredWarning(false);
      catalogStore.replace({ files: [], nextId: floor });
      // Persist even when the replacement changed nothing in memory:
      // otherwise the next launch finds no catalog at all again.
      void saveCatalog(catalogStore.getSnapshot()).catch(() => {
        reportStorageError(CATALOG_SAVE_ERROR);
      });
      sweepHoldReasonRef.current = 'fresh-start';
      setSweepHoldReason('fresh-start');
      setSweepHoldOpen(true);
      Alert.alert(
        'شروع تازه',
        'فهرست کتابخانه از ابتدا ساخته شد. فایل‌های روی گوشی دست‌نخورده ماندند و شمارهٔ فایل‌های جدید از ادامهٔ شماره‌های قبلی شروع می‌شود؛ فایل‌های قدیمی در فهرست تازه نمایش داده نمی‌شوند.',
      );
    })();
  };

  /**
   * Restore a ZIP backup as the way out of the blocked state.
   * Records accumulate in memory while saves are still blocked;
   * the catalog is unblocked and persisted only after the restore
   * finishes, and no orphan sweep runs (the restored catalog may
   * be older than the unread one).
   */
  const handleRestoreBackupForCatalog = (): void => {
    pickBackupFile()
      .then(async (picked) => {
        if (!picked) return;
        const restoreOperation = acquireLibraryOperation('backup-restore');
        if (!restoreOperation) {
          libraryBusyAlert('بازیابی پشتیبان');
          return;
        }
        setLibraryBusy('در حال بازیابی پشتیبان…');
        const token = { cancelled: false };
        operationTokenRef.current = token;
        setBusyCancellable(true);
        try {
          const pickedFile = new File(picked.uri);
          if (pickedFile.size > 512 * 1024 * 1024) {
            throw new Error('فایل پشتیبان بزرگ‌تر از حد مجاز (۵۱۲ مگابایت) است.');
          }
          const opened = await openBackup(await openFileRangeReader(pickedFile), { token });
          let restoreSummary;
          try {
            restoreSummary = await applyBackupRestore(opened, token);
          } finally {
            opened.close?.();
          }
          const { restored, failed, restoredTasks, cancelled, tasksPersistenceBlocked } = restoreSummary;
          const taskSuffix =
            (restoredTasks > 0
              ? `\n${persianDigits(String(restoredTasks))} برنامه هم بازیابی شد.`
              : '') +
            (tasksPersistenceBlocked
              ? '\nتوجه: ذخیرهٔ برنامه‌ها هنوز مسدود است و برنامه‌ها فقط در حافظهٔ این جلسه مانده‌اند.'
              : '');
          // A cancelled or partially failed restore must not replace
          // the blocked catalog: both stored slots stay untouched
          // until the restore completes cleanly, or the user
          // explicitly accepts the restored/failed counts.
          const outcome = decideBlockerRestoreOutcome({ cancelled, failed });
          // The hold must be durably stored before the blocked catalog is
          // replaced: it is what keeps the next launch from sweeping files
          // the restored catalog does not reference. Returns false (and
          // keeps everything blocked) when the hold cannot be stored.
          const unblockAndPersist = async (): Promise<boolean> => {
            const held = await setSweepHold('blocker-restore');
            if (!held) {
              reportStorageError(
                'ثبت نگه‌داشت پاک‌سازی ناموفق بود؛ فهرست همچنان مسدود ماند و چیزی جایگزین نشد.',
              );
              return false;
            }
            clearCatalogWriteProtection();
            catalogSweepSafeRef.current = false;
            catalogCorruptBlockedRef.current = false;
            setCatalogCorruptOpen(false);
            setCatalogRecoveredWarning(false);
            sweepHoldReasonRef.current = 'blocker-restore';
            setSweepHoldReason('blocker-restore');
            setSweepHoldOpen(true);
            void saveCatalog(catalogRef.current).catch(() => {
              reportStorageError(CATALOG_SAVE_ERROR);
            });
            void drainPendingShares();
            return true;
          };
          if (outcome === 'unblock') {
            if (await unblockAndPersist()) {
              Alert.alert(
                'بازیابی پشتیبان',
                `${persianDigits(String(restored))} فایل با موفقیت بازیابی شد. فهرست کتابخانه از این پشتیبان ساخته شد.${taskSuffix}`,
              );
            }
          } else if (outcome === 'confirm-unblock') {
            Alert.alert(
              'بازیابی پشتیبان ناقص بود',
              `${persianDigits(String(restored))} فایل بازیابی شد؛ ${persianDigits(String(failed))} فایل ناقص یا خراب بود و جا ماند.${taskSuffix}\n\nاگر با همین فهرست ناقص ادامه دهید، فهرست ذخیره‌شده جایگزین می‌شود.`,
              [
                {
                  text: 'باقی ماندن مسدود',
                  style: 'cancel',
                },
                {
                  text: 'ادامه با همین فهرست',
                  onPress: () => {
                    void unblockAndPersist();
                  },
                },
              ],
            );
          } else {
            Alert.alert(
              'بازیابی پشتیبان',
              `بازیابی لغو شد؛ ${persianDigits(String(restored))} فایل تا اینجا بازیابی شده است. فهرست ذخیره‌شده تغییر نکرد و می‌توانید دوباره تلاش کنید.${taskSuffix}`,
            );
          }
        } catch (e) {
          const message = e instanceof Error ? e.message : String(e);
          Alert.alert('بازیابی پشتیبان', `بازیابی ناموفق بود.\n\n${message.slice(0, 200)}`);
        } finally {
          releaseLibraryOperation(restoreOperation);
          if (operationTokenRef.current === token) operationTokenRef.current = null;
          setBusyCancellable(false);
          setLibraryBusy(null);
        }
      })
      .catch(() => {
        Alert.alert('بازیابی پشتیبان', 'انتخاب فایل پشتیبان ناموفق بود؛ دوباره تلاش کنید.');
      });
  };

  // ----- LAN sync with the desktop app -----
  const syncFailureReason = (e: unknown, fallback: string): string =>
    e instanceof SyncError ? syncErrorFa(e.code) : fallback;

  /** Fill in missing content hashes from the stored copies (persisted). */
  const backfillLocalHashes = async (token?: { cancelled: boolean }): Promise<void> => {
    const digests = new Map<number, string>();
    for (const file of catalogStore.getSnapshot().files) {
      if (token?.cancelled) break;
      if (file.hash?.trim() || !recordExists(file)) continue;
      const digest = await hashOf(storedFileFor(file));
      if (digest) digests.set(file.id, digest.toLowerCase());
    }
    if (digests.size === 0) return;
    catalogStore.mutateFiles((files) =>
      files.map((file) => {
        const digest = digests.get(file.id);
        return digest ? { ...file, hash: digest } : file;
      }),
    );
  };

  const handleSyncConnect = async (
    baseUrl: string,
    pin: string,
    token?: { cancelled: boolean },
    signal?: AbortSignal,
  ): Promise<SyncPlan> => {
    await backfillLocalHashes(token);
    const remote = await fetchManifest(baseUrl, pin, signal ? { signal } : undefined);
    return planSync(catalogRef.current.files, remote);
  };

  const handleCancelSync = (): void => {
    if (syncTokenRef.current) syncTokenRef.current.cancelled = true;
    cancelLibraryOperation('sync');
    syncAbortRef.current?.abort();
  };

  const handleExecuteSync = async (
    selection: SyncSelection,
    onProgress: (progress: SyncProgress) => void,
    externalSignal?: AbortSignal,
  ): Promise<SyncResult> => {
    if (isMigratingLibrary()) {
      throw new Error('انتقال کتابخانه در حال انجام است؛ کمی صبر کنید.');
    }
    // An assistant run already holds the operation registry while it
    // executes this tool under that hold, so a second acquisition would
    // always fail. Only a run-supplied signal qualifies: a manual sync
    // started while the assistant is busy still has no signal and is
    // refused by the acquire below.
    const reuseAiHold =
      externalSignal !== undefined && activeLibraryOperationKind() === 'ai';
    const syncOperation = reuseAiHold ? null : acquireLibraryOperation('sync');
    if (!reuseAiHold && !syncOperation) {
      throw new Error('کار دیگری روی کتابخانه در حال انجام است؛ هم‌زمان‌سازی شروع نشد.');
    }
    const token = { cancelled: false };
    const controller = new AbortController();
    syncTokenRef.current = token;
    syncAbortRef.current = controller;
    const signal = controller.signal;
    const onExternalAbort = (): void => {
      token.cancelled = true;
      controller.abort();
    };
    if (externalSignal) {
      if (externalSignal.aborted) onExternalAbort();
      else if (typeof externalSignal.addEventListener === 'function') {
        externalSignal.addEventListener('abort', onExternalAbort, { once: true });
      }
    }
    const result: SyncResult = {
      downloaded: 0,
      uploaded: 0,
      metaLocal: 0,
      metaRemote: 0,
      failed: [],
      cancelled: false,
    };
    const remoteMetaEntries = selection.metadata.filter((m) => !fillIsEmpty(m.toRemote));
    const localMetaEntries = selection.metadata.filter((m) => !fillIsEmpty(m.toLocal));
    const total =
      selection.downloads.length +
      selection.uploads.length +
      remoteMetaEntries.length +
      localMetaEntries.length;
    let done = 0;
    const report = (label: string, currentName: string | null): void =>
      onProgress({ label, done, total, currentName });
    const wasCancelled = (e: unknown): boolean =>
      token.cancelled || (e instanceof Error && e.name === 'AbortError');

    try {
      // Downloads: verify the content hash before the record exists.
      const localHashes = new Set<string>();
      for (const file of catalogStore.getSnapshot().files) {
        const hash = normalizeHash(file.hash);
        if (hash) localHashes.add(hash);
      }
      for (const candidate of selection.downloads) {
        if (token.cancelled) {
          result.cancelled = true;
          break;
        }
        report('در حال دریافت از رایانه…', candidate.name);
        const candidateHash = normalizeHash(candidate.sha256);
        if (candidateHash && localHashes.has(candidateHash)) {
          result.failed.push({
            name: candidate.name,
            reason: 'این فایل پس از برنامه‌ریزی همگام‌سازی در کتابخانه هست یا از آن حذف شده است.',
          });
          done += 1;
          continue;
        }
        const id = catalogStore.reserveId();
        try {
          // The record keeps the manifest's name for this file as both
          // display and original name; the stored name stays internal.
          const recordName = recordNameFrom(candidate.remote.name);
          const storedName = storedNameFor(id, recordName);
          // A known size must arrive exactly (0 included); an unknown one
          // is capped while the body is read instead of left unbounded.
          const downloadGuard = downloadWriteGuardFor(candidate);
          const writer = await openStoredFileWriter(
            storedName,
            false,
            token,
            downloadGuard.expectedBytes !== undefined
              ? { expectedBytes: downloadGuard.expectedBytes }
              : undefined,
          );
          let dest: File;
          try {
            await downloadRemoteFileToSink(
              selection.baseUrl,
              selection.pin,
              candidate.remoteId,
              (chunk) => writer.write(chunk),
              { signal, maxBytes: downloadGuard.maxBytes },
            );
            dest = await writer.finish();
          } catch (e) {
            await writer.abort();
            throw e;
          }
          if (token.cancelled) {
            removeStoredCopy(storedName, false);
            result.cancelled = true;
            break;
          }
          const digest = await hashOf(dest);
          if (!digest || digest.toLowerCase() !== candidate.sha256) {
            removeStoredCopy(storedName, false);
            result.failed.push({
              name: candidate.name,
              reason: 'شناسهٔ محتوای فایل دریافتی با شناسهٔ روی رایانه نمی‌خواند.',
            });
            done += 1;
            continue;
          }
          const remote = candidate.remote;
          const record: LibraryFile = {
            id,
            name: recordName,
            originalName: recordName,
            storedName,
            subject: remote.subject,
            chapter: remote.chapter,
            lesson: remote.lesson,
            kind: remote.kind,
            schoolYear: remote.schoolYear,
            note: remote.note || undefined,
            tags: remote.tags.length > 0 ? [...remote.tags] : undefined,
            size: dest.size,
            hash: candidate.sha256,
            available: true,
            importedAt: remote.importedAt ?? new Date().toISOString(),
          };
          catalogStore.appendFiles([record]);
          if (candidateHash) localHashes.add(candidateHash);
          result.downloaded += 1;
        } catch (e) {
          if (wasCancelled(e)) {
            result.cancelled = true;
            break;
          }
          result.failed.push({ name: candidate.name, reason: syncFailureReason(e, 'دریافت فایل ناموفق بود.') });
        }
        done += 1;
      }

      // Uploads: streamed from the stored copies, raw bytes + metadata.
      if (!result.cancelled) {
        const filesById = new Map(catalogStore.getSnapshot().files.map((f) => [f.id, f]));
        for (const candidate of selection.uploads) {
          if (token.cancelled) {
            result.cancelled = true;
            break;
          }
          report('در حال ارسال به رایانه…', candidate.name);
          try {
            const file = filesById.get(candidate.localId);
            if (!file || file.deletedAt) {
              result.failed.push({ name: candidate.name, reason: 'فایل در کتابخانه پیدا نشد یا پس از برنامه‌ریزی حذف شده است.' });
            } else if (normalizeHash(file.hash) !== normalizeHash(candidate.sha256)) {
              result.failed.push({ name: candidate.name, reason: 'شناسهٔ محتوای فایل با برنامهٔ همگام‌سازی نمی‌خواند یا پس از برنامه‌ریزی تغییر کرده است.' });
            } else if (!recordExists(file)) {
              result.failed.push({ name: candidate.name, reason: 'فایل روی گوشی پیدا نشد.' });
            } else {
              // The chunk source reports the actual on-disk size and
              // streams the stored copy; neither the record size nor a
              // whole-file buffer is trusted for the upload.
              const source = await storedFileChunkSource(file, token);
              if (!source) {
                result.failed.push({ name: candidate.name, reason: 'فایل روی گوشی پیدا نشد.' });
              } else if (source.size > MAX_SYNC_UPLOAD_BYTES) {
                result.failed.push({ name: candidate.name, reason: syncErrorFa('too-large') });
              } else {
                await uploadLocalFileFromSource(
                  selection.baseUrl,
                  selection.pin,
                  {
                    // A new desktop row needs a name; the imported
                    // original travels, the local display rename does not.
                    name: originalNameOfRecord(file),
                    sha256: candidate.sha256,
                    meta: metaValuesOfFile(file),
                  },
                  source,
                  { signal },
                );
                result.uploaded += 1;
              }
            }
          } catch (e) {
            if (wasCancelled(e)) {
              result.cancelled = true;
              break;
            }
            result.failed.push({ name: candidate.name, reason: syncFailureReason(e, 'ارسال فایل ناموفق بود.') });
          }
          done += 1;
        }
      }

      // Metadata towards the desktop: full local record per hash; the
      // server re-derives the blanks.
      if (!result.cancelled) {
        for (const entry of remoteMetaEntries) {
          if (token.cancelled) {
            result.cancelled = true;
            break;
          }
          report('در حال تکمیل اطلاعات روی رایانه…', entry.name);
          try {
            const stillHere = catalogRef.current.files.some(
              (file) => !file.deletedAt && normalizeHash(file.hash) === normalizeHash(entry.sha256) && normalizeHash(entry.sha256) !== '',
            );
            if (!stillHere) {
              result.failed.push({
                name: entry.name,
                reason: 'فایل پس از برنامه‌ریزی همگام‌سازی در کتابخانه پیدا نشد.',
              });
            } else {
              const applied = await postSyncMeta(selection.baseUrl, selection.pin, entry.remotePayload, {
                signal,
              });
              if (applied.applied.length > 0) result.metaRemote += 1;
            }
          } catch (e) {
            if (wasCancelled(e)) {
              result.cancelled = true;
              break;
            }
            result.failed.push({ name: entry.name, reason: syncFailureReason(e, 'تکمیل اطلاعات ناموفق بود.') });
          }
          done += 1;
        }
      }

      // Metadata towards this device: fill blanks locally, per file.
      if (!result.cancelled) {
        for (const entry of localMetaEntries) {
          if (token.cancelled) {
            result.cancelled = true;
            break;
          }
          report('در حال تکمیل اطلاعات روی این گوشی…', entry.name);
          let changed = false;
          catalogStore.mutateFiles((files) => {
            let entryChanged = false;
            const mapped = files.map((file) => {
              if (file.deletedAt || file.hash?.trim().toLowerCase() !== entry.sha256) return file;
              const filled = applyMetaFillLocal(file, entry.toLocal);
              if (filled !== file) entryChanged = true;
              return filled;
            });
            changed = entryChanged;
            return entryChanged ? mapped : files;
          });
          if (changed) result.metaLocal += 1;
          done += 1;
        }
      }
    } finally {
      if (externalSignal && typeof externalSignal.removeEventListener === 'function') {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
      if (syncTokenRef.current === token) syncTokenRef.current = null;
      if (syncAbortRef.current === controller) syncAbortRef.current = null;
      releaseLibraryOperation(syncOperation);
    }
    sweepOrphansIfIdle();
    return result;
  };

  // ----- AI assistant (دستیار هوشمند) -----
  /** Persist one chat; a chat that is no longer in memory is never re-saved. */
  const saveChatToStore = (chat: AiChat): void => {
    if (!aiChatsRef.current.some((c) => c.id === chat.id)) return;
    if (chatPersistenceBlockedRef.current) {
      chatEditedWhileBlockedRef.current = true;
      deletedChatIdsWhileBlockedRef.current.delete(chat.id);
    }
    chatQueueRef.current?.upsert(chat);
  };

  const createAiChat = (): void => {
    const now = Date.now();
    const chat: AiChat = {
      id: newAiId('chat'),
      title: 'گفتگوی تازه',
      createdAt: now,
      updatedAt: now,
      tier: null,
      messages: [],
    };
    aiChatsRef.current = [chat, ...aiChatsRef.current];
    setAiChats(aiChatsRef.current);
    saveChatToStore(chat);
    setCurrentAiChatId(chat.id);
    setScreen({ name: 'aiChat', id: chat.id });
  };

  const appendAiMessages = (chatId: string, incoming: readonly AiChatMessage[]): void => {
    const existing = aiChatsRef.current.find((c) => c.id === chatId);
    if (!existing) return;
    // Raw file bytes (filePart) are transient to the live run; the
    // persisted history keeps only the fileRefId reference.
    const clean = incoming.map((msg) => {
      if (!msg.filePart) return msg;
      const { filePart: _dropped, ...rest } = msg;
      return rest;
    });
    const combined = [...existing.messages, ...clean];
    const firstUser = combined.find((m) => m.role === 'user');
    const title =
      existing.title === 'گفتگوی تازه' && firstUser?.content ? autoTitle(firstUser.content) : existing.title;
    const updatedChat: AiChat = {
      ...existing,
      title,
      messages: trimMessagesToTurnBoundary(combined, MAX_MESSAGES_PER_CHAT),
      updatedAt: Date.now(),
    };
    const next = aiChatsRef.current.map((c) => (c.id === chatId ? updatedChat : c));
    aiChatsRef.current = next;
    setAiChats(next);
    saveChatToStore(updatedChat);
  };

  const patchAiChat = (chatId: string, patch: Partial<AiChat>): void => {
    const existing = aiChatsRef.current.find((c) => c.id === chatId);
    if (!existing) return;
    const updatedChat: AiChat = { ...existing, ...patch, updatedAt: Date.now() };
    const next = aiChatsRef.current.map((c) => (c.id === chatId ? updatedChat : c));
    aiChatsRef.current = next;
    setAiChats(next);
    saveChatToStore(updatedChat);
  };

  const handleDeleteAiChat = (id: string): void => {
    stopAiRun(id);
    clearPendingSyncForChat(id);
    prunePreparedBackups(id);
    aiRunsRef.current.delete(id);
    aiChatUiStateRef.current.delete(id);
    aiChatBoundRef.current.delete(id);
    discardAiStreaming(id);
    setAiRunningByChat((prev) => ({ ...prev, [id]: false }));
    setAiStreamingByChat((prev) => ({ ...prev, [id]: '' }));
    setAiLiveByChat((prev) => ({ ...prev, [id]: [] }));
    if (aiNotice?.chatId === id) setAiNotice(null);
    aiChatsRef.current = aiChatsRef.current.filter((c) => c.id !== id);
    setAiChats(aiChatsRef.current);
    if (chatPersistenceBlockedRef.current) {
      chatEditedWhileBlockedRef.current = true;
      deletedChatIdsWhileBlockedRef.current.add(id);
    }
    chatQueueRef.current?.remove(id);
  };

  /** Navigation-free AI import: copy + hash, records start unclassified. */
  const importSourcesForAi = async (
    sources: readonly PickedSource[],
    signal?: AbortSignal,
  ): Promise<LibraryFile[]> => {
    if (isMigratingLibrary()) throw new Error('انتقال کتابخانه در حال انجام است؛ کمی صبر کنید.');
    if (importingRef.current) throw new Error('یک افزودن دیگر در حال انجام است؛ کمی صبر کنید.');
    assertNotAborted(signal);
    importingRef.current = true;
    setBusy('در حال افزودن فایل‌ها با دستیار…');
    const token = tokenFromSignal(signal);
    const imported: LibraryFile[] = [];
    try {
      for (const source of sources) {
        assertNotAborted(signal);
        const id = catalogStore.reserveId();
        const recordName = recordNameFrom(source.name);
        const storedName = storedNameFor(id, recordName);
        try {
          const dest = await copyIntoLibrary(source.uri, storedName, token);
          const hash = await hashOf(dest);
          assertNotAborted(signal);
          // Extensionless picker names (e.g. «image:1000027361») gain
          // their real extension from the file's magic bytes, so the
          // library record carries a usable name and MIME type.
          const displayName = recordName;
          let named = displayName;
          if (!extensionOf(displayName)) {
            try {
              const head = await readFileBytes(dest, 16);
              const sniffed = sniffMimeType(head);
              if (sniffed) named = ensureExtension(displayName, extensionForMime(sniffed));
            } catch {
              // Sniffing is best-effort; the copy above already succeeded.
            }
          }
          const importedRecord: LibraryFile = {
            id,
            name: named,
            originalName: named,
            storedName,
            subject: null,
            chapter: null,
            lesson: null,
            kind: null,
            size: dest.size,
            hash: hash?.toLowerCase() ?? null,
            available: true,
            importedAt: new Date().toISOString(),
          };
          imported.push(importedRecord);
          catalogStore.appendFiles([importedRecord]);
        } catch (copyError) {
          try {
            const target = new File(libraryDir(), storedName);
            if (target.exists) target.delete();
          } catch {
            // Best-effort cleanup of the failed copy.
          }
          if (signal?.aborted || token.cancelled) throw copyError;
        }
      }
      return imported;
    } finally {
      importingRef.current = false;
      setBusy(null);
      sweepOrphansIfIdle();
    }
  };

  /** App-level sync PIN prompt: resolves when the PIN card is answered. */
  const requestAiPin = (address: string, chatId: string | null = null): Promise<string | null> =>
    new Promise((resolve) => {
      aiPinQueueRef.current.push({ chatId, address, resolve });
      pumpAiPinQueue();
    });

  const answerAiPin = (pin: string | null): void => {
    const head = aiPinQueueRef.current.shift();
    setAiPinOpen(false);
    setAiPinAddress(null);
    head?.resolve(pin ? validPin(pin) : null);
    pumpAiPinQueue();
  };

  const answerAiConfirm = (allowed: boolean): void => {
    const head = aiConfirmQueueRef.current.shift();
    setPendingAiConfirm(null);
    head?.resolve(allowed);
    pumpAiConfirmQueue();
  };

  const stopAiRun = (chatId: string): void => {
    flushAiStreaming(chatId);
    cancelLibraryOperation('ai');
    aiRunsRef.current.get(chatId)?.controller.abort();
    dropQueuedAiPromptsForChat(chatId);
    clearPendingSyncForChat(chatId);
  };

  /**
   * Start one assistant turn for a chat. Runs at App level: the user
   * can leave the chat screen (or browse the library) and the loop
   * keeps going; confirmations and the sync PIN appear as App-level
   * overlays, and a finished run noticed elsewhere leaves a notice
   * bar. Attachments are imported first and listed in the user
   * message so the model knows their ids.
   */
  const startAiRun = async (
    chatId: string,
    text: string,
    attachments: readonly PickedSource[],
  ): Promise<void> => {
    if (aiRunsRef.current.has(chatId)) throw new Error('دستیار برای این گفتگو در حال انجام است.');
    const aiOperation: LibraryOperationHandle | null = acquireLibraryOperation('ai');
    if (!aiOperation) {
      throw new Error('کار دیگری روی کتابخانه در حال انجام است؛ دستیار شروع نشد.');
    }
    const controller = new AbortController();
    aiRunsRef.current.set(chatId, { controller });
    discardAiStreaming(chatId);
    setAiRunningByChat((prev) => ({ ...prev, [chatId]: true }));
    setAiStreamingByChat((prev) => ({ ...prev, [chatId]: '' }));
    setAiLiveByChat((prev) => ({ ...prev, [chatId]: [] }));
    setAiNotice((prev) => (prev?.chatId === chatId ? null : prev));
    let provider: AiProviderId;
    let model: string;
    let apiKey: string;
    let history: AiChatMessage[];
    let tier: AiAccessTier;
    try {
      provider = aiSettings.provider;
      const resolvedModel =
        provider === 'openrouter' ? aiSettings.openrouterModel : aiSettings.googleModel;
      if (!resolvedModel) throw new Error('مدلی انتخاب نشده است. از تنظیمات، مدل را انتخاب کنید.');
      model = resolvedModel;
      const loadedKey = await loadApiKey(provider);
      if (!loadedKey) throw new Error('کلید API وارد نشده است. از تنظیمات کلید ارائه‌دهنده را وارد کنید.');
      apiKey = loadedKey;

      assertNotAborted(controller.signal);
      let importedNote = '';
      if (attachments.length > 0) {
        const imported = await importSourcesForAi(attachments, controller.signal);
        if (imported.length === 0) {
          throw new Error('هیچ‌کدام از فایل‌های پیوست‌شده به کتابخانه افزوده نشدند.');
        }
        importedNote = `فایل‌های پیوست‌شده که به کتابخانه افزوده شدند: ${imported
          .map((f) => `${delimitedFileNameForModel(f.name)} (شناسهٔ ${f.id})`)
          .join('، ')}`;
      }
      assertNotAborted(controller.signal);
      const content = [text, importedNote].filter(Boolean).join('\n\n');
      if (!content.trim()) throw new Error('پیام خالی است.');
      const chatNow = aiChatsRef.current.find((c) => c.id === chatId);
      if (!chatNow) throw new Error('گفتگو پیدا نشد.');
      appendAiMessages(chatId, [
        { id: newAiId('msg'), role: 'user', content, ts: Date.now() },
      ]);
      // Title generation runs beside the conversation using the
      // dedicated (usually small/fast) model when configured.
      if (aiSettings.titleModel) {
        const before = aiChatsRef.current.find((c) => c.id === chatId);
        const titleAtStart = before?.title;
        const userCountAtStart = before?.messages.filter((m) => m.role === 'user').length ?? 0;
        if (before && userCountAtStart === 1) {
          const titleChatId = chatId;
          const titleProvider = aiSettings.titleProvider;
          const titleModel = aiSettings.titleModel;
          void (async () => {
            try {
              const key = await loadApiKey(titleProvider);
              if (!key) return;
              if (controller.signal.aborted) return;
              const title = await generateChatTitle({
                provider: titleProvider,
                model: titleModel,
                apiKey: key,
                text: content,
                signal: controller.signal,
              });
              if (!title) return;
              const current = aiChatsRef.current.find((c) => c.id === titleChatId);
              if (!current) return;
              if (current.title !== titleAtStart) return;
              if (current.messages.filter((m) => m.role === 'user').length !== userCountAtStart) return;
              patchAiChat(titleChatId, { title });
            } catch {
              // Keep the fallback title already applied by appendAiMessages.
            }
          })();
        }
      }
      history = aiChatsRef.current.find((c) => c.id === chatId)?.messages ?? [];
      tier = chatNow.tier ?? aiSettings.defaultTier;
    } catch (e) {
      releaseLibraryOperation(aiOperation);
      aiRunsRef.current.delete(chatId);
      discardAiStreaming(chatId);
      setAiRunningByChat((prev) => ({ ...prev, [chatId]: false }));
      setAiLiveByChat((prev) => ({ ...prev, [chatId]: [] }));
      setAiStreamingByChat((prev) => ({ ...prev, [chatId]: '' }));
      dropQueuedAiPromptsForChat(chatId);
      // A stop during setup (attachment import, key load) is the
      // user's own cancel, not a send failure to report or undo.
      if (controller.signal.aborted) return;
      throw e;
    }

    const ctxOf = () => buildAiToolContext(chatId);
    let stopReason: string = 'done';
    try {
      const result = await runAgentTurn(history, {
        provider,
        model,
        apiKey,
        tier,
        getTier: () =>
          aiChatsRef.current.find((c) => c.id === chatId)?.tier ?? aiSettingsRef.current.defaultTier,
        signal: controller.signal,
        executeTool: (call, signal) => createLibraryToolExecutor(ctxOf())(call, signal),
        resolveFilePart: async (fileId) => {
          const file = catalogRef.current.files.find((f) => f.id === fileId);
          if (!file) return null;
          try {
            return await ctxOf().readStoredFilePart(file, controller.signal);
          } catch {
            return null;
          }
        },
        authorize: (call) =>
          new Promise<boolean>((resolve) => {
            let lines: string[] | null = null;
            try {
              lines = describeToolAction(ctxOf(), call);
            } catch {
              lines = null;
            }
            const currentChat = aiChatsRef.current.find((c) => c.id === chatId);
            const currentTier = currentChat?.tier ?? aiSettingsRef.current.defaultTier;
            const providerLabel = provider === 'openrouter' ? 'OpenRouter' : 'Google AI';
            const contextLines = [
              currentChat?.title ? cleanSingleLineField(currentChat.title, 120) : null,
              `${providerLabel} · ${cleanSingleLineField(model, 120)} · ${TIER_META[currentTier].label}`,
            ].filter((line): line is string => Boolean(line));
            const egressParts: string[] = [];
            if (provider === 'openrouter') egressParts.push(OPENROUTER_ROUTING_NOTICE_FA);
            if (aiSettingsRef.current.titleModel) egressParts.push(TITLE_MODEL_NOTICE_FA);
            aiConfirmQueueRef.current.push({
              chatId,
              call,
              lines,
              contextLines,
              riskLabel: tierRiskLabel(currentTier),
              egressNotice: egressParts.length > 0 ? egressParts.join(' ') : null,
              resolve,
            });
            pumpAiConfirmQueue();
          }),
        onTextDelta: (delta) => {
          aiStreamBufferRef.current.set(chatId, (aiStreamBufferRef.current.get(chatId) ?? '') + delta);
          scheduleAiStreamingFlush(chatId);
        },
        onEvent: (event: AgentEvent) => {
          flushAiStreaming(chatId);
          if (event.type === 'tool-start') {
            setAiLiveByChat((prev) => ({
              ...prev,
              [chatId]: [
                ...(prev[chatId] ?? []).filter((t) => t.id !== event.call.id),
                { id: event.call.id, name: event.call.name, status: 'running' as const },
              ],
            }));
          } else if (event.type === 'tool-done') {
            setAiLiveByChat((prev) => {
              const list = prev[chatId] ?? [];
              if (event.ok) return { ...prev, [chatId]: list.filter((t) => t.id !== event.call.id) };
              return {
                ...prev,
                [chatId]: list.map((t) => (t.id === event.call.id ? { ...t, status: 'error' as const } : t)),
              };
            });
          } else {
            setAiLiveByChat((prev) => ({
              ...prev,
              [chatId]: (prev[chatId] ?? []).filter((t) => t.id !== event.call.id),
            }));
          }
        },
        onAppend: (msg) => {
          flushAiStreaming(chatId);
          appendAiMessages(chatId, [msg]);
          if (msg.role === 'assistant') {
            setAiStreamingByChat((prev) => ({ ...prev, [chatId]: '' }));
          }
        },
      });
      stopReason = result.stopReason;
    } catch (e) {
      flushAiStreaming(chatId);
      const message = e instanceof Error ? e.message : String(e);
      appendAiMessages(chatId, [
        {
          id: newAiId('msg'),
          role: 'assistant',
          content: `ارسال پیام ناموفق بود.\n\n${message}`,
          ts: Date.now(),
        },
      ]);
      stopReason = 'error';
    } finally {
      releaseLibraryOperation(aiOperation);
      flushAiStreaming(chatId);
      discardAiStreaming(chatId);
      if (stopReason === 'cancelled' || stopReason === 'error') clearPendingSyncForChat(chatId);
      aiRunsRef.current.delete(chatId);
      setAiRunningByChat((prev) => ({ ...prev, [chatId]: false }));
      setAiLiveByChat((prev) => ({ ...prev, [chatId]: [] }));
      setAiStreamingByChat((prev) => ({ ...prev, [chatId]: '' }));
      dropQueuedAiPromptsForChat(chatId);
      const stillThere = aiChatsRef.current.some((c) => c.id === chatId);
      const viewing = screenRef.current.name === 'aiChat' && screenRef.current.id === chatId;
      if (stillThere && !viewing && stopReason !== 'cancelled') {
        setAiNotice({ chatId });
      }
    }
  };

  const buildAiToolContext = (chatId: string): AiToolContext => ({
    getFiles: () => catalogRef.current.files,
    findFile: (id) => catalogRef.current.files.find((f) => f.id === id),
    updateFileMetadata: (id, draft) => {
      const applied = catalogStore.updateFile(id, (file) => applyDraft(file, draft)) as LibraryFile;
      if (applied) learnFromSaves([applied]);
      return applied;
    },
    bulkUpdate: (ids, values) => {
      const idSet = new Set(ids);
      const candidates = subjectChoices(catalogStore.getSnapshot().files);
      let count = 0;
      catalogStore.mutateFiles((files) => {
        let mappedChanged = false;
        const mapped = files.map((file) => {
          if (!idSet.has(file.id)) return file;
          const next: LibraryFile = { ...file };
          if (values.subject !== undefined) {
            next.subject = values.subject ? canonicalSubject(values.subject, candidates) : null;
          }
          if (values.chapter !== undefined) next.chapter = values.chapter;
          if (values.lesson !== undefined) next.lesson = values.lesson;
          if (values.kind !== undefined) next.kind = values.kind;
          if (values.schoolYear !== undefined) next.schoolYear = values.schoolYear;
          count += 1;
          mappedChanged = true;
          return next;
        });
        return mappedChanged ? mapped : files;
      });
      return count;
    },
    trashFile: async (id, signal) => {
      assertNotAborted(signal);
      const file = catalogStore.getSnapshot().files.find((f) => f.id === id);
      if (!file || file.deletedAt) return;
      catalogStore.updateFile(id, (f) => ({ ...f, deletedAt: new Date().toISOString() }));
      try {
        await moveRecordFile(file, true);
      } catch (e) {
        catalogStore.updateFile(id, (f) => ({ ...f, deletedAt: file.deletedAt ?? null }));
        throw e;
      }
    },
    restoreFile: async (id, signal) => {
      assertNotAborted(signal);
      const file = catalogStore.getSnapshot().files.find((f) => f.id === id);
      if (!file || !file.deletedAt) return;
      catalogStore.updateFile(id, (f) => ({ ...f, deletedAt: null }));
      try {
        await moveRecordFile(file, false);
      } catch (e) {
        catalogStore.updateFile(id, (f) => ({ ...f, deletedAt: file.deletedAt ?? null }));
        throw e;
      }
    },
    eraseFile: async (id, signal) => {
      assertNotAborted(signal);
      const file = catalogStore.getSnapshot().files.find((f) => f.id === id);
      if (!file) return;
      catalogStore.mutateFiles((files) => files.filter((f) => f.id !== id));
      await eraseRecordFile(file);
    },
    eraseAllTrash: async (signal) => {
      assertNotAborted(signal);
      const targets = catalogRef.current.files.filter((f) => f.deletedAt);
      if (targets.length === 0) return 0;
      const targetIds = new Set(targets.map((file) => file.id));
      catalogStore.mutateFiles((files) => files.filter((f) => !targetIds.has(f.id)));
      const results = await Promise.allSettled(
        targets.map(async (file) => {
          await eraseRecordFile(file);
          return file.id;
        }),
      );
      const succeeded = results.filter((result) => result.status === 'fulfilled').length;
      if (succeeded < targets.length) {
        throw new Error('حذف قطعی بعضی فایل‌های سطل زباله ناموفق بود.');
      }
      return succeeded;
    },
    importSources: (sources, signal) => importSourcesForAi(sources, signal),
    openFile: async (file, signal) => {
      assertNotAborted(signal);
      await openRecordFile(file);
    },
    shareFile: async (file, signal) => {
      assertNotAborted(signal);
      await shareRecordFile(file);
    },
    saveToDownloads: (file, signal) => handleSaveToDownloads(file, signal),
    setDetectFromContent: handleDetectChange,
    setTheme: (patch) => {
      if (patch.family) setFamily(patch.family);
      if (patch.followSystem !== undefined) setFollowSystem(patch.followSystem);
      if (patch.dark !== undefined) {
        // A manual light/dark choice must leave follow-system mode;
        // otherwise the OS theme keeps overriding the applied scheme.
        if (patch.followSystem !== true) setFollowSystem(false);
        setScheme(patch.dark ? 'dark' : 'light');
      }
    },
    exportBackup: (signal) => runExportBackup(tokenFromSignal(signal)),
    prepareBackupRestore: async (signal) => {
      assertNotAborted(signal);
      const token = tokenFromSignal(signal);
      const picked = await pickBackupFile();
      assertNotAborted(signal);
      if (!picked) throw new Error('انتخاب فایل پشتیبان لغو شد.');
      const pickedFile = new File(picked.uri);
      if (pickedFile.size > 512 * 1024 * 1024) {
        throw new Error('فایل پشتیبان بزرگ‌تر از حد مجاز (۵۱۲ مگابایت) است.');
      }
      const opened = await openBackup(await openFileRangeReader(pickedFile), { token });
      assertNotAborted(signal);
      const backupId = newAiId('backup');
      // Replace only this chat's earlier prepared backup; other
      // chats' prepared backups stay usable. A failed prepare above
      // created no entry, so there is nothing to clean up for them.
      prunePreparedBackups();
      pendingBackupRef.current.forEach((entry, id) => {
        if (entry.chatId === chatId) {
          pendingBackupRef.current.delete(id);
          disposePreparedBackup(entry);
        }
      });
      pendingBackupRef.current.set(backupId, { opened, chatId, expiresAt: Date.now() + AI_BACKUP_TTL_MS });
      // Bound the held backups: close and expire the oldest entries first.
      while (pendingBackupRef.current.size > 4) {
        const oldest = pendingBackupRef.current.keys().next().value;
        if (oldest === undefined) break;
        const evicted = pendingBackupRef.current.get(oldest);
        pendingBackupRef.current.delete(oldest);
        if (evicted) disposePreparedBackup(evicted);
      }
      return {
        backupId,
        files: opened.catalog.files.length,
        withData: opened.catalog.files.length - opened.missing,
        missing: opened.missing,
        trashed: opened.catalog.files.filter((f) => f.deletedAt).length,
        sampleNames: opened.catalog.files.slice(0, 10).map((f) => f.name),
      };
    },
    executeBackupRestore: async (backupId, signal) => {
      const entry = pendingBackupRef.current.get(backupId);
      if (!entry || entry.expiresAt <= Date.now()) {
        if (entry) {
          pendingBackupRef.current.delete(backupId);
          disposePreparedBackup(entry);
        }
        throw new Error('پشتیبان آماده‌شده پیدا نشد یا منقضی شده؛ prepare_backup_restore را دوباره صدا بزنید.');
      }
      assertNotAborted(signal);
      // Close the range-reader handle and release the prepared slot in
      // either outcome: an aborted restore leaves partial appends that a
      // blind retry would duplicate, so a retry always re-prepares.
      try {
        return await applyBackupRestore(entry.opened, tokenFromSignal(signal));
      } finally {
        pendingBackupRef.current.delete(backupId);
        disposePreparedBackup(entry);
      }
    },
    describeBackupRestore: (backupId) => {
      prunePreparedBackups();
      const entry = pendingBackupRef.current.get(backupId);
      if (!entry) return null;
      const opened = entry.opened;
      const lines = [
        `${persianDigits(String(opened.catalog.files.length))} رکورد در پشتیبان`,
        `${persianDigits(String(opened.missing))} فایل ناقص یا گمشده`,
        ...opened.catalog.files
          .slice(0, 10)
          .map((f) => `«${ltrRun(cleanSingleLineField(f.name, 240))}»`),
      ];
      if (opened.catalog.files.length > 10) {
        lines.push(
          `و ${persianDigits(String(opened.catalog.files.length - 10))} رکورد دیگر`,
        );
      }
      return lines;
    },
    prepareSync: async (address, signal) => {
      assertNotAborted(signal);
      // A supplied address must be usable as given: silently falling
      // back to the remembered one would aim the sync (and the PIN
      // prompt) at a different computer than the model named. The
      // remembered address is only read here, never written, so a
      // prepared-but-unexecuted plan cannot poison later manual syncs.
      let target: string | null;
      if (address && address.trim()) {
        target = parseSyncAddress(address);
        if (!target) {
          throw new Error('نشانی رایانه درست نیست؛ نشانی‌ای را بفرستید که کاربر داده است.');
        }
      } else {
        target = syncAddressRef.current ? parseSyncAddress(syncAddressRef.current) : null;
        if (!target) throw new Error('نشانی رایانه ثبت نشده است؛ از کاربر نشانی desktop را بپرسید یا تنظیمات همگام‌سازی را باز کند.');
      }
      if (!isLocalSyncAddress(target)) {
        throw new Error('نشانی رایانه باید یک نشانی شبکهٔ محلی باشد.');
      }
      const pinInput = await requestAiPin(target, chatId);
      assertNotAborted(signal);
      const pin = pinInput ? validPin(pinInput) : null;
      if (!pin) throw new Error('همگام‌سازی لغو شد؛ پین وارد نشد.');
      const plan = await handleSyncConnect(target, pin, tokenFromSignal(signal), signal);
      assertNotAborted(signal);
      const planId = newAiId('sync');
      storePendingSyncPlan({
        planId,
        plan,
        address: target,
        pin,
        chatId,
        expiresAt: Date.now() + AI_SYNC_PLAN_TTL_MS,
      });
      return {
        planId,
        address: target,
        downloads: plan.downloads.map((d) => d.name),
        uploads: plan.uploads.map((u) => u.name),
        metadataFillsToPhone: plan.metaToLocalCount,
        metadataFillsToDesktop: plan.metaToRemoteCount,
        conflicts: plan.conflicts.length,
        skipped: plan.skipped.length,
        downloadBytes: plan.downloadBytes,
        uploadBytes: plan.uploadBytes,
      };
    },
    executeSync: async (planId, signal) => {
      const pending = getPendingSyncPlan(chatId, planId);
      if (!pending) {
        throw new Error('برنامهٔ همگام‌سازی آماده نیست یا منقضی شده است؛ prepare_sync را دوباره صدا بزنید.');
      }
      assertNotAborted(signal);
      try {
        const result = await handleExecuteSync(
          {
            baseUrl: pending.address,
            pin: pending.pin,
            downloads: pending.plan.downloads,
            uploads: pending.plan.uploads,
            metadata: pending.plan.metadata,
          },
          () => undefined,
          signal,
        );
        return {
          downloaded: result.downloaded,
          uploaded: result.uploaded,
          metaLocal: result.metaLocal,
          metaRemote: result.metaRemote,
          failed: result.failed,
          cancelled: result.cancelled,
        };
      } finally {
        pendingSyncRef.current.delete(planId);
      }
    },
    describeSyncPlan: (planId) => {
      const pending = getPendingSyncPlan(chatId, planId);
      if (!pending) return null;
      const plan = pending.plan;
      const displayName = (name: string): string => ltrRun(cleanSingleLineField(name, 240));
      const lines = [
        `نشانی رایانه: ${ltr(pending.address)}`,
        `دانلود: ${persianDigits(String(plan.downloads.length))} فایل`,
        ...plan.downloads.slice(0, 10).map((d) => `«${displayName(d.name)}»`),
      ];
      if (plan.downloads.length > 10) {
        lines.push(`و ${persianDigits(String(plan.downloads.length - 10))} دانلود دیگر`);
      }
      lines.push(`ارسال: ${persianDigits(String(plan.uploads.length))} فایل`);
      lines.push(...plan.uploads.slice(0, 10).map((u) => `«${displayName(u.name)}»`));
      if (plan.uploads.length > 10) {
        lines.push(`و ${persianDigits(String(plan.uploads.length - 10))} ارسال دیگر`);
      }
      lines.push(
        `حجم دانلود: ${persianDigits(String(plan.downloadBytes))} بایت`,
        `حجم ارسال: ${persianDigits(String(plan.uploadBytes))} بایت`,
        `تکمیل اطلاعات: ${persianDigits(String(plan.metaToLocalCount + plan.metaToRemoteCount))} مورد`,
        `تعارض اطلاعات: ${persianDigits(String(plan.conflicts.length))} مورد`,
      );
      return lines;
    },
    moveLibrary: async (destination, signal) => {
      assertNotAborted(signal);
      if (!libraryRootReliableRef.current) {
        const rootOk = await reloadLibraryRootSetting();
        if (!rootOk) {
          throw new Error('مسیر پوشهٔ کتابخانهٔ فعلی خوانده نشد؛ برای جلوگیری از انتقال از پوشهٔ اشتباه، انتقال انجام نشد.');
        }
      }
      setLibraryBusy('در حال انتقال کتابخانه با دستیار…');
      try {
        if (destination === 'internal') {
          if (!libraryUriRef.current) return { location: 'internal' };
          await migrateLibrary(catalogRef.current.files, null, {
            token: tokenFromSignal(signal),
            persistNewRoot: async () => {
              const ok = await saveLibraryUri(null);
              if (!ok) throw new Error('ذخیرهٔ پوشهٔ کتابخانه ناموفق بود.');
              updateLibraryUri(null);
            },
          });
          handleRevalidate();
          return { location: 'internal' };
        }
        const dir = await Directory.pickDirectoryAsync();
        assertNotAborted(signal);
        if (!dir) throw new Error('انتخاب پوشه لغو شد.');
        await migrateLibrary(catalogRef.current.files, dir.uri, {
          token: tokenFromSignal(signal),
          persistNewRoot: async () => {
            const ok = await saveLibraryUri(dir.uri);
            if (!ok) throw new Error('ذخیرهٔ پوشهٔ کتابخانه ناموفق بود.');
            updateLibraryUri(dir.uri);
          },
        });
        handleRevalidate();
        return { location: 'picked folder' };
      } finally {
        setLibraryBusy(null);
      }
    },
    getTaskStore: () => taskStoreRef.current,
    todayKey: () => todayDateKey(),
    createTaskRecord: (values) => {
      const clean = normalizeTaskValues(values);
      const id = taskStoreRef.current.nextId;
      const task: PlannerTask = {
        id,
        title: clean.title,
        dueDate: clean.dueDate,
        plannedAt: clean.plannedAt,
        done: false,
        createdAt: new Date().toISOString(),
      };
      if (clean.note) task.note = clean.note;
      persistTasks({ tasks: [...taskStoreRef.current.tasks, task], nextId: id + 1 });
      return task;
    },
    updateTaskRecord: (id, values) => {
      const existing = taskStoreRef.current.tasks.find((t) => t.id === id);
      if (!existing) throw new Error(`no planner task with id ${id}`);
      const updated = applyTaskValues(existing, values);
      persistTasks({
        tasks: taskStoreRef.current.tasks.map((t) => (t.id === id ? updated : t)),
        nextId: taskStoreRef.current.nextId,
      });
      return updated;
    },
    setTaskDoneRecord: (id, done) => {
      const stamp = new Date().toISOString();
      const existing = taskStoreRef.current.tasks.find((t) => t.id === id);
      if (!existing) throw new Error(`no planner task with id ${id}`);
      const updated = withTaskDone(existing, done, stamp);
      persistTasks({
        tasks: taskStoreRef.current.tasks.map((t) => (t.id === id ? updated : t)),
        nextId: taskStoreRef.current.nextId,
      });
      return updated;
    },
    deleteTaskRecord: (id) => {
      persistTasks({
        tasks: taskStoreRef.current.tasks.filter((t) => t.id !== id),
        nextId: taskStoreRef.current.nextId,
      });
    },
    readStoredFilePart: async (file, signal) => {
      assertNotAborted(signal);
      if (!recordExists(file)) throw new Error('فایل روی گوشی پیدا نشد.');
      const token = tokenFromSignal(signal);
      // The head bytes decide support: picker-supplied names often
      // carry no extension (MediaStore gives e.g. «image:1000027361»),
      // and SVG markup must never pass as an image through a name.
      const head = await readFileBytes(storedFileFor(file), 1024, token);
      assertNotAborted(signal);
      if (isSvgHead(head)) {
        throw new Error('این فایل SVG است و به‌صورت تصویر برای مدل ارسال نمی‌شود؛ از read_file_text استفاده کنید.');
      }
      const mime = (
        sniffMimeType(head) ||
        mimeTypeOf(file.name) ||
        mimeTypeOf(file.originalName ?? '') ||
        mimeTypeOf(file.storedName ?? '') ||
        storedFileFor(file).type ||
        ''
      ).trim().toLowerCase();
      if (!isSupportedDirectFileMime(mime)) {
        throw new Error('این نوع فایل برای ارسال مستقیم به مدل پشتیبانی نمی‌شود؛ از read_file_text استفاده کنید.');
      }
      // Bounded by the actual on-disk size, never the record size.
      const dataBase64 = await readStoredFileBase64(file, MAX_DIRECT_FILE_BYTES, token);
      assertNotAborted(signal);
      if (dataBase64 === null) throw new Error('فایل روی گوشی پیدا نشد.');
      return { name: file.name, mimeType: mime, dataBase64 };
    },
  });

  // ----- navigation / hardware back -----
  const goBack = (): void => {
    // Back during a running sync cancels it and stays on the screen,
    // so the partial result still lands in the summary.
    if (screen.name === 'sync' && syncTokenRef.current) {
      handleCancelSync();
      return;
    }
    setScreen((current) => {
      switch (current.name) {
        case 'detail':
          return { name: 'home' };
        case 'edit':
          return findFile(current.id) ? { name: 'detail', id: current.id } : { name: 'home' };
        case 'trash':
          return trashOriginRef.current === 'planner' ? { name: 'planner' } : { name: 'home' };
        case 'import':
        case 'bulkEdit':
        case 'planner':
          return { name: 'home' };
        case 'settings':
          if (settingsOriginRef.current === 'planner') return { name: 'planner' };
          if (
            settingsOriginRef.current === 'chat' &&
            settingsChatIdRef.current &&
            aiChatsRef.current.some((chat) => chat.id === settingsChatIdRef.current)
          ) {
            return { name: 'aiChat', id: settingsChatIdRef.current };
          }
          return { name: 'home' };
        case 'taskNew':
        case 'taskEdit':
          return { name: 'planner' };
        case 'sync':
          return { name: 'settings' };
        case 'aiChat':
          return { name: 'home' };
        case 'aiList':
          return currentAiChatId ? { name: 'aiChat', id: currentAiChatId } : { name: 'home' };
        case 'home':
          return current;
      }
    });
  };

  const finishOnboarding = (): void => {
    setShowOnboarding(false);
    reportFailedSave(saveOnboardingDone(true), SETTINGS_SAVE_ERROR);
  };

  useEffect(() => {
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (showOnboarding) {
        finishOnboarding();
        return true;
      }
      // The AI confirmation cards are overlays, not modals, so Back
      // must settle them instead of navigating away underneath.
      if (aiConfirmQueueRef.current.length > 0) {
        answerAiConfirm(false);
        return true;
      }
      if (aiPinQueueRef.current.length > 0) {
        answerAiPin(null);
        return true;
      }
      // Back during an import cancels the import instead of exiting
      // the app or leaving the screen under the running copy.
      if (importTokenRef.current) {
        handleCancelImport();
        return true;
      }
      if (screen.name === 'home') return false; // the one place back may exit
      goBack();
      return true;
    });
    return () => subscription.remove();
  }, [screen, showOnboarding]);

  // Stable handlers for the library and chat screens, whose rows and
  // turns are memoized. Flows that read wider state delegate to the
  // latest implementation through a ref; navigation-only handlers
  // depend on stable setters alone.
  const handleAddFilesRef = useRef(handleAddFiles);
  handleAddFilesRef.current = handleAddFiles;
  const stableOnAddFiles = useCallback((): void => handleAddFilesRef.current(), []);
  const handleAddFolderRef = useRef(handleAddFolder);
  handleAddFolderRef.current = handleAddFolder;
  const stableOnAddFolder = useCallback((): void => handleAddFolderRef.current(), []);
  const createAiChatRef = useRef(createAiChat);
  createAiChatRef.current = createAiChat;
  const stableOnNewChat = useCallback((): void => createAiChatRef.current(), []);
  const goBackRef = useRef(goBack);
  goBackRef.current = goBack;
  const stableGoBack = useCallback((): void => goBackRef.current(), []);
  const openTrash = useCallback((): void => {
    trashOriginRef.current = 'home';
    setScreen({ name: 'trash' });
  }, []);
  const openSettingsFromHome = useCallback((): void => {
    settingsOriginRef.current = 'home';
    setScreen({ name: 'settings' });
  }, []);
  const openPlanner = useCallback((): void => {
    setScreen({ name: 'planner' });
  }, []);
  const openLibraryFromPlanner = useCallback((): void => {
    setScreen({ name: 'home' });
  }, []);
  const openTrashFromPlanner = useCallback((): void => {
    trashOriginRef.current = 'planner';
    setScreen({ name: 'trash' });
  }, []);
  const openSettingsFromPlanner = useCallback((): void => {
    settingsOriginRef.current = 'planner';
    setScreen({ name: 'settings' });
  }, []);
  const openTaskNew = useCallback((): void => {
    setScreen({ name: 'taskNew' });
  }, []);
  const openTaskEdit = useCallback((task: PlannerTask): void => {
    setScreen({ name: 'taskEdit', id: task.id });
  }, []);
  const handleToggleTaskRef = useRef(handleToggleTask);
  handleToggleTaskRef.current = handleToggleTask;
  const toggleTaskFromPlanner = useCallback((task: PlannerTask, done: boolean): void => {
    handleToggleTaskRef.current(task.id, done);
  }, []);
  const handleDeleteTaskRef = useRef(handleDeleteTask);
  handleDeleteTaskRef.current = handleDeleteTask;
  const deleteTaskFromPlanner = useCallback((task: PlannerTask): void => {
    handleDeleteTaskRef.current(task.id);
  }, []);
  const openSettingsFromChat = useCallback((): void => {
    settingsOriginRef.current = 'chat';
    settingsChatIdRef.current = screenRef.current.name === 'aiChat' ? screenRef.current.id : null;
    setScreen({ name: 'settings' });
  }, []);
  const selectLibraryFile = useCallback((file: LibraryFile): void => {
    setScreen({ name: 'detail', id: file.id });
  }, []);
  const openBulkEdit = useCallback((ids: number[]): void => {
    setScreen({ name: 'bulkEdit', ids });
  }, []);
  const handleSectionSwitchLayout = useCallback((y: number): void => {
    setSectionSwitchTop(y);
  }, []);
  const handleAiModelChange = useCallback((provider: AiProviderId, model: string | null): void => {
    setAiSettings((s) =>
      provider === 'openrouter'
        ? { ...s, provider, openrouterModel: model }
        : { ...s, provider, googleModel: model },
    );
    void Promise.all([saveAiProvider(provider), saveAiModel(provider, model)]).then(
      ([providerOk, modelOk]) => {
        if (!providerOk || !modelOk) reportStorageError(SETTINGS_SAVE_ERROR);
      },
    );
  }, []);
  const patchAiChatRef = useRef(patchAiChat);
  patchAiChatRef.current = patchAiChat;
  const startAiRunRef = useRef(startAiRun);
  startAiRunRef.current = startAiRun;
  const stopAiRunRef = useRef(stopAiRun);
  stopAiRunRef.current = stopAiRun;
  // Per-chat bound handlers, cached by chat id: switching chats
  // remounts the chat screen (keyed by id), so each chat keeps
  // handlers bound to its own id, and a leaving instance's unmount
  // flush still writes to the right composer entry.
  const boundCallbacksForChat = (chatId: string): AiChatBoundCallbacks => {
    const existing = aiChatBoundRef.current.get(chatId);
    if (existing) return existing;
    const bound: AiChatBoundCallbacks = {
      onTierChange: (tier) => patchAiChatRef.current(chatId, { tier }),
      onSend: (text, attachments) => startAiRunRef.current(chatId, text, attachments),
      onStop: () => stopAiRunRef.current(chatId),
      onOpenHistory: () => {
        setCurrentAiChatId(chatId);
        setScreen({ name: 'aiList' });
      },
      onDraftChange: (draft) => {
        const prev = aiChatUiStateRef.current.get(chatId);
        aiChatUiStateRef.current.set(chatId, {
          draft,
          staged: prev?.staged ?? [],
          scrollOffset: prev?.scrollOffset ?? 0,
        });
      },
      onStagedChange: (staged) => {
        const prev = aiChatUiStateRef.current.get(chatId);
        aiChatUiStateRef.current.set(chatId, {
          draft: prev?.draft ?? '',
          staged,
          scrollOffset: prev?.scrollOffset ?? 0,
        });
      },
      onScrollOffsetChange: (scrollOffset) => {
        const prev = aiChatUiStateRef.current.get(chatId);
        aiChatUiStateRef.current.set(chatId, {
          draft: prev?.draft ?? '',
          staged: prev?.staged ?? [],
          scrollOffset,
        });
      },
    };
    aiChatBoundRef.current.set(chatId, bound);
    return bound;
  };

  // ----- render -----
  const detailFile = screen.name === 'detail' ? findFile(screen.id) : undefined;
  const editFile = screen.name === 'edit' ? findFile(screen.id) : undefined;
  const editTask =
    screen.name === 'taskEdit'
      ? taskStore.tasks.find((task) => task.id === screen.id)
      : undefined;
  const importFiles =
    screen.name === 'import'
      ? screen.ids
          .map((id) => findFile(id))
          .filter((file): file is LibraryFile => Boolean(file))
      : [];
  // A detail/edit/task screen whose record is gone must say so instead
  // of falling through to the inactive list underneath it.
  const missingKind = missingEntityKind(
    screen.name,
    screen.name === 'detail'
      ? detailFile !== undefined
      : screen.name === 'edit'
        ? editFile !== undefined
        : screen.name === 'taskEdit'
          ? editTask !== undefined
          : true,
  );

  return (
      <SafeAreaView style={styles.root}>
        <StatusBar style={isLightPalette(paletteName) ? 'dark' : 'light'} />
        {catalogCorruptOpen ? (
          <View style={styles.catalogBlocker}>
            <View style={styles.storageCard}>
              <Text style={styles.storageCardText}>
                فهرست ذخیره‌شدهٔ کتابخانه خوانا نبود و تا حل مشکل، تغییری در آن ذخیره نمی‌شود. فایل‌های کتابخانه روی گوشی دست‌نخورده می‌مانند. اول خواندن فهرست را دوباره تلاش کنید؛ اگر خوانده نشد، از یک پشتیبان بازیابی کنید؛ شروع تازه آخرین راه است و فهرست خالی‌ای می‌سازد (فایل‌های قدیمی در آن نمایش داده نمی‌شوند).
              </Text>
              <Pressable
                accessibilityRole="button"
                onPress={retryCatalogLoad}
                style={styles.storageCardButton}
              >
                <Text style={styles.storageCardButtonText}>تلاش دوباره برای خواندن فهرست</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                onPress={handleRestoreBackupForCatalog}
                style={styles.storageCardButton}
              >
                <Text style={styles.storageCardButtonText}>بازیابی فهرست از پشتیبان</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                onPress={() => {
                  handleFreshStartCatalog();
                  void drainPendingShares();
                }}
                style={styles.storageCardButton}
              >
                <Text style={styles.storageCardButtonText}>شروع تازه</Text>
              </Pressable>
            </View>
          </View>
        ) : null}
        {catalogRecoveredWarning && !catalogCorruptOpen ? (
          <View style={styles.storageBanner}>
            <Text style={styles.storageBannerText}>
              فهرست ذخیره‌شدهٔ کتابخانه خوانا نبود؛ یک کپی پشتیبان بازیابی شد و نسخهٔ خوانا‌نشده کنار گذاشته شده است.
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="بستن"
              onPress={() => setCatalogRecoveredWarning(false)}
              style={styles.storageBannerClose}
            >
              <X size={15} color={theme.muted} strokeWidth={2.2} />
            </Pressable>
          </View>
        ) : null}
        {(taskPersistenceBlocked || chatPersistenceBlocked) && !catalogCorruptOpen ? (
          <View style={styles.sweepHoldBanner}>
            <Text style={styles.storageBannerText}>
              {taskPersistenceBlocked && chatPersistenceBlocked
                ? 'ذخیرهٔ برنامه‌ها و گفتگوها به دلیل خوانا نبودن داده‌های قبلی متوقف است. تغییرات جدید تا زمان رفع انسداد در حافظهٔ این جلسه می‌مانند؛ برای خواندن دوباره تلاش کنید.'
                : taskPersistenceBlocked
                  ? 'ذخیرهٔ برنامه‌ها به دلیل خوانا نبودن داده‌های قبلی متوقف است. تغییرات جدید تا زمان رفع انسداد در حافظهٔ این جلسه می‌مانند.'
                  : 'ذخیرهٔ گفتگوها به دلیل خوانا نبودن داده‌های قبلی متوقف است. تغییرات جدید تا زمان رفع انسداد در حافظهٔ این جلسه می‌مانند.'}
            </Text>
            {taskPersistenceBlocked ? (
              <Pressable accessibilityRole="button" onPress={handleRetryTaskPersistence} style={styles.storageCardButton}>
                <Text style={styles.storageCardButtonText}>بازیابی و تلاش دوبارهٔ برنامه‌ها</Text>
              </Pressable>
            ) : null}
            {chatPersistenceBlocked ? (
              <Pressable accessibilityRole="button" onPress={handleRetryChatPersistence} style={styles.storageCardButton}>
                <Text style={styles.storageCardButtonText}>بازیابی و تلاش دوبارهٔ گفتگوها</Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}
        {sweepHoldOpen && !catalogCorruptOpen ? (
          <View style={styles.sweepHoldBanner}>
            {isIncompleteCatalogHoldReason(sweepHoldReason) ? (
              <Text style={styles.storageBannerText}>
                فهرست فعلی ممکن است همهٔ پرونده‌های فایل‌ها را پوشش ندهد (کپی خراب، متفاوت یا اصلاح‌شده). بردن فایل‌ها به پوشهٔ «نگه‌داری» امن است؛ حذف دائمی نیاز به تأیید جداگانه دارد.
              </Text>
            ) : null}
            <Text style={styles.storageBannerText}>
              فایل‌هایی روی گوشی هست که در فهرست فعلی کتابخانه سابقه ندارند و پاک‌سازی خودکارشان متوقف است. می‌توانید آن‌ها را حذف کنید، به پوشهٔ «نگه‌داری» ببرید تا بمانند، یا تصمیم را بگذارید برای بعد.
            </Text>
            <Pressable
              accessibilityRole="button"
              onPress={handleSweepHoldDiscard}
              style={styles.storageCardButton}
            >
              <Text style={styles.storageCardButtonText}>حذف فایل‌های بدون سابقه</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              onPress={handleSweepHoldQuarantine}
              style={styles.storageCardButton}
            >
              <Text style={styles.storageCardButtonText}>بردن به پوشهٔ نگه‌داری</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              onPress={() => setSweepHoldOpen(false)}
              style={styles.storageCardButton}
            >
              <Text style={styles.storageCardButtonText}>تصمیم بعدی</Text>
            </Pressable>
          </View>
        ) : null}
        {storageError ? (
          <View style={styles.storageBanner}>
            <Text style={styles.storageBannerText}>{storageError}</Text>
            {(catalogStore.isSavePending() || unsavedStoragePending || !libraryRootReliableRef.current) ? (
              <Pressable
                accessibilityRole="button"
                onPress={() => {
                  void catalogStore.retryPendingSave();
                  void taskSaverRef.current?.retryNow();
                  void chatQueueRef.current?.flushNow();
                  if (!libraryRootReliableRef.current) void reloadLibraryRootSetting();
                }}
                style={styles.storageBannerClose}
              >
                <Text style={styles.storageCardButtonText}>تلاش دوباره</Text>
              </Pressable>
            ) : null}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="بستن"
              onPress={dismissStorageError}
              style={styles.storageBannerClose}
            >
              <X size={15} color={theme.muted} strokeWidth={2.2} />
            </Pressable>
          </View>
        ) : null}
        <Animated.View style={screenContainerStyle}>
        {!loaded ? (
          <View style={styles.loading}>
            <Text style={styles.loadingTitle}>درس‌پک</Text>
            <ActivityIndicator color={theme.accent} />
            <Text style={styles.loadingText}>در حال بارگذاری…</Text>
          </View>
        ) : showOnboarding ? (
          <OnboardingScreen onFinish={finishOnboarding} />
        ) : screen.name === 'trash' ? (
          <TrashScreen
            files={trashedFiles}
            onBack={stableGoBack}
            onRestore={handleRestore}
            onRestoreMany={handleRestoreMany}
            onErase={handleErase}
            onEraseMany={handleEraseMany}
            onEraseAll={handleEraseAllTrash}
            initialSelectedIds={trashUiStateRef.current.selectedIds}
            initialConfirmId={trashUiStateRef.current.confirmId}
            initialScrollOffset={trashUiStateRef.current.scrollOffset}
            onSelectedIdsChange={handleTrashSelectionChange}
            onConfirmIdChange={handleTrashConfirmIdChange}
            onScrollOffsetChange={handleTrashScrollOffsetChange}
          />
        ) : screen.name === 'aiChat' ? (
          (() => {
            const chat = aiChats.find((c) => c.id === screen.id);
            if (!chat) {
              // The chat was removed under this screen: never leave a
              // dead end without a visible way back.
              return (
                <View style={styles.missingScreen}>
                  <Text style={styles.missingTitle}>گفتگو پیدا نشد</Text>
                  <Text style={styles.missingText}>این گفتگو حذف شده است.</Text>
                  <Pressable accessibilityRole="button" onPress={goBack} style={styles.missingButton}>
                    <Text style={styles.missingButtonText}>بازگشت</Text>
                  </Pressable>
                </View>
              );
            }
            const chatUiState = aiChatUiStateRef.current.get(chat.id);
            const bound = boundCallbacksForChat(chat.id);
            return (
              <AiChatScreen
                key={chat.id}
                chat={chat}
                settings={aiSettings}
                tier={chat.tier ?? aiSettings.defaultTier}
                onTierChange={bound.onTierChange}
                onModelChange={handleAiModelChange}
                onBack={stableGoBack}
                onOpenHistory={bound.onOpenHistory}
                onNewChat={stableOnNewChat}
                onOpenSettings={openSettingsFromChat}
                running={Boolean(aiRunningByChat[chat.id])}
                streamingText={aiStreamingByChat[chat.id] ?? ''}
                liveTools={aiLiveByChat[chat.id] ?? []}
                onSend={bound.onSend}
                onStop={bound.onStop}
                initialDraft={chatUiState?.draft}
                initialStaged={chatUiState?.staged}
                initialScrollOffset={chatUiState?.scrollOffset}
                onDraftChange={bound.onDraftChange}
                onStagedChange={bound.onStagedChange}
                onScrollOffsetChange={bound.onScrollOffsetChange}
              />
            );
          })()
        ) : screen.name === 'aiList' ? (
          <AiChatListScreen
            chats={aiChats}
            activeChatId={currentAiChatId}
            initialScrollOffset={aiChatListUiStateRef.current.scrollOffset}
            initialEditingId={aiChatListUiStateRef.current.editingId}
            initialDraftTitle={aiChatListUiStateRef.current.draftTitle}
            onScrollOffsetChange={handleAiChatListScrollOffsetChange}
            onEditingChange={handleAiChatListEditingChange}
            onBack={stableGoBack}
            onOpen={(id) => {
              setCurrentAiChatId(id);
              setScreen({ name: 'aiChat', id });
            }}
            onNew={createAiChat}
            onRename={(id, title) => patchAiChat(id, { title })}
            onDelete={(id) => {
              handleDeleteAiChat(id);
              if (currentAiChatId === id) setCurrentAiChatId(null);
            }}
          />
        ) : screen.name === 'settings' ? (
          <SettingsScreen
            family={family}
            onFamilyChange={setFamily}
            darkMode={!isLightPalette(paletteName)}
            onDarkModeChange={(dark) => setScheme(dark ? 'dark' : 'light')}
            followSystem={followSystem}
            onFollowSystemChange={setFollowSystem}
            detectFromContent={detectEnabled}
            onDetectFromContentChange={handleDetectChange}
            libraryUri={libraryUri}
            downloadsUri={downloadsUri}
            libraryBusy={libraryBusy}
            onCancelBusy={busyCancellable ? handleCancelOperation : undefined}
            onChangeLibraryDirectory={handleChangeLibraryDirectory}
            onResetLibraryDirectory={handleResetLibraryDirectory}
            onExportBackup={handleExportBackup}
            onRestoreBackup={handleRestoreBackup}
            onOpenSync={() => setScreen({ name: 'sync' })}
            stats={{
              files: activeFiles.length,
              subjects: new Set(activeFiles.map((f) => f.subject).filter(Boolean)).size,
              trashed: trashedFiles.length,
            }}
            aiSettings={{
              settings: aiSettings,
              hasKey: aiKeyPresent,
              onProviderChange: (provider) => {
                setAiSettings((s) => ({ ...s, provider }));
                reportFailedSave(saveAiProvider(provider), SETTINGS_SAVE_ERROR);
              },
              onModelChange: (provider, model) => {
                setAiSettings((s) =>
                  provider === 'openrouter'
                    ? { ...s, provider, openrouterModel: model }
                    : { ...s, provider, googleModel: model },
                );
                void Promise.all([saveAiProvider(provider), saveAiModel(provider, model)]).then(
                  ([providerOk, modelOk]) => {
                    if (!providerOk || !modelOk) reportStorageError(SETTINGS_SAVE_ERROR);
                  },
                );
              },
              onDefaultTierChange: (tier: AiAccessTier) => {
                setAiSettings((s) => ({ ...s, defaultTier: tier }));
                reportFailedSave(saveAiDefaultTier(tier), SETTINGS_SAVE_ERROR);
              },
              onTitleProviderChange: (provider: AiProviderId) => {
                setAiSettings((s) => ({ ...s, titleProvider: provider }));
                reportFailedSave(saveAiTitleProvider(provider), SETTINGS_SAVE_ERROR);
              },
              onTitleModelChange: (model: string | null) => {
                setAiSettings((s) => ({ ...s, titleModel: model }));
                reportFailedSave(saveAiTitleModel(model), SETTINGS_SAVE_ERROR);
              },
              onSaveKey: async (provider, key) => {
                const ok = await saveApiKey(provider, key);
                // A changed key can expose a different model list.
                await invalidateModelCatalog(provider);
                const actual = await loadApiKey(provider);
                setAiKeyPresent((prev) => ({ ...prev, [provider]: Boolean(actual) }));
                if (!ok) {
                  Alert.alert('ذخیرهٔ کلید', 'ذخیرهٔ امن کلید ناموفق بود.');
                }
                return ok;
              },
            }}
            initialScrollOffset={settingsUiStateRef.current.scrollOffset}
            onScrollOffsetChange={handleSettingsScrollOffsetChange}
            onBack={stableGoBack}
          />
        ) : screen.name === 'sync' ? (
          <SyncScreen
            initialAddress={syncAddress}
            initialAddressDraft={syncAddressDraftRef.current}
            onAddressDraftChange={handleSyncAddressDraftChange}
            onBack={stableGoBack}
            onConnect={handleSyncConnect}
            onExecute={handleExecuteSync}
            onCancel={handleCancelSync}
            onRememberAddress={(address) => {
              updateSyncAddress(address);
              reportFailedSave(saveSyncAddress(address), SETTINGS_SAVE_ERROR);
            }}
          />
        ) : screen.name === 'bulkEdit' ? (
          <BulkEditScreen
            files={screen.ids
              .map((id) => findFile(id))
              .filter((file): file is LibraryFile => Boolean(file))}
            subjects={subjects}
            onSaveSame={(values) => handleBulkApply(screen.ids, values)}
            onSavePerFile={handleBulkApplyPerFile}
            onBack={stableGoBack}
          />
        ) : screen.name === 'import' ? (
          <ImportReviewScreen
            files={importFiles}
            subjects={subjects}
            issues={issues}
            detections={detections}
            learned={learned}
            onSaveAll={handleSaveImport}
            onBack={stableGoBack}
          />
        ) : screen.name === 'edit' && editFile ? (
          <EditScreen
            file={editFile}
            subjects={subjects}
            onSave={(draft) => handleSaveEdit(editFile.id, draft)}
            onBack={stableGoBack}
          />
        ) : screen.name === 'detail' && detailFile ? (
          <FileDetail
            file={detailFile}
            issue={issues.get(detailFile.id) ?? null}
            onBack={stableGoBack}
            onEdit={() => setScreen({ name: 'edit', id: detailFile.id })}
            onTrash={() => handleTrash(detailFile.id)}
            onOpenFile={(id) => setScreen({ name: 'detail', id })}
            onShare={handleShareFile}
            onSaveToDownloads={handleSaveToDownloads}
          />
        ) : screen.name === 'taskNew' ? (
          <TaskFormScreen
            initial={{ title: '', note: '', dueDate: null, plannedAt: null }}
            onSave={handleCreateTask}
            onBack={stableGoBack}
          />
        ) : screen.name === 'taskEdit' && editTask ? (
          <TaskFormScreen
            initial={taskValuesFromTask(editTask)}
            onSave={(values) => handleSaveTask(editTask.id, values)}
            onDelete={() => handleDeleteTask(editTask.id)}
            onBack={stableGoBack}
          />
        ) : missingKind !== null ? (
          <View style={styles.missingScreen}>
            <Text style={styles.missingTitle}>این مورد دیگر نیست</Text>
            <Text style={styles.missingText}>
              {missingKind === 'task'
                ? 'این برنامه حذف شده است؛ ممکن است از جای دیگری پاک شده باشد.'
                : 'این فایل حذف شده است؛ ممکن است از جای دیگری پاک شده باشد.'}
            </Text>
            <Pressable accessibilityRole="button" onPress={goBack} style={styles.missingButton}>
              <Text style={styles.missingButtonText}>بازگشت</Text>
            </Pressable>
          </View>
        ) : (
          <View style={styles.sectionPager}>
            <Animated.View
              style={[styles.sectionLayer, libraryLayerStyle]}
              pointerEvents={screen.name === 'home' ? 'auto' : 'none'}
              accessibilityElementsHidden={screen.name !== 'home'}
              importantForAccessibility={screen.name === 'home' ? 'auto' : 'no-hide-descendants'}
            >
              <LibraryScreen
                files={activeFiles}
                issues={issues}
                trashCount={trashedFiles.length}
                busy={busy}
                onAddFiles={stableOnAddFiles}
                onAddFolder={stableOnAddFolder}
                onOpenTrash={openTrash}
                onOpenSettings={openSettingsFromHome}
                onOpenAiChat={stableOnNewChat}
                onOpenPlanner={openPlanner}
                plannerBadge={plannerBadge}
                onSelectFile={selectLibraryFile}
                onRevalidate={handleRevalidate}
                onBulkEdit={openBulkEdit}
                onBulkTrash={handleBulkTrash}
                onCancelImport={importProgress ? handleCancelImport : undefined}
                importCancelling={importCancelling}
                initialQuery={libraryUiStateRef.current.query}
                initialKindFilter={libraryUiStateRef.current.kindFilter}
                initialSubjectFilter={libraryUiStateRef.current.subjectFilter}
                initialFilterOpen={libraryUiStateRef.current.filterOpen}
                initialAddPanelOpen={libraryUiStateRef.current.addPanelOpen}
                initialSelectedIds={libraryUiStateRef.current.selectedIds}
                initialScrollOffset={libraryUiStateRef.current.scrollOffset}
                onQueryChange={handleLibraryQueryChange}
                onKindFilterChange={handleLibraryKindFilterChange}
                onSubjectFilterChange={handleLibrarySubjectFilterChange}
                onFilterOpenChange={handleLibraryFilterOpenChange}
                onAddPanelOpenChange={handleLibraryAddPanelOpenChange}
                onSelectionChange={handleLibrarySelectionChange}
                onScrollOffsetChange={handleLibraryScrollOffsetChange}
                active={screen.name === 'home'}
                hideSectionSwitch
                onSectionSwitchLayout={handleSectionSwitchLayout}
              />
            </Animated.View>
            <Animated.View
              style={[styles.sectionLayer, plannerLayerStyle]}
              pointerEvents={screen.name === 'planner' ? 'auto' : 'none'}
              accessibilityElementsHidden={screen.name !== 'planner'}
              importantForAccessibility={screen.name === 'planner' ? 'auto' : 'no-hide-descendants'}
            >
              {plannerVisited ? (
                <PlannerScreen
                  tasks={taskStore.tasks}
                  todayKey={todayKey}
                  plannerBadge={plannerBadge}
                  onOpenLibrary={openLibraryFromPlanner}
                  onOpenTrash={openTrashFromPlanner}
                  onOpenSettings={openSettingsFromPlanner}
                  onAddTask={openTaskNew}
                  onEditTask={openTaskEdit}
                  onToggleTask={toggleTaskFromPlanner}
                  onDeleteTask={deleteTaskFromPlanner}
                  initialQuery={plannerUiStateRef.current.query}
                  initialScrollOffset={plannerUiStateRef.current.scrollOffset}
                  onQueryChange={handlePlannerQueryChange}
                  onScrollOffsetChange={handlePlannerScrollOffsetChange}
                  trashCount={trashedFiles.length}
                  hideSectionSwitch
                  onSectionSwitchLayout={setSectionSwitchTop}
                />
              ) : null}
            </Animated.View>
            {sectionSwitchTop !== null ? (
              <View
                style={[styles.sectionSwitchMount, { top: sectionSwitchTop }]}
                pointerEvents="box-none"
              >
                <SectionSwitch
                  active={screen.name === 'planner' ? 'planner' : 'library'}
                  onSelect={selectSection}
                  plannerBadge={plannerBadge}
                />
              </View>
            ) : null}
          </View>
        )}
        </Animated.View>
        {aiPinOpen ? (
          <View style={styles.aiOverlay}>
            <AiPinCard
              address={aiPinAddress}
              chatTitle={aiPinChatTitle}
              onSubmit={(pin) => answerAiPin(pin)}
              onCancel={() => answerAiPin(null)}
            />
          </View>
        ) : pendingAiConfirm ? (
          <View style={styles.aiOverlay}>
            <AiConfirmCard
              title={`تأیید: ${TOOL_MAP.get(pendingAiConfirm.call.name)?.labelFa ?? ltrRun(pendingAiConfirm.call.name)}`}
              lines={pendingAiConfirm.lines}
              fallbackText={confirmFallbackText(pendingAiConfirm.call)}
              contextLines={pendingAiConfirm.contextLines}
              riskLabel={pendingAiConfirm.riskLabel}
              egressNotice={pendingAiConfirm.egressNotice}
              onAccept={() => answerAiConfirm(true)}
              onDecline={() => answerAiConfirm(false)}
            />
          </View>
        ) : aiNotice && !(screen.name === 'aiChat' && screen.id === aiNotice.chatId) ? (
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              const id = aiNotice.chatId;
              setAiNotice(null);
              setCurrentAiChatId(id);
              setScreen({ name: 'aiChat', id });
            }}
            style={styles.aiNotice}
          >
            <Sparkles size={16} color={theme.accent} strokeWidth={2} />
            <Text style={styles.aiNoticeText}>پاسخ دستیار آماده است</Text>
            <Pressable
              accessibilityLabel="بستن"
              onPress={() => setAiNotice(null)}
              style={styles.aiNoticeClose}
            >
              <X size={15} color={theme.muted} strokeWidth={2.2} />
            </Pressable>
          </Pressable>
        ) : null}
        {importProgress ? (
          <View style={styles.importOverlay} pointerEvents="box-none">
            <FadeRise rise={16} scaleFrom={0.98} style={styles.importCard}>
              <View style={styles.importTopRow}>
                <ActivityIndicator color={theme.accent} />
                <View style={styles.importCardText}>
                  <Text style={styles.importTitle}>در حال افزودن فایل‌ها…</Text>
                  <Text style={styles.importMeta}>
                    {persianDigits(String(importProgress.done))} از {persianDigits(String(importProgress.total))} فایل
                  </Text>
                  <Text style={styles.importName} numberOfLines={1}>
                    {importProgress.name}
                  </Text>
                  <View style={styles.importTrack}>
                    <Animated.View style={[styles.importFill, { width: importBarWidth }]} />
                  </View>
                </View>
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="لغو افزودن فایل‌ها"
                accessibilityState={{ disabled: importCancelling }}
                disabled={importCancelling}
                onPress={handleCancelImport}
                style={({ pressed }) => [
                  styles.importCancel,
                  importCancelling ? styles.importCancelDisabled : null,
                  pressed ? styles.importCancelPressed : null,
                ]}
              >
                <X size={17} color={theme.danger} strokeWidth={2.2} />
                <Text style={styles.importCancelText}>
                  {importCancelling ? 'در حال لغو…' : 'لغو افزودن'}
                </Text>
              </Pressable>
            </FadeRise>
          </View>
        ) : null}
        <NoticeSheet
          visible={currentNotice !== null}
          title={currentNotice?.title ?? ''}
          message={currentNotice?.message ?? ''}
          detail={currentNotice?.detail}
          onClose={dismissNotice}
        />
        <ConfirmSheet
          visible={downloadsConfirmOpen}
          title="ذخیره در دانلودها"
          message={`اندروید اجازهٔ انتخاب مستقیم پوشهٔ دانلودها را نمی\u200cدهد. در پنجرهٔ انتخاب، یک پوشهٔ تازه به نام ${ltr('DarsPack')} داخل دانلودها بسازید و همان را انتخاب کنید؛ فایل\u200cها آنجا ذخیره می\u200cشوند و فقط همین یک بار لازم است.`}
          confirmLabel="انتخاب پوشه"
          tone="accent"
          onConfirm={confirmDownloadsFolder}
          onClose={declineDownloadsFolder}
        />
      </SafeAreaView>
  );
}

export default function App(): JSX.Element {
  // Rendered regardless of font load state/error (fallback font).
  useFonts({
    Vazirmatn: require('../assets/fonts/Vazirmatn-Regular.ttf'),
    'Vazirmatn-Medium': require('../assets/fonts/Vazirmatn-Medium.ttf'),
    'Vazirmatn-SemiBold': require('../assets/fonts/Vazirmatn-SemiBold.ttf'),
    'Vazirmatn-Bold': require('../assets/fonts/Vazirmatn-Bold.ttf'),
  });

  return (
    <SafeAreaProvider>
      <ThemeProvider>
        <AppShell />
      </ThemeProvider>
    </SafeAreaProvider>
  );
}

function createStyles(theme: ThemeTokens) {
  return StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: theme.background,
  },
  sectionPager: {
    flex: 1,
    backgroundColor: theme.background,
    overflow: 'hidden',
  },
  sectionLayer: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
  },
  sectionSwitchMount: {
    position: 'absolute',
    left: theme.spacing.lg,
    right: theme.spacing.lg,
    zIndex: 10,
    elevation: 10,
  },
  loading: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: theme.spacing.md,
  },
  missingScreen: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: theme.spacing.md,
    paddingHorizontal: theme.spacing.xl,
    backgroundColor: theme.background,
  },
  missingTitle: {
    color: theme.text,
    fontFamily: theme.font.bold,
    fontSize: 19,
    lineHeight: 32,
    textAlign: 'center',
  },
  missingText: {
    color: theme.muted,
    fontFamily: theme.font.regular,
    fontSize: 13.5,
    lineHeight: 23,
    textAlign: 'center',
  },
  missingButton: {
    minHeight: 48,
    minWidth: 160,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: theme.radius.md,
    backgroundColor: theme.accent,
    paddingHorizontal: theme.spacing.lg,
  },
  missingButtonText: {
    color: theme.onAccent,
    fontFamily: theme.font.semiBold,
    fontSize: 14.5,
    lineHeight: 24,
  },
  loadingTitle: {
    color: theme.text,
    fontFamily: theme.font.bold,
    fontSize: 28,
    lineHeight: 44,
    textAlign: 'center',
  },
  loadingText: {
    color: theme.muted,
    fontFamily: theme.font.regular,
    fontSize: 14,
    lineHeight: 24,
    textAlign: 'right',
  },
  aiOverlay: {
    // Background-run prompts (confirm / PIN) above every screen.
    position: 'absolute',
    zIndex: 45,
    elevation: 45,
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: theme.spacing.md,
    paddingBottom: theme.spacing.md,
  },
  aiNotice: {
    position: 'absolute',
    zIndex: 44,
    elevation: 44,
    left: theme.spacing.md,
    right: theme.spacing.md,
    bottom: theme.spacing.md,
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: theme.spacing.sm,
    backgroundColor: theme.surface,
    borderWidth: 1,
    borderColor: theme.accent,
    borderRadius: theme.radius.lg,
    paddingHorizontal: theme.spacing.md,
    paddingVertical: theme.spacing.sm,
  },
  aiNoticeText: {
    flex: 1,
    color: theme.text,
    fontFamily: theme.font.medium,
    fontSize: 13.5,
    textAlign: 'right',
  },
  aiNoticeClose: { padding: theme.spacing.xs },
  importOverlay: {
    // Above every screen (and the selection dock): the cancel action
    // must never be hidden behind the screen that is showing.
    position: 'absolute',
    zIndex: 50,
    elevation: 50,
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: theme.spacing.lg,
    paddingBottom: theme.spacing.lg,
  },
  importCard: {
    flexDirection: 'column',
    gap: theme.spacing.md,
    backgroundColor: theme.surface,
    borderColor: theme.border,
    borderWidth: 1,
    borderRadius: theme.radius.lg + 4,
    padding: theme.spacing.md,
    shadowColor: '#000000',
    shadowOpacity: 0.22,
    shadowRadius: 14,
    shadowOffset: { width: 0, height: 6 },
    elevation: 8,
  },
  importTopRow: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: theme.spacing.md,
  },
  importTrack: {
    height: 3,
    borderRadius: theme.radius.pill,
    backgroundColor: theme.surface2,
    overflow: 'hidden',
    marginTop: theme.spacing.sm,
  },
  importFill: {
    height: '100%',
    backgroundColor: theme.accent,
  },
  importCardText: {
    flex: 1,
    minWidth: 0,
  },
  importTitle: {
    color: theme.text,
    fontFamily: theme.font.semiBold,
    fontSize: 14,
    lineHeight: 23,
    textAlign: 'right',
  },
  importMeta: {
    color: theme.muted,
    fontFamily: theme.font.regular,
    fontSize: 12.5,
    lineHeight: 21,
    textAlign: 'right',
  },
  importName: {
    color: theme.faint,
    fontFamily: theme.font.regular,
    fontSize: 12,
    lineHeight: 20,
    textAlign: 'right',
  },
  importCancel: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    justifyContent: 'center',
    gap: theme.spacing.sm,
    borderRadius: theme.radius.sm,
    backgroundColor: theme.dangerBg,
    minHeight: 48,
  },
  importCancelPressed: {
    opacity: 0.75,
  },
  importCancelDisabled: {
    opacity: 0.55,
  },
  importCancelText: {
    color: theme.danger,
    fontFamily: theme.font.semiBold,
    fontSize: 14,
    lineHeight: 23,
  },
  storageBanner: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: theme.spacing.sm,
    backgroundColor: theme.surface,
    borderBottomWidth: 1,
    borderColor: theme.border,
    paddingHorizontal: theme.spacing.md,
    paddingVertical: theme.spacing.sm,
  },
  storageBannerText: {
    flex: 1,
    color: theme.text,
    fontFamily: theme.font.regular,
    fontSize: 13,
    lineHeight: 21,
    textAlign: 'right',
  },
  storageBannerClose: { padding: theme.spacing.xs },
  sweepHoldBanner: {
    gap: theme.spacing.sm,
    backgroundColor: theme.surface,
    borderBottomWidth: 1,
    borderColor: theme.border,
    paddingHorizontal: theme.spacing.md,
    paddingVertical: theme.spacing.md,
  },
  catalogBlocker: {
    position: 'absolute',
    zIndex: 60,
    elevation: 60,
    left: 0,
    right: 0,
    top: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: theme.background,
    paddingHorizontal: theme.spacing.lg,
  },
  storageCard: {
    gap: theme.spacing.md,
    backgroundColor: theme.surface,
    borderColor: theme.border,
    borderWidth: 1,
    borderRadius: theme.radius.lg,
    padding: theme.spacing.md,
  },
  storageCardText: {
    color: theme.text,
    fontFamily: theme.font.regular,
    fontSize: 14,
    lineHeight: 23,
    textAlign: 'right',
  },
  storageCardButton: {
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: theme.radius.sm,
    backgroundColor: theme.accent,
    minHeight: 48,
    paddingHorizontal: theme.spacing.md,
  },
  storageCardButtonText: {
    color: theme.onAccent,
    fontFamily: theme.font.semiBold,
    fontSize: 14,
    lineHeight: 23,
  },
  });
}
