/**
 * Screenshot scenes: one deterministic render per id, using the real
 * screen components with fixture data and no-op callbacks. The shots
 * build (ShotsApp) picks a scene from the deep-link query; CI drives
 * it over adb and captures the emulator screen.
 */
import type { JSX } from 'react';
import type { LibraryFile } from '../core/types';
import { AiChatScreen } from '../ui/AiChatScreen';
import type { AiChatScreenProps } from '../ui/AiChatScreen';
import { BulkEditScreen } from '../ui/BulkEditScreen';
import { EditScreen } from '../ui/EditScreen';
import { FileDetail } from '../ui/FileDetail';
import { ImportReviewScreen } from '../ui/ImportReviewScreen';
import { LibraryScreen } from '../ui/LibraryScreen';
import { NoticeSheet } from '../ui/NoticeSheet';
import { OnboardingScreen } from '../ui/OnboardingScreen';
import { ltr } from '../ui/bidi';
import { PlannerScreen } from '../ui/PlannerScreen';
import { TaskFormScreen } from '../ui/TaskFormScreen';
import type { LibraryScreenProps } from '../ui/LibraryScreen';
import { SettingsScreen } from '../ui/SettingsScreen';
import type { SettingsScreenProps } from '../ui/SettingsScreen';
import { SyncScreen } from '../ui/SyncScreen';
import type { SyncScreenProps } from '../ui/SyncScreen';
import { TrashScreen } from '../ui/TrashScreen';
import type { TrashScreenProps } from '../ui/TrashScreen';
import {
  SHOT_BULK_FILES,
  SHOT_FILE_CONFLICT,
  SHOT_FILE_DUPLICATE,
  SHOT_FILE_FULL,
  SHOT_FILE_MINIMAL,
  SHOT_FILE_MISSING,
  SHOT_FILE_UNCLASSIFIED,
  SHOT_FILES,
  SHOT_IMPORT_DETECTIONS,
  SHOT_IMPORT_FILES,
  SHOT_IMPORT_ISSUES,
  SHOT_AI_CATALOG_FETCHED_AT,
  SHOT_AI_CHAT_EMPTY,
  SHOT_AI_MODELS,
  SHOT_AI_SETTINGS,
  SHOT_IMPORT_SINGLE,
  SHOT_ISSUES,
  SHOT_SUBJECTS,
  SHOT_SYNC_ADDRESS,
  SHOT_SYNC_ERROR,
  SHOT_SYNC_PLAN,
  SHOT_SYNC_PROGRESS,
  SHOT_SYNC_RESULT,
  SHOT_SYNC_RESULT_CANCELLED,
  SHOT_TASK_FORM,
  SHOT_TASKS,
  SHOT_TODAY_KEY,
  SHOT_TRASHED,
} from './fixtures';
import { taskValuesFromTask, urgentTaskCount } from '../planner/tasks';
import type { ShotSceneId } from './sceneIds';

const noop = (): void => undefined;
const resolved = async (): Promise<void> => undefined;

function libraryScene(extra: Partial<LibraryScreenProps> = {}): JSX.Element {
  return (
    <LibraryScreen
      files={SHOT_FILES}
      issues={SHOT_ISSUES}
      trashCount={SHOT_TRASHED.length}
      busy={null}
      onAddFiles={noop}
      onAddFolder={noop}
      onOpenTrash={noop}
      onOpenSettings={noop}
      onOpenPlanner={noop}
      onOpenAiChat={noop}
      plannerBadge={urgentTaskCount(SHOT_TASKS, SHOT_TODAY_KEY)}
      onSelectFile={noop}
      onRevalidate={noop}
      onBulkEdit={noop}
      onBulkTrash={noop}
      {...extra}
    />
  );
}

function detailScene(file: LibraryFile): JSX.Element {
  return (
    <FileDetail
      file={file}
      issue={SHOT_ISSUES.get(file.id) ?? null}
      onBack={noop}
      onEdit={noop}
      onTrash={noop}
      onOpenFile={noop}
      onShare={resolved}
      onSaveToDownloads={resolved}
    />
  );
}

function settingsScene(extra: Partial<SettingsScreenProps> = {}): JSX.Element {
  return (
    <SettingsScreen
      family="classic"
      onFamilyChange={noop}
      darkMode
      onDarkModeChange={noop}
      followSystem={false}
      onFollowSystemChange={noop}
      detectFromContent
      onDetectFromContentChange={noop}
      libraryUri={null}
      downloadsUri="content://example/external/downloads"
      libraryBusy={null}
      onChangeLibraryDirectory={noop}
      onResetLibraryDirectory={noop}
      onExportBackup={noop}
      onRestoreBackup={noop}
      onOpenSync={noop}
      stats={{
        files: SHOT_FILES.length,
        subjects: new Set(SHOT_FILES.map((f) => f.subject).filter(Boolean)).size,
        trashed: SHOT_TRASHED.length,
      }}
      onBack={noop}
      {...extra}
    />
  );
}

