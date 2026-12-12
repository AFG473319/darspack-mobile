/**
 * AI chat screen (صفحهٔ گفتگو با دستیار): one conversation with the
 * in-app assistant. The agent loop runs here with injected tool
 * execution (App-owned) and confirmation/PIN UI owned by this screen:
 * confirmations render as cards above the composer, and the sync PIN
 * is typed into a sheet that hands it straight to the executor —
 * it never enters chat history or model context. Text streams into
 * an ephemeral bubble; persisted messages come from App state.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { JSX } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  type ScrollViewInstance,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import {
  Check,
  ChevronRight,
  History,
  KeyRound,
  Plus,
  Send,
  Settings as SettingsIcon,
  Sparkles,
  Square,
  Wrench,
  X,
} from 'lucide-react-native';
import { runAgentTurn, type AgentEvent } from '../ai/agent';
import { TOOL_MAP } from '../ai/tools';
import { needsConfirmation } from '../ai/tools';
import type { AiAccessTier, AiChat, AiChatMessage, AiSettings, ToolCall } from '../ai/types';
import { newAiId } from '../ai/types';
import { persianDigits } from '../core/normalize';
import { AnimatedPressable, FadeRise } from './motion';
import { useTheme } from './ThemeContext';
import type { ThemeTokens } from './theme';

export interface AiChatScreenProps {
  chat: AiChat;
  settings: AiSettings;
  /** Effective tier for this chat (per-chat override or the default). */
  tier: AiAccessTier;
  onTierChange: (tier: AiAccessTier | null) => void;
  onBack: () => void;
  onOpenHistory: () => void;
  onNewChat: () => void;
  onOpenSettings: () => void;
  /** Provider key for the active provider (secure store), or null. */
  getApiKey: () => Promise<string | null>;
  /** Run one tool through the App-owned library executor (bound to this chat). */
  executeTool: (call: ToolCall) => Promise<unknown>;
  /** Persian summary lines for a confirmation card, when known. */
  describeTool: (call: ToolCall) => string[] | null;
  /** App calls this to register the sync-PIN prompt used by prepare_sync. */
  onRegisterPinRequester: (fn: (() => Promise<string | null>) | null) => void;
  /** Persist newly appended messages (App merges into chat state). */
  onMessagesAppended: (chatId: string, messages: readonly AiChatMessage[]) => void;
}

interface PendingConfirm {
  call: ToolCall;
  lines: string[] | null;
  resolve: (allowed: boolean) => void;
}

interface LiveTool {
  call: ToolCall;
  status: 'running' | 'error';
  summary?: string;
}

const TIER_CHIPS: Array<{ tier: AiAccessTier; label: string }> = [
  { tier: 'strict', label: 'سخت‌گیر' },
  { tier: 'auto', label: 'خودکار' },
  { tier: 'full', label: 'دسترسی کامل' },
];

const SUGGESTIONS: readonly string[] = [
  'کتابخانه‌ام را خلاصه کن؛ چند فایل و چند درس دارم؟',
  'فایل‌های بدون درس را پیدا کن و برایشان دسته‌بندی پیشنهاد بده.',
  'جزوه‌های فصل ۳ ریاضی را پیدا کن و سرفصل‌هایشان را بگو.',
];

function toolLabel(name: string): string {
  return TOOL_MAP.get(name)?.labelFa ?? name;
}

function clip(text: string, max = 220): string {
  const chars = Array.from(text);
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : text;
}

/** Short human summary of a stored tool result for the activity row. */
function toolResultSummary(content: string | undefined): { text: string; isError: boolean } {
  if (!content) return { text: '', isError: false };
  try {
    const parsed: unknown = JSON.parse(content);
    if (parsed && typeof parsed === 'object' && 'error' in (parsed as Record<string, unknown>)) {
      const err = (parsed as Record<string, unknown>).error;
      return { text: clip(typeof err === 'string' ? err : JSON.stringify(err)), isError: true };
    }
    return { text: clip(content), isError: false };
  } catch {
    return { text: clip(content), isError: false };
  }
}

