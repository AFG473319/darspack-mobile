/**
 * AI chat screen (صفحهٔ گفتگو با دستیار): one conversation, presented
 * as turns. A user turn is one bubble; an assistant turn is one block
 * (spine at the start edge) holding its text and a quiet timeline of
 * tool steps — tool calls are never separate messages and results are
 * human summaries, never raw JSON. Latin runs (file names, model ids)
 * align left and are isolated so mixed Persian/Latin lines stay clean.
 *
 * The agent loop itself lives in App (it must survive leaving this
 * screen); this screen only sends text/attachments, shows streaming
 * text and live steps, and offers Stop. The access tier is chosen
 * from the composer's upward menu; files are attached with the
 * paperclip and imported by App before the message is sent. The
 * header's model pill opens the model picker sheet.
 */
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { JSX } from 'react';
import {
  ActivityIndicator,
  Animated,
  Easing,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  type ScrollViewInstance,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import {
  Bot,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  History,
  Paperclip,
  Plus,
  Send,
  ShieldCheck,
  Sparkles,
  Square,
  X,
  Zap,
} from 'lucide-react-native';
import { summarizeToolResult, type ToolResultSummary } from '../ai/toolSummary';
import { TOOL_MAP } from '../ai/tools';
import type { AiAccessTier, AiChat, AiChatMessage, AiModelOption, AiProviderId, AiSettings } from '../ai/types';
import type { PickedSource } from '../library/files';
import { pickFiles } from '../library/files';
import { alignFor, ltr } from './bidi';
import { FadeRise, usePop, useReducedMotion } from './motion';
import { MarkdownText } from './MarkdownText';
import { clampedScrollOffset, hasSavedScrollOffset } from './scrollRestore';
import { failedSendRestore } from './composerRestore';
import { ModelPickerSheet } from './ModelPickerSheet';
import { TIER_META, TIER_ORDER } from './tierMeta';
import { useTheme } from './ThemeContext';
import type { ThemeTokens } from './theme';
import { stylesForTheme } from './styleCache';

export interface AiLiveTool {
  id: string;
  name: string;
  status: 'running' | 'error';
}

export interface AiChatScreenProps {
  chat: AiChat;
  settings: AiSettings;
  tier: AiAccessTier;
  onTierChange: (tier: AiAccessTier | null) => void;
  /** Switch the active provider/model (applies from the next run). */
  onModelChange: (provider: AiProviderId, model: string | null) => void;
  onBack: () => void;
  onOpenHistory: () => void;
  onNewChat: () => void;
  onOpenSettings: () => void;
  /** A run for this chat is active (owned by App; survives navigation). */
  running: boolean;
  streamingText: string;
  liveTools: readonly AiLiveTool[];
  /** Import attachments, append the user message and start the run (App). */
  onSend: (text: string, attachments: readonly PickedSource[]) => Promise<void>;
  onStop: () => void;
  /** Screenshot-harness fixtures for the initially-open surfaces. */
  initialTierMenuOpen?: boolean;
  initialModelSheetOpen?: boolean;
  initialModels?: readonly AiModelOption[];
  initialFetchedAt?: number;
  /**
   * Composer state to restore on mount (the app shell keeps it while
   * this screen is unmounted). All optional; omitted in previews.
   */
  initialDraft?: string;
  initialStaged?: readonly PickedSource[];
  /** Saved scroll offset; null/omitted means none, 0 means the top. */
  initialScrollOffset?: number | null;
  onDraftChange?: (draft: string) => void;
  onStagedChange?: (staged: readonly PickedSource[]) => void;
  onScrollOffsetChange?: (offset: number) => void;
  /**
   * Latest composer held by the app shell, used after a failed send
   * so a restore never overwrites text typed in a remounted screen.
   */
  getCurrentComposer?: () => { draft: string; stagedCount: number } | null;
}

/** Screen-local UI state the app shell can hold across unmounts. */
export interface AiChatScreenUiState {
  draft: string;
  staged: readonly PickedSource[];
  /** Saved scroll offset; null means no saved position, 0 is the top. */
  scrollOffset: number | null;
}

interface Step {
  id: string;
  name: string;
  summary: ToolResultSummary;
}

interface AssistantTurn {
  kind: 'assistant';
  key: string;
  texts: string[];
  steps: Step[];
}

interface UserTurn {
  kind: 'user';
  key: string;
  msg: AiChatMessage;
}

type Turn = UserTurn | AssistantTurn;

/** Group consecutive assistant/tool messages into single assistant turns. */
function buildTurns(messages: readonly AiChatMessage[]): Turn[] {
  const toolByCallId = new Map<string, AiChatMessage>();
  for (const msg of messages) {
    if (msg.role === 'tool' && msg.toolCallId) toolByCallId.set(msg.toolCallId, msg);
  }
  const turns: Turn[] = [];
  let current: AssistantTurn | null = null;
  for (const msg of messages) {
    if (msg.role === 'user') {
      turns.push({ kind: 'user', key: msg.id, msg });
      current = null;
      continue;
    }
    if (msg.role === 'assistant') {
      if (!current) {
        current = { kind: 'assistant', key: msg.id, texts: [], steps: [] };
        turns.push(current);
      }
      if (msg.content && msg.content.trim()) current.texts.push(msg.content);
      for (const call of msg.toolCalls ?? []) {
        const toolMsg = toolByCallId.get(call.id);
        current.steps.push({
          id: call.id,
          name: call.name,
          summary: summarizeToolResult(call.name, toolMsg?.content),
        });
      }
    }
  }
  return turns;
}

const NO_STEPS: readonly Step[] = [];
const NO_LIVE_STEPS: readonly AiLiveTool[] = [];

const dotsStyles = StyleSheet.create({
  dotsRow: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 4,
    paddingVertical: 6,
  },
  dot: { width: 7, height: 7, borderRadius: 4 },
});

