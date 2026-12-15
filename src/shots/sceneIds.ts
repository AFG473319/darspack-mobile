/**
 * Screenshot-harness scene ids (pure data, no React Native imports).
 *
 * Each id names one deterministic screen state rendered by the shots
 * build (see ShotsApp). The CI capture manifest (shots/manifest.json)
 * lists scene × palette pairs to capture; a test keeps the two in
 * sync so every scene is captured at least once and no manifest entry
 * points at a scene that does not exist.
 */
export const SHOT_SCENE_IDS = [
  'library-empty',
  'library-populated',
  'library-search-results',
  'library-search-empty',
  'library-add-panel',
  'library-filtersheet',
  'library-filtersheet-active',
  'library-selection',
  'library-busy',
  'detail-full',
  'detail-duplicate',
  'detail-conflict',
  'detail-missing',
  'detail-minimal',
  'detail-downloads-notice',
  'edit-filled',
  'edit-empty',
  'import-review',
  'import-review-single',
  'bulkedit-same',
  'bulkedit-single',
  'trash-empty',
  'trash-populated',
  'trash-selection',
  'trash-confirm-single',
  'trash-confirm-bulk',
  'trash-confirm-clear',
  'settings-default',
  'settings-custom-folder',
  'settings-busy',
  'settings-follow-system',
  'sync-connect',
  'sync-connect-error',
  'sync-preview',
  'sync-running',
  'sync-result',
  'sync-result-cancelled',
  'onboarding',
  'planner-empty',
  'planner-populated',
  'task-form',
  'task-form-datetime',
  'task-form-delete-confirm',
  'ai-chat-empty',
  'ai-chat-tier-menu',
  'ai-chat-model-picker',
] as const;

export type ShotSceneId = (typeof SHOT_SCENE_IDS)[number];

/** Fallback scene for unknown deep-link values. */
export const DEFAULT_SHOT_SCENE: ShotSceneId = 'library-populated';

export function isShotSceneId(value: string): value is ShotSceneId {
  return (SHOT_SCENE_IDS as readonly string[]).includes(value);
}