function syncScene(extra: Partial<SyncScreenProps> = {}): JSX.Element {
  return (
    <SyncScreen
      initialAddress={SHOT_SYNC_ADDRESS}
      onBack={noop}
      onConnect={async () => SHOT_SYNC_PLAN}
      onExecute={async () => SHOT_SYNC_RESULT}
      onCancel={noop}
      onRememberAddress={noop}
      {...extra}
    />
  );
}

function trashScene(extra: Partial<TrashScreenProps> = {}): JSX.Element {
  return (
    <TrashScreen
      files={SHOT_TRASHED}
      onBack={noop}
      onRestore={noop}
      onRestoreMany={noop}
      onErase={noop}
      onEraseMany={noop}
      onEraseAll={noop}
      {...extra}
    />
  );
}

function aiChatScene(extra: Partial<AiChatScreenProps> = {}): JSX.Element {
  return (
    <AiChatScreen
      chat={SHOT_AI_CHAT_EMPTY}
      settings={SHOT_AI_SETTINGS}
      tier={SHOT_AI_CHAT_EMPTY.tier ?? SHOT_AI_SETTINGS.defaultTier}
      onTierChange={noop}
      onModelChange={noop}
      onBack={noop}
      onOpenHistory={noop}
      onNewChat={noop}
      onOpenSettings={noop}
      running={false}
      streamingText=""
      liveTools={[]}
      onSend={() => Promise.resolve()}
      onStop={noop}
      {...extra}
    />
  );
}