export function AiChatScreen(props: AiChatScreenProps): JSX.Element {
  const { theme } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const { chat, settings } = props;

  const [draft, setDraft] = useState('');
  const [running, setRunning] = useState(false);
  const [streamText, setStreamText] = useState('');
  const [liveTools, setLiveTools] = useState<LiveTool[]>([]);
  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirm | null>(null);
  const [pinText, setPinText] = useState('');
  const [pinOpen, setPinOpen] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [expandedTools, setExpandedTools] = useState<ReadonlySet<string>>(new Set());

  const scrollRef = useRef<ScrollViewInstance | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const historyRef = useRef<AiChatMessage[]>(chat.messages);
  const streamRef = useRef('');
  const confirmResolveRef = useRef<((allowed: boolean) => void) | null>(null);
  const pinResolveRef = useRef<((pin: string | null) => void) | null>(null);
  const propsRef = useRef(props);
  propsRef.current = props;
  const chatIdRef = useRef(chat.id);
  chatIdRef.current = chat.id;

  // Keep the local history mirror aligned when idle (chat switches,
  // renames, external appends from a completed turn).
  useEffect(() => {
    if (!abortRef.current) historyRef.current = chat.messages;
  }, [chat.id, chat.messages]);

  useEffect(() => {
    scrollRef.current?.scrollToEnd({ animated: true });
  }, [chat.messages.length, streamText, pendingConfirm, liveTools.length, pinOpen]);

  // Register the PIN prompt for the executor's prepare_sync.
  useEffect(() => {
    const requester = (): Promise<string | null> =>
      new Promise((resolve) => {
        pinResolveRef.current = resolve;
        setPinText('');
        setPinOpen(true);
      });
    propsRef.current.onRegisterPinRequester(requester);
    return () => {
      pinResolveRef.current?.(null);
      pinResolveRef.current = null;
      setPinOpen(false);
      propsRef.current.onRegisterPinRequester(null);
    };
  }, []);

  const answerConfirm = (allowed: boolean): void => {
    const resolve = confirmResolveRef.current;
    confirmResolveRef.current = null;
    setPendingConfirm(null);
    resolve?.(allowed);
  };

  const answerPin = (pin: string | null): void => {
    const resolve = pinResolveRef.current;
    pinResolveRef.current = null;
    setPinOpen(false);
    setPinText('');
    resolve?.(pin && pin.trim() ? pin.trim() : null);
  };

  const stopRun = (): void => {
    abortRef.current?.abort();
    answerConfirm(false);
    if (pinResolveRef.current) answerPin(null);
  };

  const appendLocal = (msgs: readonly AiChatMessage[]): void => {
    historyRef.current = [...historyRef.current, ...msgs];
    propsRef.current.onMessagesAppended(chatIdRef.current, msgs);
  };

  const handleEvent = (event: AgentEvent): void => {
    if (event.type === 'tool-start') {
      streamRef.current = '';
      setStreamText('');
      setLiveTools((prev) => [...prev.filter((t) => t.call.id !== event.call.id), { call: event.call, status: 'running' }]);
    } else if (event.type === 'tool-done') {
      setLiveTools((prev) =>
        prev.map((t) => (t.call.id === event.call.id ? { ...t, status: event.ok ? 'running' : 'error', summary: event.summary } : t)),
      );
      if (!event.ok) {
        setTimeout(() => setLiveTools((prev) => prev.filter((t) => t.call.id !== event.call.id)), 4000);
      }
    } else {
      setLiveTools((prev) => prev.filter((t) => t.call.id !== event.call.id));
    }
  };

  const send = async (rawText: string): Promise<void> => {
    const text = rawText.trim();
    if (!text || running) return;
    const model = settings.provider === 'openrouter' ? settings.openrouterModel : settings.googleModel;
    if (!model) {
      setSendError('مدلی انتخاب نشده است. از تنظیمات، مدل را انتخاب کنید.');
      return;
    }
    const apiKey = await propsRef.current.getApiKey();
    if (!apiKey) {
      setSendError('کلید API وارد نشده است. از تنظیمات کلید ارائه‌دهنده را وارد کنید.');
      return;
    }
    setSendError(null);
    setDraft('');
    const controller = new AbortController();
    abortRef.current = controller;
    setRunning(true);
    streamRef.current = '';
    setStreamText('');
    setLiveTools([]);

    const userMsg: AiChatMessage = { id: newAiId('msg'), role: 'user', content: text, ts: Date.now() };
    appendLocal([userMsg]);

    const authorize = (call: ToolCall): Promise<boolean> => {
      const def = TOOL_MAP.get(call.name);
      if (!def || !needsConfirmation(propsRef.current.tier, def.category)) {
        return Promise.resolve(true);
      }
      return new Promise<boolean>((resolve) => {
        confirmResolveRef.current = resolve;
        let lines: string[] | null = null;
        try {
          lines = propsRef.current.describeTool(call);
        } catch {
          lines = null;
        }
        setPendingConfirm({ call, lines, resolve });
      });
    };

    try {
      await runAgentTurn(historyRef.current, {
        provider: settings.provider,
        model,
        apiKey,
        tier: propsRef.current.tier,
        signal: controller.signal,
        executeTool: (call) => propsRef.current.executeTool(call),
        authorize,
        onTextDelta: (delta) => {
          streamRef.current += delta;
          setStreamText(streamRef.current);
        },
        onEvent: handleEvent,
        onAppend: (msg) => {
          if (msg.role === 'assistant') {
            streamRef.current = '';
            setStreamText('');
          }
          appendLocal([msg]);
        },
      });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      appendLocal([
        {
          id: newAiId('msg'),
          role: 'assistant',
          content: `ارسال پیام ناموفق بود.\n\n${message}`,
          ts: Date.now(),
        },
      ]);
    } finally {
      abortRef.current = null;
      setRunning(false);
      setLiveTools([]);
      setPendingConfirm(null);
      confirmResolveRef.current = null;
    }
  };

  const modelLabel =
    settings.provider === 'openrouter' ? settings.openrouterModel : settings.googleModel;
  const providerLabel = settings.provider === 'openrouter' ? 'OpenRouter' : 'Google AI Studio';
  const confirmDef = pendingConfirm ? TOOL_MAP.get(pendingConfirm.call.name) : undefined;

  return (
    <KeyboardAvoidingView
      style={styles.root}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <View style={styles.header}>
        <AnimatedPressable accessibilityLabel="بازگشت" onPress={props.onBack} style={styles.headerButton}>
          <ChevronRight size={22} color={theme.text} strokeWidth={2.2} />
        </AnimatedPressable>
        <View style={styles.headerTextWrap}>
          <Text style={styles.headerTitle} numberOfLines={1}>{chat.title}</Text>
          <Text style={styles.headerSub} numberOfLines={1}>
            {providerLabel}
            {modelLabel ? ` · ${modelLabel}` : ' · مدلی انتخاب نشده'}
          </Text>
        </View>
        <AnimatedPressable accessibilityLabel="گفتگوهای قبلی" onPress={props.onOpenHistory} style={styles.headerButton}>
          <History size={19} color={theme.text} strokeWidth={2} />
        </AnimatedPressable>
        <AnimatedPressable accessibilityLabel="گفتگوی تازه" onPress={props.onNewChat} style={styles.headerButton}>
          <Plus size={20} color={theme.text} strokeWidth={2.2} />
        </AnimatedPressable>
      </View>

      <View style={styles.tierRow}>
        <Text style={styles.tierLabel}>سطح دسترسی:</Text>
        {TIER_CHIPS.map((chip) => {
          const active = props.tier === chip.tier;
          const isOverride = chat.tier !== null && chat.tier === chip.tier;
          const isDefault = chat.tier === null && settings.defaultTier === chip.tier;
          return (
            <Pressable
              key={chip.tier}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              onPress={() => props.onTierChange(isDefault ? props.tier : chip.tier)}
              style={[styles.tierChip, active ? styles.tierChipActive : null]}
            >
              <Text style={[styles.tierChipText, active ? styles.tierChipTextActive : null]}>
                {chip.label}
                {isOverride ? ' *' : ''}
              </Text>
            </Pressable>
          );
        })}
        <AnimatedPressable accessibilityLabel="تنظیمات دستیار" onPress={props.onOpenSettings} style={styles.headerButtonSmall}>
          <SettingsIcon size={17} color={theme.muted} strokeWidth={2} />
        </AnimatedPressable>
      </View>

      <ScrollView
        ref={scrollRef}
        contentContainerStyle={styles.messages}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
      >
        {chat.messages.length === 0 && !streamText ? (
          <FadeRise>
            <View style={styles.emptyCard}>
              <Sparkles size={28} color={theme.accent} strokeWidth={1.8} />
              <Text style={styles.emptyTitle}>دستیار کتابخانهٔ درس‌پک</Text>
              <Text style={styles.emptyHint}>
                کتابخانه‌ات را جست‌وجو می‌کند، متن فایل‌ها را می‌خواند، دسته‌بندی و ویرایش می‌کند و با
                اجازهٔ تو از پوشه‌های گوشی هم فایل می‌آورد. سطح «سخت‌گیر» یعنی هر ویرایشی اول از تو
                تأیید می‌گیرد.
              </Text>
              <View style={styles.suggestionWrap}>
                {SUGGESTIONS.map((s) => (
                  <Pressable
                    key={s}
                    accessibilityRole="button"
                    onPress={() => void send(s)}
                    style={styles.suggestionChip}
                  >
                    <Text style={styles.suggestionText}>{s}</Text>
                  </Pressable>
                ))}
              </View>
            </View>
          </FadeRise>
        ) : null}

        {chat.messages.map((msg) => {
          if (msg.role === 'tool') {
            const summary = toolResultSummary(msg.content);
            const expanded = expandedTools.has(msg.id);
            return (
              <FadeRise key={msg.id} rise={8}>
                <Pressable
                  accessibilityRole="button"
                  onPress={() =>
                    setExpandedTools((prev) => {
                      const next = new Set(prev);
                      if (next.has(msg.id)) next.delete(msg.id);
                      else next.add(msg.id);
                      return next;
                    })
                  }
                  style={[styles.toolRow, summary.isError ? styles.toolRowError : null]}
                >
                  <Wrench size={14} color={summary.isError ? theme.danger : theme.muted} strokeWidth={2} />
                  <View style={styles.toolTextWrap}>
                    <Text style={styles.toolTitle}>{toolLabel(msg.name ?? '')}</Text>
                    {summary.text ? (
                      <Text style={styles.toolSummary} numberOfLines={expanded ? undefined : 2}>
                        {summary.text}
                      </Text>
                    ) : null}
                    {expanded && msg.content ? (
                      <Text selectable style={styles.toolFull}>{msg.content}</Text>
                    ) : null}
                  </View>
                </Pressable>
              </FadeRise>
            );
          }
          const isUser = msg.role === 'user';
          return (
            <FadeRise key={msg.id} rise={8}>
              <View style={[styles.bubbleRow, isUser ? styles.bubbleRowUser : styles.bubbleRowAssistant]}>
                <View style={[styles.bubble, isUser ? styles.bubbleUser : styles.bubbleAssistant]}>
                  <Text selectable style={[styles.bubbleText, isUser ? styles.bubbleTextUser : null]}>
                    {msg.content ?? ''}
                  </Text>
                </View>
              </View>
            </FadeRise>
          );
        })}

        {streamText ? (
          <View style={[styles.bubbleRow, styles.bubbleRowAssistant]}>
            <View style={[styles.bubble, styles.bubbleAssistant]}>
              <Text selectable style={styles.bubbleText}>{streamText}</Text>
            </View>
          </View>
        ) : null}

        {liveTools.map((tool) => (
          <View key={tool.call.id} style={styles.liveToolRow}>
            <ActivityIndicator size="small" color={theme.accent} />
            <Text style={styles.liveToolText}>
              {toolLabel(tool.call.name)}
              {tool.summary ? ` — ${tool.summary}` : '…'}
            </Text>
          </View>
        ))}

        {running && !pendingConfirm && !pinOpen && liveTools.length === 0 && !streamText ? (
          <View style={styles.liveToolRow}>
            <ActivityIndicator size="small" color={theme.accent} />
            <Text style={styles.liveToolText}>دستیار در حال فکر کردن است…</Text>
          </View>
        ) : null}
      </ScrollView>

      {sendError ? (
        <View style={styles.errorBar}>
          <Text style={styles.errorBarText}>{sendError}</Text>
          <Pressable accessibilityRole="button" onPress={props.onOpenSettings} style={styles.errorBarButton}>
            <Text style={styles.errorBarButtonText}>تنظیمات</Text>
          </Pressable>
          <Pressable accessibilityLabel="بستن" onPress={() => setSendError(null)} style={styles.smallIconButton}>
            <X size={16} color={theme.muted} strokeWidth={2.2} />
          </Pressable>
        </View>
      ) : null}

      {pendingConfirm ? (
        <FadeRise rise={10}>
          <View style={styles.confirmCard}>
            <Text style={styles.confirmTitle}>
              تأیید: {confirmDef?.labelFa ?? toolLabel(pendingConfirm.call.name)}
            </Text>
            {pendingConfirm.lines && pendingConfirm.lines.length > 0 ? (
              pendingConfirm.lines.map((line, i) => (
                <Text key={i} style={styles.confirmLine} numberOfLines={4}>{line}</Text>
              ))
            ) : (
              <Text style={styles.confirmLine} numberOfLines={6}>
                {clip(JSON.stringify(pendingConfirm.call.args ?? {}, null, 1), 500)}
              </Text>
            )}
            <View style={styles.confirmButtons}>
              <Pressable
                accessibilityRole="button"
                onPress={() => answerConfirm(true)}
                style={[styles.confirmButton, styles.confirmButtonYes]}
              >
                <Check size={16} color={theme.onAccent} strokeWidth={2.4} />
                <Text style={styles.confirmButtonYesText}>انجام بده</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                onPress={() => answerConfirm(false)}
                style={[styles.confirmButton, styles.confirmButtonNo]}
              >
                <X size={16} color={theme.danger} strokeWidth={2.4} />
                <Text style={styles.confirmButtonNoText}>نه، انجام نده</Text>
              </Pressable>
            </View>
          </View>
        </FadeRise>
      ) : null}

      {pinOpen ? (
        <FadeRise rise={10}>
          <View style={styles.confirmCard}>
            <View style={styles.pinTitleRow}>
              <KeyRound size={17} color={theme.accent} strokeWidth={2} />
              <Text style={styles.confirmTitle}>پین همگام‌سازی</Text>
            </View>
            <Text style={styles.confirmLine}>
              پین پنجرهٔ اشتراک‌گذاری رایانه را اینجا وارد کنید. پین فقط برای همین همگام‌سازی استفاده
              می‌شود، ذخیره نمی‌شود و به مدل هم نشان داده نمی‌شود.
            </Text>
            <TextInput
              value={pinText}
              onChangeText={setPinText}
              placeholder="پین رایانه…"
              placeholderTextColor={theme.faint}
              secureTextEntry
              keyboardType="number-pad"
              autoCapitalize="none"
              autoCorrect={false}
              textAlign="center"
              style={styles.pinInput}
            />
            <View style={styles.confirmButtons}>
              <Pressable
                accessibilityRole="button"
                disabled={!pinText.trim()}
                onPress={() => answerPin(pinText)}
                style={[styles.confirmButton, styles.confirmButtonYes, !pinText.trim() ? styles.confirmButtonDisabled : null]}
              >
                <Check size={16} color={theme.onAccent} strokeWidth={2.4} />
                <Text style={styles.confirmButtonYesText}>ادامه</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                onPress={() => answerPin(null)}
                style={[styles.confirmButton, styles.confirmButtonNo]}
              >
                <X size={16} color={theme.danger} strokeWidth={2.4} />
                <Text style={styles.confirmButtonNoText}>لغو همگام‌سازی</Text>
              </Pressable>
            </View>
          </View>
        </FadeRise>
      ) : null}

      <View style={styles.composerRow}>
        <TextInput
          value={draft}
          onChangeText={setDraft}
          placeholder="از دستیار بپرسید… مثلاً فایل‌های فصل ۳ ریاضی را پیدا کن"
          placeholderTextColor={theme.faint}
          multiline
          textAlign="right"
          editable={!running}
          style={styles.composerInput}
          onSubmitEditing={() => void send(draft)}
        />
        {running ? (
          <Pressable accessibilityLabel="توقف" onPress={stopRun} style={[styles.sendButton, styles.stopButton]}>
            <Square size={17} color={theme.danger} strokeWidth={2.2} />
          </Pressable>
        ) : (
          <Pressable
            accessibilityLabel="ارسال"
            disabled={!draft.trim()}
            onPress={() => void send(draft)}
            style={[styles.sendButton, !draft.trim() ? styles.sendButtonDisabled : null]}
          >
            <Send size={18} color={theme.onAccent} strokeWidth={2.2} />
          </Pressable>
        )}
      </View>
      {running ? (
        <Text style={styles.runningHint}>دستیار در حال کار است — با دکمهٔ توقف می‌شود متوقفش کرد.</Text>
      ) : null}
      <Text style={styles.footerMeta}>
        {persianDigits(String(chat.messages.length))} پیام در این گفتگو
      </Text>
    </KeyboardAvoidingView>
  );
}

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
    headerButton: { width: 42, height: 42, alignItems: 'center', justifyContent: 'center' },
    headerButtonSmall: { padding: theme.spacing.xs },
    headerTextWrap: { flex: 1, paddingHorizontal: theme.spacing.sm },
    headerTitle: {
      color: theme.text,
      fontFamily: theme.font.semiBold,
      fontSize: 15,
      textAlign: 'right',
    },
    headerSub: {
      color: theme.muted,
      fontFamily: theme.font.regular,
      fontSize: 11,
      textAlign: 'right',
    },
    tierRow: {
      flexDirection: 'row-reverse',
      alignItems: 'center',
      gap: theme.spacing.xs,
      paddingHorizontal: theme.spacing.md,
      paddingVertical: theme.spacing.sm,
      borderBottomColor: theme.borderSoft,
      borderBottomWidth: 1,
    },
    tierLabel: {
      color: theme.muted,
      fontFamily: theme.font.regular,
      fontSize: 12,
      textAlign: 'right',
    },
    tierChip: {
      minHeight: 34,
      justifyContent: 'center',
      paddingHorizontal: theme.spacing.sm,
      borderRadius: theme.radius.pill,
      backgroundColor: theme.surface2,
    },
    tierChipActive: { backgroundColor: theme.accentDim },
    tierChipText: {
      color: theme.muted,
      fontFamily: theme.font.medium,
      fontSize: 12,
    },
    tierChipTextActive: { color: theme.text },
    messages: {
      paddingHorizontal: theme.spacing.md,
      paddingVertical: theme.spacing.md,
      gap: theme.spacing.sm,
      paddingBottom: theme.spacing.lg,
    },
    emptyCard: {
      backgroundColor: theme.surface,
      borderRadius: theme.radius.lg,
      padding: theme.spacing.lg,
      alignItems: 'center',
      gap: theme.spacing.sm,
      marginTop: theme.spacing.md,
    },
    emptyTitle: {
      color: theme.text,
      fontFamily: theme.font.semiBold,
      fontSize: 16,
      textAlign: 'center',
    },
    emptyHint: {
      color: theme.muted,
      fontFamily: theme.font.regular,
      fontSize: 13,
      lineHeight: 23,
      textAlign: 'center',
    },
    suggestionWrap: { alignSelf: 'stretch', gap: theme.spacing.xs, marginTop: theme.spacing.sm },
    suggestionChip: {
      backgroundColor: theme.surface2,
      borderRadius: theme.radius.md,
      paddingHorizontal: theme.spacing.md,
      paddingVertical: theme.spacing.sm,
    },
    suggestionText: {
      color: theme.text,
      fontFamily: theme.font.regular,
      fontSize: 13,
      lineHeight: 22,
      textAlign: 'right',
    },
    bubbleRow: { flexDirection: 'row' },
    bubbleRowUser: { justifyContent: 'flex-start', flexDirection: 'row-reverse' },
    bubbleRowAssistant: { justifyContent: 'flex-start' },
    bubble: {
      maxWidth: '88%',
      borderRadius: theme.radius.lg,
      paddingHorizontal: theme.spacing.md,
      paddingVertical: theme.spacing.sm,
    },
    bubbleUser: { backgroundColor: theme.primary, borderBottomLeftRadius: theme.radius.sm },
    bubbleAssistant: { backgroundColor: theme.surface2, borderBottomRightRadius: theme.radius.sm },
    bubbleText: {
      color: theme.text,
      fontFamily: theme.font.regular,
      fontSize: 14,
      lineHeight: 24,
      textAlign: 'left',
    },
    bubbleTextUser: { color: theme.text, textAlign: 'right' },
    toolRow: {
      flexDirection: 'row-reverse',
      alignItems: 'flex-start',
      gap: theme.spacing.sm,
      backgroundColor: theme.surface,
      borderRadius: theme.radius.md,
      paddingHorizontal: theme.spacing.md,
      paddingVertical: theme.spacing.sm,
      borderWidth: 1,
      borderColor: theme.borderSoft,
    },
    toolRowError: { borderColor: theme.danger },
    toolTextWrap: { flex: 1 },
    toolTitle: {
      color: theme.muted,
      fontFamily: theme.font.medium,
      fontSize: 12,
      textAlign: 'right',
    },
    toolSummary: {
      color: theme.muted,
      fontFamily: theme.font.regular,
      fontSize: 12,
      lineHeight: 20,
      textAlign: 'left',
      marginTop: 2,
    },
    toolFull: {
      color: theme.faint,
      fontFamily: theme.font.regular,
      fontSize: 11,
      lineHeight: 18,
      textAlign: 'left',
      marginTop: theme.spacing.xs,
    },
    liveToolRow: {
      flexDirection: 'row-reverse',
      alignItems: 'center',
      gap: theme.spacing.sm,
      paddingHorizontal: theme.spacing.xs,
    },
    liveToolText: {
      color: theme.muted,
      fontFamily: theme.font.regular,
      fontSize: 12.5,
      textAlign: 'right',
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
      textAlign: 'right',
    },
    errorBarButton: {
      minHeight: 36,
      justifyContent: 'center',
      paddingHorizontal: theme.spacing.sm,
    },
    errorBarButtonText: {
      color: theme.danger,
      fontFamily: theme.font.semiBold,
      fontSize: 13,
    },
    smallIconButton: { padding: theme.spacing.xs },
    confirmCard: {
      marginHorizontal: theme.spacing.md,
      marginBottom: theme.spacing.sm,
      backgroundColor: theme.surface,
      borderRadius: theme.radius.lg,
      borderWidth: 1,
      borderColor: theme.accent,
      padding: theme.spacing.md,
    },
    confirmTitle: {
      color: theme.text,
      fontFamily: theme.font.semiBold,
      fontSize: 14.5,
      textAlign: 'right',
      marginBottom: theme.spacing.xs,
    },
    pinTitleRow: {
      flexDirection: 'row-reverse',
      alignItems: 'center',
      gap: theme.spacing.xs,
      marginBottom: theme.spacing.xs,
    },
    confirmLine: {
      color: theme.muted,
      fontFamily: theme.font.regular,
      fontSize: 13,
      lineHeight: 22,
      textAlign: 'right',
      marginTop: 2,
    },
    pinInput: {
      minHeight: 50,
      backgroundColor: theme.surface2,
      borderRadius: theme.radius.md,
      color: theme.text,
      fontFamily: theme.font.semiBold,
      fontSize: 17,
      letterSpacing: 2,
      marginTop: theme.spacing.sm,
      paddingHorizontal: theme.spacing.md,
    },
    confirmButtons: {
      flexDirection: 'row-reverse',
      gap: theme.spacing.sm,
      marginTop: theme.spacing.md,
    },
    confirmButton: {
      flexDirection: 'row-reverse',
      alignItems: 'center',
      justifyContent: 'center',
      gap: theme.spacing.xs,
      minHeight: 46,
      paddingHorizontal: theme.spacing.md,
      borderRadius: theme.radius.md,
    },
    confirmButtonYes: { backgroundColor: theme.accent },
    confirmButtonYesText: {
      color: theme.onAccent,
      fontFamily: theme.font.semiBold,
      fontSize: 13.5,
    },
    confirmButtonNo: { backgroundColor: theme.surface2 },
    confirmButtonNoText: {
      color: theme.danger,
      fontFamily: theme.font.medium,
      fontSize: 13.5,
    },
    confirmButtonDisabled: { opacity: 0.45 },
    composerRow: {
      flexDirection: 'row-reverse',
      alignItems: 'flex-end',
      gap: theme.spacing.sm,
      paddingHorizontal: theme.spacing.md,
      paddingTop: theme.spacing.sm,
    },
    composerInput: {
      flex: 1,
      minHeight: 50,
      maxHeight: 130,
      backgroundColor: theme.surface,
      borderRadius: theme.radius.lg,
      paddingHorizontal: theme.spacing.md,
      paddingVertical: theme.spacing.sm,
      color: theme.text,
      fontFamily: theme.font.regular,
      fontSize: 14,
      lineHeight: 22,
      textAlign: 'right',
    },
    sendButton: {
      width: 50,
      height: 50,
      borderRadius: theme.radius.pill,
      backgroundColor: theme.accent,
      alignItems: 'center',
      justifyContent: 'center',
    },
    sendButtonDisabled: { opacity: 0.4 },
    stopButton: { backgroundColor: theme.dangerBg },
    runningHint: {
      color: theme.muted,
      fontFamily: theme.font.regular,
      fontSize: 11.5,
      textAlign: 'right',
      paddingHorizontal: theme.spacing.md,
      marginTop: theme.spacing.xs,
    },
    footerMeta: {
      color: theme.faint,
      fontFamily: theme.font.regular,
      fontSize: 11,
      textAlign: 'right',
      paddingHorizontal: theme.spacing.md,
      paddingBottom: theme.spacing.sm,
      marginTop: 2,
    },
  });
}