/** Three softly pulsing dots shown while the assistant is thinking. */
function ThinkingDots({ color }: { color: string }): JSX.Element {
  const reduced = useReducedMotion();
  const values = useRef([new Animated.Value(0.25), new Animated.Value(0.25), new Animated.Value(0.25)]).current;
  useEffect(() => {
    if (reduced) return;
    const loops = values.map((value, i) =>
      Animated.loop(
        Animated.sequence([
          Animated.delay(i * 180),
          Animated.timing(value, { toValue: 1, duration: 220, useNativeDriver: true }),
          Animated.timing(value, { toValue: 0.25, duration: 220, useNativeDriver: true }),
        ]),
      ),
    );
    loops.forEach((loop) => loop.start());
    return () => loops.forEach((loop) => loop.stop());
  }, [reduced, values]);
  return (
    <View style={dotsStyles.dotsRow}>
      {values.map((value, i) => (
        <Animated.View key={i} style={[dotsStyles.dot, { backgroundColor: color, opacity: value }]} />
      ))}
    </View>
  );
}

function TierIcon({ tier, size, color }: { tier: AiAccessTier; size: number; color: string }): JSX.Element {
  const Icon = tier === 'strict' ? ShieldCheck : tier === 'auto' ? Bot : Zap;
  return <Icon size={size} color={color} strokeWidth={2} />;
}

function tierColor(tier: AiAccessTier, theme: ThemeTokens): string {
  if (tier === 'strict') return theme.muted;
  if (tier === 'auto') return theme.accent;
  return theme.warning;
}

const SUGGESTIONS: readonly string[] = [
  'کتابخانه‌ام را خلاصه کن؛ چند فایل و چند درس دارم؟',
  'فایل‌های بدون درس را پیدا کن و برایشان دسته‌بندی پیشنهاد بده.',
  'جزوه‌های فصل ۳ ریاضی را پیدا کن و سرفصل‌هایشان را بگو.',
];