/** Render one harness scene by id. Unknown ids fall back to the populated library. */
export function renderShotScene(id: ShotSceneId): JSX.Element {
  switch (id) {
    case 'library-empty':
      return libraryScene({ files: [], trashCount: 0 });
    case 'library-populated':
      return libraryScene();
    case 'library-search-results':
      return libraryScene({ initialQuery: 'ریاضی' });
    case 'library-search-empty':
      return libraryScene({ initialQuery: 'فیزیک پیشرفته' });
    case 'library-add-panel':
      return libraryScene({ initialAddPanelOpen: true });
    case 'library-filtersheet':
      return libraryScene({ initialFilterOpen: true });
    case 'library-filtersheet-active':
      return libraryScene({
        initialFilterOpen: true,
        initialKindFilter: 'جزوه',
        initialSubjectFilter: 'ریاضی',
      });
    case 'library-selection':
      return libraryScene({ initialSelectedIds: [1, 4] });
    case 'library-busy':
      return libraryScene({ busy: 'در حال افزودن فایل‌ها…' });
    case 'detail-full':
      return detailScene(SHOT_FILE_FULL);
    case 'detail-duplicate':
      return detailScene(SHOT_FILE_DUPLICATE);
    case 'detail-conflict':
      return detailScene(SHOT_FILE_CONFLICT);
    case 'detail-missing':
      return detailScene(SHOT_FILE_MISSING);
    case 'detail-minimal':
      return detailScene(SHOT_FILE_MINIMAL);
    case 'detail-downloads-notice':
      return (
        <>
          {detailScene(SHOT_FILE_FULL)}
          <NoticeSheet
            visible
            title="ذخیره در دانلودها"
            message={`فایل در پوشهٔ ${ltr('DarsPack')} داخل دانلودها ذخیره شد:`}
            detail="biology-final-exam-chapter-14-answers-1029384756.pdf"
            onClose={noop}
          />
        </>
      );
    case 'edit-filled':
      return <EditScreen file={SHOT_FILE_FULL} subjects={SHOT_SUBJECTS} onSave={noop} onBack={noop} />;
    case 'edit-empty':
      return <EditScreen file={SHOT_FILE_UNCLASSIFIED} subjects={SHOT_SUBJECTS} onSave={noop} onBack={noop} />;
    case 'import-review':
      return (
        <ImportReviewScreen
          files={SHOT_IMPORT_FILES}
          subjects={SHOT_SUBJECTS}
          issues={SHOT_IMPORT_ISSUES}
          detections={SHOT_IMPORT_DETECTIONS}
          learned={{}}
          onSaveAll={noop}
          onBack={noop}
        />
      );
    case 'import-review-single':
      return (
        <ImportReviewScreen
          files={SHOT_IMPORT_SINGLE}
          subjects={SHOT_SUBJECTS}
          issues={new Map()}
          detections={new Map()}
          learned={{}}
          onSaveAll={noop}
          onBack={noop}
        />
      );
    case 'bulkedit-same':
      return (
        <BulkEditScreen
          files={SHOT_BULK_FILES}
          subjects={SHOT_SUBJECTS}
          onSaveSame={noop}
          onSavePerFile={noop}
          onBack={noop}
        />
      );
    case 'bulkedit-single':
      return (
        <BulkEditScreen
          files={SHOT_BULK_FILES}
          subjects={SHOT_SUBJECTS}
          onSaveSame={noop}
          onSavePerFile={noop}
          onBack={noop}
          initialMode="single"
        />
      );
    case 'trash-empty':
      return trashScene({ files: [] });
    case 'trash-populated':
      return trashScene();
    case 'trash-selection':
      return trashScene({ initialSelectedIds: [21, 22] });
    case 'trash-confirm-single':
      return trashScene({ initialConfirmId: 22 });
    case 'trash-confirm-bulk':
      return trashScene({ initialSelectedIds: [21, 22], initialConfirmBulk: true });
    case 'trash-confirm-clear':
      return trashScene({ initialConfirmClear: true });
    case 'settings-default':
      return settingsScene();
    case 'settings-custom-folder':
      return settingsScene({ libraryUri: 'content://example/external/library' });
    case 'settings-busy':
      return settingsScene({ libraryBusy: 'در حال بازیابی پشتیبان…', onCancelBusy: noop });
    case 'settings-follow-system':
      return settingsScene({ followSystem: true });
    case 'sync-connect':
      return syncScene();
    case 'sync-connect-error':
      return syncScene({ initialErrorText: SHOT_SYNC_ERROR });
    case 'sync-preview':
      return syncScene({ initialPhase: { kind: 'preview', plan: SHOT_SYNC_PLAN } });
    case 'sync-running':
      return syncScene({ initialPhase: { kind: 'running', progress: SHOT_SYNC_PROGRESS } });
    case 'sync-result':
      return syncScene({ initialPhase: { kind: 'result', result: SHOT_SYNC_RESULT } });
    case 'sync-result-cancelled':
      return syncScene({ initialPhase: { kind: 'result', result: SHOT_SYNC_RESULT_CANCELLED } });
    case 'onboarding':
      return <OnboardingScreen onFinish={noop} />;
    case 'planner-empty':
      return (
        <PlannerScreen
          tasks={[]}
          todayKey={SHOT_TODAY_KEY}
          plannerBadge={0}
          trashCount={SHOT_TRASHED.length}
          onOpenLibrary={noop}
          onOpenTrash={noop}
          onOpenSettings={noop}
          onAddTask={noop}
          onEditTask={noop}
          onToggleTask={noop}
          onDeleteTask={noop}
        />
      );
    case 'planner-populated':
      return (
        <PlannerScreen
          tasks={SHOT_TASKS}
          todayKey={SHOT_TODAY_KEY}
          plannerBadge={urgentTaskCount(SHOT_TASKS, SHOT_TODAY_KEY)}
          trashCount={SHOT_TRASHED.length}
          onOpenLibrary={noop}
          onOpenTrash={noop}
          onOpenSettings={noop}
          onAddTask={noop}
          onEditTask={noop}
          onToggleTask={noop}
          onDeleteTask={noop}
        />
      );
    case 'task-form':
      return (
        <TaskFormScreen
          initial={taskValuesFromTask(SHOT_TASK_FORM)}
          onSave={noop}
          onDelete={noop}
          onBack={noop}
        />
      );
    case 'task-form-datetime':
      return (
        <TaskFormScreen
          initial={taskValuesFromTask(SHOT_TASK_FORM)}
          onSave={noop}
          onDelete={noop}
          onBack={noop}
          initialSheet="planned"
        />
      );
    case 'task-form-delete-confirm':
      return (
        <TaskFormScreen
          initial={taskValuesFromTask(SHOT_TASK_FORM)}
          onSave={noop}
          onDelete={noop}
          onBack={noop}
          initialConfirmDelete
        />
      );
    case 'ai-chat-empty':
      return aiChatScene();
    case 'ai-chat-tier-menu':
      return aiChatScene({ initialTierMenuOpen: true });
    case 'ai-chat-model-picker':
      return aiChatScene({
        initialModelSheetOpen: true,
        initialModels: SHOT_AI_MODELS,
        initialFetchedAt: SHOT_AI_CATALOG_FETCHED_AT,
      });
  }
  return libraryScene();
}