export function AiChatScreen(props: AiChatScreenProps): JSX.Element {
  const { theme } = useTheme();
  const styles = stylesForTheme(createStyles, theme);
  const { chat, settings } = props;

  const [draft, setDraft] = useState(props.initialDraft ?? '');
  const [staged, setStaged] = useState<PickedSource[]>(() => [...(props.initialStaged ?? [])]);
  const [tierMenuOpen, setTierMenuOpen] = useState(props.initialTierMenuOpen ?? false);
  const [modelSheetOpen, setModelSheetOpen] = useState(props.initialModelSheetOpen ?? false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [newChatNotice, setNewChatNotice] = useState(false);
  const newChatNoticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [sending, setSending] = useState(false);

  const sendPop = usePop(draft.trim().length > 0 || staged.length > 0);
  const attachPop = usePop(staged.length > 0);
  const chevAnim = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    Animated.timing(chevAnim, {
      toValue: tierMenuOpen ? 1 : 0,
      duration: 180,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    }).start();
  }, [tierMenuOpen, chevAnim]);

  // Latest props for stable callbacks: streaming updates re-render
  // this screen often, and the callbacks below must not churn with them.
  const latestPropsRef = useRef(props);
  latestPropsRef.current = props;

  const draftRef = useRef(props.initialDraft ?? '');
  const stagedRef = useRef<readonly PickedSource[]>(props.initialStaged ?? []);
  const changeDraft = useCallback((next: string): void => {
    draftRef.current = next;
    setDraft(next);
    latestPropsRef.current.onDraftChange?.(next);
  }, []);
  const changeStaged = useCallback((next: readonly PickedSource[]): void => {
    stagedRef.current = [...next];
    setStaged([...next]);
    latestPropsRef.current.onStagedChange?.(next);
  }, []);

  const scrollRef = useRef<ScrollViewInstance | null>(null);
  const turns = useMemo(() => buildTurns(chat.messages), [chat.messages]);
  const showTrailing = props.running || Boolean(props.streamingText);
  const modelLabel = settings.provider === 'openrouter' ? settings.openrouterModel : settings.googleModel;
  const providerLabel = settings.provider === 'openrouter' ? 'OpenRouter' : 'Google AI Studio';
  const trailingTexts = useMemo(
    () => (props.streamingText ? [props.streamingText] : ([] as string[])),
    [props.streamingText],
  );

  // Scroll position lives in refs: streaming grows the transcript per
  // token, so following the tail is coalesced into one scroll per
  // batch and only while the reader is already near the bottom.
  const reducedMotion = useReducedMotion();
  const reducedRef = useRef(reducedMotion);
  reducedRef.current = reducedMotion;
  const scrollOffsetRef = useRef(props.initialScrollOffset ?? 0);
  const restoreTargetRef = useRef(props.initialScrollOffset ?? 0);
  const nearBottomRef = useRef(true);
  const layoutHeightRef = useRef(0);
  // A saved offset of 0 is the top of the transcript and restores
  // there; only a missing offset falls through to the tail jump.
  const pendingRestoreRef = useRef(hasSavedScrollOffset(props.initialScrollOffset));
  const hasSavedOffsetRef = useRef(hasSavedScrollOffset(props.initialScrollOffset));
  const initialPositionRef = useRef(true);
  const scrollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scrollNotifyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const scheduleScrollToEnd = useCallback((animated: boolean): void => {
    if (scrollTimerRef.current) return;
    scrollTimerRef.current = setTimeout(() => {
      scrollTimerRef.current = null;
      if (pendingRestoreRef.current || !nearBottomRef.current) return;
      scrollRef.current?.scrollToEnd({ animated: animated && !reducedRef.current });
    }, 90);
  }, []);

  const scheduleScrollNotify = useCallback((): void => {
    if (scrollNotifyTimerRef.current) return;
    scrollNotifyTimerRef.current = setTimeout(() => {
      scrollNotifyTimerRef.current = null;
      latestPropsRef.current.onScrollOffsetChange?.(scrollOffsetRef.current);
    }, 400);
  }, []);

  const handleScroll = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>): void => {
      const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
      layoutHeightRef.current = layoutMeasurement.height;
      // While a restore is pending, scroll events report the initial
      // top position and the restore jump itself; neither may
      // overwrite the saved offset or the near-bottom reading.
      if (pendingRestoreRef.current) return;
      hasSavedOffsetRef.current = true;
      scrollOffsetRef.current = contentOffset.y;
      const distance = contentSize.height - (contentOffset.y + layoutMeasurement.height);
      nearBottomRef.current =
        distance < 160 || contentSize.height <= layoutMeasurement.height;
      scheduleScrollNotify();
    },
    [scheduleScrollNotify],
  );

  const handleScrollLayout = useCallback((event: LayoutChangeEvent): void => {
    layoutHeightRef.current = event.nativeEvent.layout.height;
  }, []);

  // A user drag before the restore (or the initial tail jump) lands
  // takes over the list instead of being pulled back by it.
  const handleScrollBeginDrag = useCallback((): void => {
    pendingRestoreRef.current = false;
    initialPositionRef.current = false;
  }, []);

  const handleContentSizeChange = useCallback(
    (_width: number, height: number): void => {
      if (pendingRestoreRef.current) {
        pendingRestoreRef.current = false;
        hasSavedOffsetRef.current = true;
        initialPositionRef.current = false;
        // Clamp to the rendered transcript: trimmed history can make
        // the saved offset unreachable, and landing past the end
        // would fight the reader's first scroll.
        const target = clampedScrollOffset(
          restoreTargetRef.current,
          height,
          layoutHeightRef.current,
        );
        scrollOffsetRef.current = target;
        scrollRef.current?.scrollTo({ y: target, animated: false });
        nearBottomRef.current =
          height - (target + layoutHeightRef.current) < 160 ||
          height <= layoutHeightRef.current;
        return;
      }
      if (initialPositionRef.current) {
        initialPositionRef.current = false;
        scrollRef.current?.scrollToEnd({ animated: false });
        return;
      }
      const current = latestPropsRef.current;
      if (current.running || current.streamingText) scheduleScrollToEnd(false);
    },
    [scheduleScrollToEnd],
  );

  // Your own appended message pins the view to the tail; assistant
  // and tool appends (and streaming tokens and tool steps) only
  // follow when the reader is already near the bottom.
  const previousMessageCountRef = useRef(chat.messages.length);
  useEffect(() => {
    const previous = previousMessageCountRef.current;
    previousMessageCountRef.current = chat.messages.length;
    if (chat.messages.length > previous) {
      const last = chat.messages[chat.messages.length - 1];
      if (last?.role === 'user') {
        nearBottomRef.current = true;
        scheduleScrollToEnd(true);
      } else {
        scheduleScrollToEnd(false);
      }
    }
  }, [chat.messages, scheduleScrollToEnd]);

  useEffect(() => {
    scheduleScrollToEnd(false);
  }, [props.streamingText, props.liveTools.length, scheduleScrollToEnd]);

  // Keep the latest messages visible when the keyboard opens.
  useEffect(() => {
    const sub = Keyboard.addListener('keyboardDidShow', () => {
      nearBottomRef.current = true;
      scheduleScrollToEnd(true);
    });
    return () => sub.remove();
  }, [scheduleScrollToEnd]);

  useEffect(
    () => () => {
      if (scrollTimerRef.current) clearTimeout(scrollTimerRef.current);
      if (scrollNotifyTimerRef.current) clearTimeout(scrollNotifyTimerRef.current);
      // Leaving without ever scrolling must not turn "no saved
      // position" into a saved offset of 0 on the next visit.
      if (hasSavedOffsetRef.current) {
        latestPropsRef.current.onScrollOffsetChange?.(scrollOffsetRef.current);
      }
    },
    [],
  );

  const handleModelSelect = useCallback((provider: AiProviderId, model: string | null): void => {
    latestPropsRef.current.onModelChange(provider, model);
    setModelSheetOpen(false);
  }, []);
  const handleModelSheetClose = useCallback((): void => {
    setModelSheetOpen(false);
  }, []);
  const handleModelSheetOpenSettings = useCallback((): void => {
    setModelSheetOpen(false);
    latestPropsRef.current.onOpenSettings();
  }, []);

  const attach = async (): Promise<void> => {
    try {
      const picked = await pickFiles();
      if (!picked || picked.length === 0) return;
      const seen = new Set(staged.map((p) => p.uri));
      changeStaged([...staged, ...picked.filter((p) => !seen.has(p.uri))]);
      setSendError(null);
    } catch {
      setSendError('انتخاب فایل ناموفق بود؛ دوباره تلاش کنید.');
    }
  };

  const send = async (): Promise<void> => {
    const text = draft.trim();
    if ((!text && staged.length === 0) || sending || props.running) return;
    // Clear the chatbox immediately; restore the captured text only
    // when sending itself fails (import/validation errors) and the
    // composer is still empty, never wait for the whole assistant
    // run to finish and never overwrite newer typing.
    const sentDraft = draftRef.current;
    const sentStaged = stagedRef.current;
    changeDraft('');
    changeStaged([]);
    setSending(true);
    setSendError(null);
    try {
      await props.onSend(text, sentStaged);
    } catch (e) {
      const current = latestPropsRef.current.getCurrentComposer?.() ?? {
        draft: draftRef.current,
        stagedCount: stagedRef.current.length,
      };
      const restore = failedSendRestore({
        currentDraft: current.draft,
        currentStagedCount: current.stagedCount,
        sentDraft,
        sentStaged,
      });
      if (restore.draft !== null) changeDraft(restore.draft);
      if (restore.staged !== null) changeStaged(restore.staged);
      setSendError(e instanceof Error ? e.message : String(e));
    } finally {
      setSending(false);
    }
  };

  const tierMeta = TIER_META[props.tier];
  const isEmptyChat = chat.messages.length === 0;

  useEffect(() => () => {
    if (newChatNoticeTimer.current) clearTimeout(newChatNoticeTimer.current);
  }, []);

  const pressNewChat = (): void => {
    if (isEmptyChat) {
      setNewChatNotice(true);
      if (newChatNoticeTimer.current) clearTimeout(newChatNoticeTimer.current);
      newChatNoticeTimer.current = setTimeout(() => setNewChatNotice(false), 2800);
      return;
    }
    props.onNewChat();
  };

  return (
    <KeyboardAvoidingView
      style={styles.root}
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
    >
      <View style={styles.header}>
        <Pressable
          accessibilityLabel="بازگشت"
          onPress={props.onBack}
          style={({ pressed }) => [styles.headerButton, pressed ? styles.headerButtonPressed : null]}
        >
          <ChevronRight size={22} color={theme.text} strokeWidth={2.2} />
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`مدل گفتگو: ${providerLabel}${modelLabel ? `، ${modelLabel}` : '، مدلی انتخاب نشده است'}؛ برای تغییر مدل لمس کنید`}
          accessibilityState={{ expanded: modelSheetOpen }}
          onPress={() => setModelSheetOpen(true)}
          style={({ pressed }) => [styles.headerModelButton, pressed ? styles.headerModelButtonPressed : null]}
        >
          <Text style={styles.headerTitle} numberOfLines={1}>{chat.title}</Text>
          <View style={styles.headerModelRow}>
            <View style={styles.modelPill}>
              <Text style={styles.headerSub} numberOfLines={1}>{providerLabel}</Text>
              <Text style={styles.headerSub}>·</Text>
              <Text style={styles.headerModel} numberOfLines={1}>
                {modelLabel ? ltr(modelLabel) : 'مدلی انتخاب نشده است'}
              </Text>
              <ChevronDown size={13} color={theme.muted} strokeWidth={2.2} />
            </View>
          </View>
        </Pressable>
        <Pressable
          accessibilityLabel="گفتگوی تازه"
          disabled={props.running}
          onPress={pressNewChat}
          style={({ pressed }) => [
            styles.headerButton,
            isEmptyChat ? styles.headerButtonDimmed : null,
            pressed ? styles.headerButtonPressed : null,
          ]}
        >
          <Plus size={20} color={theme.text} strokeWidth={2.2} />
        </Pressable>
        <Pressable
          accessibilityLabel="گفتگوهای قبلی"
          onPress={props.onOpenHistory}
          style={({ pressed }) => [styles.headerButton, pressed ? styles.headerButtonPressed : null]}
        >
          <History size={19} color={theme.text} strokeWidth={2} />
        </Pressable>
      </View>

      <ScrollView
        ref={scrollRef}
        contentContainerStyle={styles.messages}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        scrollEventThrottle={16}
        onScroll={handleScroll}
        onScrollBeginDrag={handleScrollBeginDrag}
        onLayout={handleScrollLayout}
        onContentSizeChange={handleContentSizeChange}
      >
        {turns.length === 0 && !showTrailing ? (
          <FadeRise>
            <View style={styles.empty}>
              <View style={styles.emptyIconWrap}>
                <Sparkles size={26} color={theme.accent} strokeWidth={1.8} />
              </View>
              <Text style={styles.emptyTitle}>دستیار کتابخانهٔ درس‌پک</Text>
              <Text style={styles.emptyHint}>
                کتابخانه‌ات را جست‌وجو می‌کند، متن فایل‌ها را می‌خواند و دسته‌بندی‌شان می‌کند. فایل
                تازه را هم با گیرهٔ کاغذ می‌توانی پیوست کنی تا به کتابخانه افزوده شود.
              </Text>
              <Text style={styles.suggestionsLabel}>پیشنهاد برای شروع</Text>
              <View style={styles.suggestionWrap}>
                {SUGGESTIONS.map((s) => (
                  <Pressable
                    key={s}
                    accessibilityRole="button"
                    accessibilityLabel={s}
                    disabled={props.running}
                    onPress={() => void props.onSend(s, []).catch((e: unknown) => {
                      setSendError(e instanceof Error ? e.message : String(e));
                    })}
                    style={({ pressed }) => [styles.suggestionRow, pressed ? styles.suggestionRowPressed : null]}
                  >
                    <Text style={styles.suggestionText}>{s}</Text>
                    <ChevronLeft size={16} color={theme.faint} strokeWidth={2.2} />
                  </Pressable>
                ))}
              </View>
            </View>
          </FadeRise>
        ) : null}

        <CompletedTurns turns={turns} theme={theme} styles={styles} />

        {showTrailing ? (
          <AssistantTurnView
            texts={trailingTexts}
            steps={NO_STEPS}
            liveSteps={props.liveTools}
            thinking={props.liveTools.length === 0 && !props.streamingText}
            theme={theme}
            styles={styles}
          />
        ) : null}
      </ScrollView>

      {sendError ? (
        <View style={styles.errorBar}>
          <Text style={[styles.errorBarText, { textAlign: alignFor(sendError) }]}>{sendError}</Text>
          <Pressable accessibilityRole="button" onPress={props.onOpenSettings} style={styles.errorBarButton}>
            <Text style={styles.errorBarButtonText}>تنظیمات</Text>
          </Pressable>
          <Pressable accessibilityLabel="بستن" onPress={() => setSendError(null)} style={styles.smallIconButton}>
            <X size={16} color={theme.muted} strokeWidth={2.2} />
          </Pressable>
        </View>
      ) : null}

      {tierMenuOpen ? (
        <Pressable
          accessibilityLabel="بستن منوی سطح دسترسی"
          onPress={() => setTierMenuOpen(false)}
          style={styles.menuBackdrop}
        />
      ) : null}

      <View style={styles.composerWrap}>
        {newChatNotice ? (
          <FadeRise rise={6}>
            <View style={styles.newChatNotice}>
              <Sparkles size={15} color={theme.accent} strokeWidth={2} />
              <Text style={styles.newChatNoticeText}>
                شما همین حالا در یک گفتگوی تازه هستید؛ پیامتان را بنویسید.
              </Text>
            </View>
          </FadeRise>
        ) : null}
        {staged.length > 0 ? (
          <View style={styles.stagedRow}>
            {staged.map((file) => (
              <FadeRise key={file.uri} rise={6} scaleFrom={0.9}>
                <View style={styles.stagedChip}>
                  <Text style={styles.stagedName} numberOfLines={1}>{ltr(file.name)}</Text>
                  <Pressable
                    accessibilityLabel="حذف پیوست"
                    disabled={props.running}
                    onPress={() => changeStaged(staged.filter((p) => p.uri !== file.uri))}
                    style={styles.stagedRemove}
                  >
                    <X size={13} color={theme.muted} strokeWidth={2.4} />
                  </Pressable>
                </View>
              </FadeRise>
            ))}
          </View>
        ) : null}

        <View style={styles.chatbox}>
          <View style={styles.inputRow}>
            {props.running ? (
              <Pressable accessibilityLabel="توقف دستیار" onPress={props.onStop} style={[styles.sendButton, styles.stopButton]}>
                <Square size={16} color={theme.danger} strokeWidth={2.2} />
              </Pressable>
            ) : (
              <Animated.View style={sendPop}>
                <Pressable
                  accessibilityLabel="ارسال"
                  disabled={(!draft.trim() && staged.length === 0) || sending}
                  onPress={() => void send()}
                  style={[styles.sendButton, !draft.trim() && staged.length === 0 ? styles.sendButtonDisabled : null]}
                >
                  <Send
                    size={17}
                    color={!draft.trim() && staged.length === 0 ? theme.faint : theme.onAccent}
                    strokeWidth={2.2}
                  />
                </Pressable>
              </Animated.View>
            )}
            <TextInput
              value={draft}
              onChangeText={changeDraft}
              placeholder="از دستیار بپرسید…"
              placeholderTextColor={theme.faint}
              multiline
              textAlign="right"
              textAlignVertical="top"
              style={styles.composerInput}
              onSubmitEditing={() => void send()}
            />
          </View>
          <View style={styles.chatboxActions}>
            <Animated.View style={attachPop}>
              <Pressable
                accessibilityLabel="پیوست کردن فایل"
                disabled={props.running || sending}
                onPress={() => void attach()}
                style={[styles.composerIconButton, staged.length > 0 ? styles.composerIconButtonActive : null]}
              >
                <Paperclip size={19} color={staged.length > 0 ? theme.accent : theme.muted} strokeWidth={2} />
              </Pressable>
            </Animated.View>
            <View style={styles.tierAnchor}>
              <Pressable
                accessibilityLabel={`سطح دسترسی: ${tierMeta.label}`}
                accessibilityState={{ expanded: tierMenuOpen }}
                onPress={() => setTierMenuOpen((open) => !open)}
                style={styles.tierButton}
              >
                <TierIcon tier={props.tier} size={15} color={tierColor(props.tier, theme)} />
                <Text style={styles.tierButtonText}>{tierMeta.label}</Text>
                <Animated.View
                  style={{
                    transform: [
                      {
                        rotate: chevAnim.interpolate({
                          inputRange: [0, 1],
                          outputRange: ['0deg', '180deg'],
                        }),
                      },
                    ],
                  }}
                >
                  <ChevronUp size={13} color={theme.muted} strokeWidth={2.2} />
                </Animated.View>
              </Pressable>
              {tierMenuOpen ? (
                <FadeRise rise={10} scaleFrom={0.92} style={styles.tierMenu}>
                  {TIER_ORDER.map((tier) => {
                    const active = props.tier === tier;
                    return (
                      <Pressable
                        key={tier}
                        accessibilityRole="radio"
                        accessibilityState={{ selected: active }}
                        onPress={() => {
                          props.onTierChange(tier);
                          setTierMenuOpen(false);
                        }}
                        style={[styles.tierMenuRow, active ? styles.tierMenuRowActive : null]}
                      >
                        <View style={[styles.tierMenuIcon, { backgroundColor: active ? theme.accentDim : theme.surface2 }]}>
                          <TierIcon tier={tier} size={16} color={tierColor(tier, theme)} />
                        </View>
                        <View style={styles.tierMenuTextWrap}>
                          <Text style={[styles.tierMenuLabel, active ? styles.tierMenuLabelActive : null]}>
                            {TIER_META[tier].label}
                          </Text>
                          <Text style={styles.tierMenuHint} numberOfLines={2}>{TIER_META[tier].hint}</Text>
                          <Text style={styles.tierMenuHint} numberOfLines={3}>{TIER_META[tier].riskLabel}</Text>
                        </View>
                        {active ? <Check size={16} color={theme.accent} strokeWidth={2.4} /> : null}
                      </Pressable>
                    );
                  })}
                </FadeRise>
              ) : null}
            </View>
            <View style={styles.actionsSpacer} />
          </View>
        </View>
      </View>

      <ModelPickerSheet
        visible={modelSheetOpen}
        settings={settings}
        initialModels={props.initialModels}
        initialFetchedAt={props.initialFetchedAt}
        onSelect={handleModelSelect}
        onClose={handleModelSheetClose}
        onOpenSettings={handleModelSheetOpenSettings}
      />
    </KeyboardAvoidingView>
  );
}

/**
 * Completed turns, isolated from the streaming tail: while a run
 * streams, this screen re-renders per token, but `turns` keeps its
 * identity between appends, so the memoized list bails out and the
 * history neither re-renders nor re-parses its Markdown.
 */
const CompletedTurns = memo(function CompletedTurns({
  turns,
  theme,
  styles,
}: {
  turns: readonly Turn[];
  theme: ThemeTokens;
  styles: ReturnType<typeof createStyles>;
}): JSX.Element {
  return (
    <>
      {turns.map((turn) =>
        turn.kind === 'user' ? (
          <FadeRise key={turn.key} rise={8}>
            <UserTurnView content={turn.msg.content ?? ''} styles={styles} />
          </FadeRise>
        ) : (
          <FadeRise key={turn.key} rise={8}>
            <AssistantTurnView
              texts={turn.texts}
              steps={turn.steps}
              liveSteps={NO_LIVE_STEPS}
              theme={theme}
              styles={styles}
            />
          </FadeRise>
        ),
      )}
    </>
  );
});

const UserTurnView = memo(function UserTurnView({
  content,
  styles,
}: {
  content: string;
  styles: ReturnType<typeof createStyles>;
}): JSX.Element {
  return (
    <View style={styles.userRow}>
      <View style={styles.userBubble}>
        <Text selectable style={[styles.userText, { textAlign: alignFor(content) }]}>
          {content}
        </Text>
      </View>
    </View>
  );
});

const AssistantTurnView = memo(function AssistantTurnView({
  texts,
  steps,
  liveSteps,
  thinking,
  theme,
  styles,
}: {
  texts: readonly string[];
  steps: readonly Step[];
  liveSteps: readonly AiLiveTool[];
  thinking?: boolean;
  theme: ThemeTokens;
  styles: ReturnType<typeof createStyles>;
}): JSX.Element {
  const hasSteps = steps.length > 0 || liveSteps.length > 0;
  return (
    <View style={styles.turnRow}>
      <View style={styles.turnSpine} />
      <View style={styles.turnBody}>
        {hasSteps || thinking ? (
          <View style={styles.steps}>
            {thinking ? (
              <View style={styles.stepRow}>
                <ThinkingDots color={theme.accent} />
                <Text style={styles.stepLabel}>دستیار در حال فکر کردن است</Text>
              </View>
            ) : null}
            {steps.map((step, stepIndex) => (
              <FadeRise key={step.id} delay={Math.min(stepIndex * 50, 250)} rise={8}>
              <View style={styles.stepRow}>
                {step.summary.isError ? (
                  <X size={15} color={theme.danger} strokeWidth={2.4} />
                ) : (
                  <Check size={15} color={theme.success} strokeWidth={2.4} />
                )}
                <View style={styles.stepTextWrap}>
                  <Text style={styles.stepLabel}>{TOOL_MAP.get(step.name)?.labelFa ?? step.name}</Text>
                  {step.summary.headline ? (
                    <Text
                      selectable
                      style={[
                        styles.stepHeadline,
                        { textAlign: alignFor(step.summary.headline) },
                      ]}
                    >
                      {step.summary.headline}
                    </Text>
                  ) : null}
                  {step.summary.lines.map((line, i) => (
                    <Text
                      key={i}
                      selectable
                      numberOfLines={3}
                      style={[styles.stepLine, { textAlign: alignFor(line) }]}
                    >
                      {/^[A-Za-z0-9_]/.test(line) ? ltr(line) : line}
                    </Text>
                  ))}
                </View>
              </View>
              </FadeRise>
            ))}
            {liveSteps.map((step) => (
              <View key={step.id} style={styles.stepRow}>
                {step.status === 'error' ? (
                  <X size={15} color={theme.danger} strokeWidth={2.4} />
                ) : (
                  <ActivityIndicator size="small" color={theme.accent} />
                )}
                <View style={styles.stepTextWrap}>
                  <Text style={styles.stepLabel}>{TOOL_MAP.get(step.name)?.labelFa ?? step.name}</Text>
                </View>
              </View>
            ))}
          </View>
        ) : null}
        {texts.map((text, i) => (
          <MarkdownText key={i} text={text} />
        ))}
      </View>
    </View>
  );
});

function createStyles(theme: ThemeTokens) {
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: theme.background },
    header: {
      flexDirection: 'row-reverse',
      alignItems: 'center',
      paddingHorizontal: theme.spacing.sm,
      paddingVertical: theme.spacing.xs,
      borderBottomColor: theme.borderSoft,
      borderBottomWidth: 1,
    },
    headerButton: {
      width: 44,
      height: 44,
      borderRadius: theme.radius.pill,
      alignItems: 'center',
      justifyContent: 'center',
    },
    headerButtonPressed: { backgroundColor: theme.surface2 },
    headerButtonDimmed: { opacity: 0.4 },
    headerModelButton: {
      flex: 1,
      minHeight: 48,
      justifyContent: 'center',
      paddingHorizontal: theme.spacing.sm,
      borderRadius: theme.radius.md,
      gap: 2,
    },
    headerModelButtonPressed: { opacity: 0.7 },
    headerTitle: {
      color: theme.text,
      fontFamily: theme.font.semiBold,
      fontSize: 15,
      textAlign: 'right',
    },
    headerModelRow: {
      flexDirection: 'row-reverse',
      alignSelf: 'stretch',
    },
    modelPill: {
      flexDirection: 'row-reverse',
      alignItems: 'center',
      gap: 4,
      maxWidth: '100%',
      backgroundColor: theme.surface2,
      borderRadius: theme.radius.pill,
      paddingHorizontal: theme.spacing.sm,
      paddingVertical: 3,
    },
    headerSub: {
      color: theme.muted,
      fontFamily: theme.font.regular,
      fontSize: 11,
      textAlign: 'right',
    },
    headerModel: {
      flexShrink: 1,
      color: theme.text,
      fontFamily: theme.font.regular,
      fontSize: 11,
      textAlign: 'left',
    },
    messages: {
      paddingHorizontal: theme.spacing.md,
      paddingVertical: theme.spacing.md,
      gap: theme.spacing.md,
      paddingBottom: theme.spacing.lg,
    },
    empty: {
      alignItems: 'center',
      gap: theme.spacing.sm,
      paddingTop: theme.spacing.lg,
      paddingHorizontal: theme.spacing.sm,
    },
    emptyIconWrap: {
      width: 56,
      height: 56,
      borderRadius: theme.radius.pill,
      backgroundColor: theme.accentDim,
      alignItems: 'center',
      justifyContent: 'center',
    },
    emptyTitle: {
      color: theme.text,
      fontFamily: theme.font.semiBold,
      fontSize: 17,
      textAlign: 'center',
    },
    emptyHint: {
      color: theme.muted,
      fontFamily: theme.font.regular,
      fontSize: 13,
      lineHeight: 23,
      textAlign: 'center',
    },
    suggestionsLabel: {
      alignSelf: 'stretch',
      color: theme.muted,
      fontFamily: theme.font.medium,
      fontSize: 12.5,
      lineHeight: 21,
      textAlign: 'right',
      marginTop: theme.spacing.md,
    },
    suggestionWrap: { alignSelf: 'stretch', gap: theme.spacing.xs, marginTop: theme.spacing.xs },
    suggestionRow: {
      flexDirection: 'row-reverse',
      alignItems: 'center',
      gap: theme.spacing.sm,
      minHeight: 52,
      backgroundColor: theme.surface,
      borderWidth: 1,
      borderColor: theme.borderSoft,
      borderRadius: theme.radius.md,
      paddingHorizontal: theme.spacing.md,
      paddingVertical: theme.spacing.sm,
    },
    suggestionRowPressed: { backgroundColor: theme.surface2 },
    suggestionText: {
      flex: 1,
      color: theme.text,
      fontFamily: theme.font.regular,
      fontSize: 13,
      lineHeight: 22,
      textAlign: 'right',
    },
    userRow: { flexDirection: 'row-reverse', justifyContent: 'flex-start' },
    userBubble: {
      maxWidth: '86%',
      backgroundColor: theme.primary,
      borderRadius: theme.radius.lg,
      borderBottomLeftRadius: theme.radius.sm,
      paddingHorizontal: theme.spacing.md,
      paddingVertical: theme.spacing.sm,
    },
    userText: {
      color: theme.onPrimary,
      fontFamily: theme.font.regular,
      fontSize: 14,
      lineHeight: 24,
    },
    turnRow: {
      flexDirection: 'row-reverse',
      alignItems: 'stretch',
      gap: theme.spacing.sm,
    },
    turnSpine: {
      width: 3,
      borderRadius: 2,
      backgroundColor: theme.accentDim,
    },
    turnBody: { flex: 1, gap: theme.spacing.xs },
    assistantText: {
      color: theme.text,
      fontFamily: theme.font.regular,
      fontSize: 14.5,
      lineHeight: 25,
    },
    steps: {
      borderTopColor: theme.borderSoft,
      borderTopWidth: 1,
      marginTop: theme.spacing.xs,
      paddingTop: theme.spacing.sm,
      gap: theme.spacing.sm,
    },
    stepRow: {
      flexDirection: 'row-reverse',
      alignItems: 'flex-start',
      gap: theme.spacing.sm,
    },
    stepTextWrap: { flex: 1 },
    stepLabel: {
      color: theme.muted,
      fontFamily: theme.font.medium,
      fontSize: 12,
      textAlign: 'right',
    },
    stepHeadline: {
      color: theme.text,
      fontFamily: theme.font.regular,
      fontSize: 13.5,
      lineHeight: 22,
      marginTop: 1,
    },
    stepLine: {
      color: theme.muted,
      fontFamily: theme.font.regular,
      fontSize: 12.5,
      lineHeight: 20,
      marginTop: 1,
    },
    errorBar: {
      flexDirection: 'row-reverse',
      alignItems: 'center',
      gap: theme.spacing.sm,
      marginHorizontal: theme.spacing.md,
      marginBottom: theme.spacing.xs,
      backgroundColor: theme.dangerBg,
      borderRadius: theme.radius.md,
      paddingHorizontal: theme.spacing.md,
      paddingVertical: theme.spacing.sm,
    },
    errorBarText: {
      flex: 1,
      color: theme.danger,
      fontFamily: theme.font.regular,
      fontSize: 12.5,
      lineHeight: 20,
    },
    errorBarButton: { minHeight: 36, justifyContent: 'center', paddingHorizontal: theme.spacing.sm },
    errorBarButtonText: {
      color: theme.danger,
      fontFamily: theme.font.semiBold,
      fontSize: 13,
    },
    smallIconButton: { padding: theme.spacing.xs },
    menuBackdrop: {
      position: 'absolute',
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      zIndex: 20,
    },
    composerWrap: {
      position: 'relative',
      borderTopColor: theme.borderSoft,
      borderTopWidth: 1,
      paddingHorizontal: theme.spacing.md,
      paddingTop: theme.spacing.sm,
      paddingBottom: theme.spacing.sm,
      backgroundColor: theme.background,
      zIndex: 21,
    },
    tierAnchor: { position: 'relative' },
    tierMenu: {
      position: 'absolute',
      bottom: '100%',
      marginBottom: theme.spacing.xs,
      right: 0,
      width: 264,
      backgroundColor: theme.surface,
      borderRadius: theme.radius.lg,
      borderWidth: 1,
      borderColor: theme.border,
      padding: theme.spacing.xs,
      shadowColor: theme.text,
      shadowOpacity: 0.2,
      shadowRadius: 14,
      shadowOffset: { width: 0, height: 6 },
      elevation: 10,
      zIndex: 30,
    },
    tierMenuRow: {
      flexDirection: 'row-reverse',
      alignItems: 'center',
      gap: theme.spacing.sm,
      paddingVertical: 6,
      paddingHorizontal: theme.spacing.xs,
      borderRadius: theme.radius.md,
    },
    tierMenuRowActive: { backgroundColor: theme.surface2 },
    tierMenuIcon: {
      width: 30,
      height: 30,
      borderRadius: theme.radius.pill,
      alignItems: 'center',
      justifyContent: 'center',
    },
    tierMenuTextWrap: { flex: 1 },
    tierMenuLabel: {
      color: theme.muted,
      fontFamily: theme.font.medium,
      fontSize: 13,
      textAlign: 'right',
    },
    tierMenuLabelActive: { color: theme.text },
    tierMenuHint: {
      color: theme.faint,
      fontFamily: theme.font.regular,
      fontSize: 11.5,
      lineHeight: 18,
      textAlign: 'right',
      marginTop: 1,
    },
    stagedRow: {
      flexDirection: 'row-reverse',
      flexWrap: 'wrap',
      gap: theme.spacing.xs,
      marginBottom: theme.spacing.xs,
    },
    stagedChip: {
      flexDirection: 'row-reverse',
      alignItems: 'center',
      gap: 2,
      backgroundColor: theme.surface2,
      borderRadius: theme.radius.pill,
      paddingHorizontal: theme.spacing.sm,
      paddingVertical: 4,
      maxWidth: '100%',
    },
    stagedName: {
      color: theme.text,
      fontFamily: theme.font.regular,
      fontSize: 12,
      maxWidth: 180,
    },
    stagedRemove: { padding: 3 },
    chatbox: {
      backgroundColor: theme.surface,
      borderColor: theme.border,
      borderWidth: 1,
      borderRadius: theme.radius.lg,
      paddingHorizontal: theme.spacing.sm,
      paddingTop: theme.spacing.xs,
      paddingBottom: theme.spacing.xs,
    },
    inputRow: {
      flexDirection: 'row-reverse',
      alignItems: 'flex-end',
      gap: theme.spacing.sm,
    },
    chatboxActions: {
      flexDirection: 'row-reverse',
      alignItems: 'center',
      gap: theme.spacing.xs,
      borderTopColor: theme.borderSoft,
      borderTopWidth: 1,
      marginTop: theme.spacing.xs,
      paddingTop: theme.spacing.xs,
    },
    actionsSpacer: { flex: 1 },
    composerIconButton: {
      width: 38,
      height: 38,
      borderRadius: theme.radius.pill,
      alignItems: 'center',
      justifyContent: 'center',
    },
    composerIconButtonActive: { backgroundColor: theme.accentDim },
    newChatNotice: {
      flexDirection: 'row-reverse',
      alignItems: 'center',
      gap: theme.spacing.sm,
      backgroundColor: theme.accentDim,
      borderRadius: theme.radius.md,
      paddingHorizontal: theme.spacing.md,
      paddingVertical: theme.spacing.sm,
      marginBottom: theme.spacing.xs,
    },
    newChatNoticeText: {
      flex: 1,
      color: theme.text,
      fontFamily: theme.font.medium,
      fontSize: 12.5,
      lineHeight: 20,
      textAlign: 'right',
    },
    composerInput: {
      flex: 1,
      minHeight: 44,
      maxHeight: 120,
      paddingHorizontal: theme.spacing.xs,
      paddingTop: theme.spacing.sm,
      paddingBottom: theme.spacing.xs,
      color: theme.text,
      fontFamily: theme.font.regular,
      fontSize: 14,
      lineHeight: 22,
      textAlign: 'right',
    },
    tierButton: {
      flexDirection: 'row-reverse',
      alignItems: 'center',
      gap: 4,
      minHeight: 38,
      paddingHorizontal: theme.spacing.sm,
      borderRadius: theme.radius.pill,
      backgroundColor: theme.surface2,
    },
    tierButtonText: {
      color: theme.text,
      fontFamily: theme.font.medium,
      fontSize: 12,
    },
    sendButton: {
      width: 40,
      height: 40,
      marginBottom: 2,
      borderRadius: theme.radius.pill,
      backgroundColor: theme.accent,
      alignItems: 'center',
      justifyContent: 'center',
    },
    sendButtonDisabled: { backgroundColor: theme.surface2 },
    stopButton: { backgroundColor: theme.dangerBg },
  });
}
