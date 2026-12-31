/**
 * AI assistant settings (بخش دستیار هوشمند در تنظیمات): provider
 * choice, per-provider API key (stored in the secure store, never
 * shown back in full), a model picker fed by the provider's own
 * model-list endpoint with a manual model-id override, and the
 * default access tier for new chats. Keys/models persist through
 * App-level callbacks; this component owns only transient UI state.
 */
import { useEffect, useState } from 'react';
import type { JSX } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Check, KeyRound, RefreshCw, Sparkles, Trash2 } from 'lucide-react-native';
import { catalogAgeLabel } from '../ai/modelCatalog';
import { loadApiKey } from '../ai/keyStore';
import { persianDigits } from '../core/normalize';
import type { AiAccessTier, AiProviderId, AiSettings } from '../ai/types';
import { ltr } from './bidi';
import { AnimatedPressable, FadeRise } from './motion';
import { useModelCatalog } from './useModelCatalog';
import { OPENROUTER_ROUTING_NOTICE_FA, TIER_META, TITLE_MODEL_NOTICE_FA } from './tierMeta';
import { useTheme } from './ThemeContext';
import type { ThemeTokens } from './theme';
import { stylesForTheme } from './styleCache';

export interface AiSettingsSectionProps {
  settings: AiSettings;
  hasKey: Record<AiProviderId, boolean>;
  onProviderChange: (provider: AiProviderId) => void;
  onModelChange: (provider: AiProviderId, model: string | null) => void;
  onDefaultTierChange: (tier: AiAccessTier) => void;
  onTitleProviderChange: (provider: AiProviderId) => void;
  onTitleModelChange: (model: string | null) => void;
  /** Persist (or clear, with null) the API key; resolves false on failure. */
  onSaveKey: (provider: AiProviderId, key: string | null) => Promise<boolean>;
  /** Reports unsaved typed input (key/model drafts) so leaving can ask first. */
  onDraftDirtyChange?: (dirty: boolean) => void;
}

const PROVIDER_LABELS: Record<AiProviderId, string> = {
  openrouter: 'OpenRouter',
  google: 'Google AI Studio',
};

const TIER_LABELS = TIER_META;

/**
 * Model-list picker shared by the chat model and the title model:
 * a searchable radio list backed by the shared on-device catalog
 * (see useModelCatalog), so both pickers — and later visits to this
 * screen — reuse one cached list instead of refetching. The button
 * forces a refresh; the list itself loads from cache automatically.
 */
function FetchedModelList({
  provider,
  selected,
  onSelect,
  getKey,
}: {
  provider: AiProviderId;
  selected: string | null;
  onSelect: (id: string) => void;
  getKey: () => Promise<string | null>;
}): JSX.Element {
  const { theme } = useTheme();
  const styles = stylesForTheme(createStyles, theme);
  const { models, fetchedAt, loading, refreshing, error, refresh } = useModelCatalog(provider, getKey);
  const [filter, setFilter] = useState('');
  const busy = loading || refreshing;

  const visible = (models ?? []).filter((m) => {
    const q = filter.trim();
    if (!q) return true;
    return m.id.toLowerCase().includes(q.toLowerCase()) || m.label.toLowerCase().includes(q.toLowerCase());
  });

  return (
    <View>
      <View style={styles.buttonRow}>
        <AnimatedPressable onPress={refresh} disabled={busy} style={styles.actionButton} innerStyle={styles.actionButtonInner}>
          <RefreshCw size={16} color={theme.text} strokeWidth={2} />
          <Text style={styles.actionText}>{busy ? 'در حال دریافت…' : 'به‌روزرسانی فهرست مدل‌ها'}</Text>
        </AnimatedPressable>
        {fetchedAt && models && models.length > 0 ? (
          <Text style={styles.catalogAge}>آخرین دریافت: {catalogAgeLabel(fetchedAt)}</Text>
        ) : null}
      </View>
      {busy ? (
        <View style={styles.busyRow}>
          <ActivityIndicator size="small" color={theme.accent} />
          <Text style={styles.busyText}>در حال گرفتن مدل‌ها از {ltr(PROVIDER_LABELS[provider])}…</Text>
        </View>
      ) : null}
      {error ? <Text style={styles.errorText}>{error}</Text> : null}
      {!busy && models !== null && models.length === 0 && !error ? (
        <Text style={styles.rowHint}>مدلی از ارائه‌دهنده برنگشت؛ شناسهٔ مدل را دستی وارد کنید.</Text>
      ) : null}
      {models !== null && models.length > 0 ? (
        <>
          <TextInput
            value={filter}
            onChangeText={setFilter}
            placeholder="جست‌وجو در مدل‌ها…"
            placeholderTextColor={theme.faint}
            autoCapitalize="none"
            autoCorrect={false}
            textAlign="right"
            style={styles.filterInput}
          />
          <ScrollView style={styles.modelList} nestedScrollEnabled>
            {visible.map((m) => {
              const active = selected === m.id;
              return (
                <Pressable
                  key={m.id}
                  accessibilityRole="radio"
                  accessibilityState={{ selected: active }}
                  onPress={() => onSelect(m.id)}
                  style={[styles.modelRow, active ? styles.modelRowActive : null]}
                >
                  <View style={styles.modelTextWrap}>
                    <Text style={styles.modelLabel} numberOfLines={1}>{m.label}</Text>
                    <Text style={styles.modelId} numberOfLines={1}>{m.id}</Text>
                    {m.detail ? <Text style={styles.modelDetail}>{persianDigits(m.detail)}</Text> : null}
                  </View>
                  {active ? <Check size={17} color={theme.accent} strokeWidth={2.4} /> : null}
                </Pressable>
              );
            })}
            {visible.length === 0 ? <Text style={styles.rowHint}>مدلی با این جست‌وجو پیدا نشد.</Text> : null}
          </ScrollView>
        </>
      ) : null}
    </View>
  );
}

export function AiSettingsSection(props: AiSettingsSectionProps): JSX.Element {
  const { theme } = useTheme();
  const styles = stylesForTheme(createStyles, theme);
  const { settings } = props;
  const provider = settings.provider;
  const selectedModel = provider === 'openrouter' ? settings.openrouterModel : settings.googleModel;

  const [keyDraft, setKeyDraft] = useState('');
  const [keyBusy, setKeyBusy] = useState(false);
  const [keyError, setKeyError] = useState<string | null>(null);
  const [manualModel, setManualModel] = useState('');
  const [titleDraft, setTitleDraft] = useState('');

  useEffect(() => {
    setKeyDraft('');
    setManualModel('');
    setKeyError(null);
  }, [provider]);

  const onDraftDirtyChange = props.onDraftDirtyChange;
  useEffect(() => {
    onDraftDirtyChange?.(Boolean(keyDraft || manualModel.trim() || titleDraft.trim()));
  }, [keyDraft, manualModel, titleDraft, onDraftDirtyChange]);

  const saveKey = async (key: string | null): Promise<void> => {
    setKeyBusy(true);
    try {
      const ok = await props.onSaveKey(provider, key);
      if (!ok) {
        setKeyError('ذخیرهٔ کلید ناموفق بود؛ دوباره تلاش کنید.');
        return;
      }
      setKeyDraft('');
      setKeyError(null);
    } catch {
      setKeyError('ذخیرهٔ کلید ناموفق بود؛ دوباره تلاش کنید.');
    } finally {
      setKeyBusy(false);
    }
  };

  return (
    <FadeRise delay={330}>
      <View style={styles.sectionTitleRow}>
        <Sparkles size={14} color={theme.muted} strokeWidth={2} />
        <Text style={styles.sectionTitle}>دستیار هوشمند</Text>
      </View>
      <View style={styles.card}>
        <View style={styles.segmentRow}>
          {(['openrouter', 'google'] as AiProviderId[]).map((p) => {
            const active = provider === p;
            return (
              <Pressable
                key={p}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                onPress={() => props.onProviderChange(p)}
                style={[styles.segment, active ? styles.segmentActive : null]}
              >
                <Text style={[styles.segmentText, active ? styles.segmentTextActive : null]}>
                  {PROVIDER_LABELS[p]}
                </Text>
              </Pressable>
            );
          })}
        </View>

        <Text style={styles.rowHint}>
          {provider === 'openrouter'
            ? `کلید از ${ltr('openrouter.ai')} گرفته می‌شود و فقط روی همین گوشی، در فضای امن سیستم نگه‌داری می‌شود — هیچ‌وقت در فایل پشتیبان یا همگام‌سازی نمی‌رود.`
            : `کلید از ${ltr('Google AI Studio')} گرفته می‌شود و فقط روی همین گوشی، در فضای امن سیستم نگه‌داری می‌شود — هیچ‌وقت در فایل پشتیبان یا همگام‌سازی نمی‌رود.`}
        </Text>

        <View style={styles.keyRow}>
          <KeyRound size={17} color={theme.muted} strokeWidth={2} />
          <TextInput
            value={keyDraft}
            onChangeText={setKeyDraft}
            placeholder={props.hasKey[provider] ? 'کلید ذخیره‌شده هست؛ برای تغییر یکی دیگر وارد کنید' : 'کلید API…'}
            placeholderTextColor={theme.faint}
            secureTextEntry
            autoCapitalize="none"
            autoCorrect={false}
            textAlign="right"
            style={styles.keyInput}
          />
          {props.hasKey[provider] ? (
            <Pressable
              accessibilityLabel="حذف کلید"
              disabled={keyBusy}
              onPress={() => void saveKey(null)}
              style={styles.iconButton}
            >
              <Trash2 size={17} color={theme.danger} strokeWidth={2} />
            </Pressable>
          ) : null}
        </View>
        <View style={styles.buttonRow}>
          <AnimatedPressable
            onPress={() => void saveKey(keyDraft)}
            disabled={keyBusy || !keyDraft.trim()}
            style={[styles.actionButton, !keyDraft.trim() ? styles.actionButtonDisabled : null]}
            innerStyle={styles.actionButtonInner}
          >
            <Text style={styles.actionText}>{keyBusy ? 'در حال ذخیره…' : props.hasKey[provider] ? 'تغییر کلید' : 'ذخیرهٔ کلید'}</Text>
          </AnimatedPressable>
        </View>
        {keyError ? <Text style={styles.errorText}>{keyError}</Text> : null}
        <FetchedModelList
          key={provider}
          provider={provider}
          selected={selectedModel}
          onSelect={(id) => props.onModelChange(provider, id)}
          getKey={async () => (keyDraft.trim() ? keyDraft.trim() : await loadApiKey(provider))}
        />

        <Text style={styles.rowTitle}>مدل دستی</Text>
        <Text style={styles.rowHint}>
          شناسهٔ دقیق مدل (مثلاً همان که در سایت ارائه‌دهنده می‌بینی) — هر مدلی را که فهرست نشان نمی‌دهد هم می‌شود اینجا گذاشت.
        </Text>
        <View style={styles.keyRow}>
          <TextInput
            value={manualModel}
            onChangeText={setManualModel}
            placeholder={selectedModel ?? 'شناسهٔ مدل…'}
            placeholderTextColor={theme.faint}
            autoCapitalize="none"
            autoCorrect={false}
            textAlign="left"
            style={styles.keyInput}
          />
          <AnimatedPressable
            onPress={() => {
              const value = manualModel.trim();
              props.onModelChange(provider, value ? value : null);
              setManualModel('');
            }}
            disabled={!manualModel.trim() && !selectedModel}
            style={styles.actionButton}
            innerStyle={styles.actionButtonInner}
          >
            <Text style={styles.actionText}>ثبت</Text>
          </AnimatedPressable>
        </View>
        <Text style={styles.selectedLine}>
          مدل انتخاب‌شده: {selectedModel ? ltr(selectedModel) : 'انتخاب نشده'}
        </Text>

        <View style={styles.divider} />
        <Text style={styles.rowTitle}>مدل ساخت نام گفتگو</Text>
        <Text style={styles.rowHint}>
          برای عنوان خودکار گفتگوها از یک مدل جداگانه و کوچک استفاده می‌شود تا نیازی به مدل اصلی نباشد. هر مدلی که بتواند متن کوتاه بسازد اینجا کار میکند؛ اگر خالی بماند، عنوان از اولین پیام گرفته میشود.
        </Text>
        <View style={styles.segmentRow}>
          {(['openrouter', 'google'] as AiProviderId[]).map((p) => {
            const active = settings.titleProvider === p;
            return (
              <Pressable
                key={p}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                onPress={() => props.onTitleProviderChange(p)}
                style={[styles.segment, active ? styles.segmentActive : null]}
              >
                <Text style={[styles.segmentText, active ? styles.segmentTextActive : null]}>
                  {PROVIDER_LABELS[p]}
                </Text>
              </Pressable>
            );
          })}
        </View>
        <View style={styles.keyRow}>
          <TextInput
            value={titleDraft}
            onChangeText={setTitleDraft}
            placeholder={settings.titleModel ?? 'شناسهٔ مدل عنوان…'}
            placeholderTextColor={theme.faint}
            autoCapitalize="none"
            autoCorrect={false}
            textAlign="left"
            style={styles.keyInput}
          />
          <AnimatedPressable
            onPress={() => {
              props.onTitleModelChange(titleDraft.trim() ? titleDraft.trim() : null);
              setTitleDraft('');
            }}
            disabled={!titleDraft.trim() && !settings.titleModel}
            style={styles.actionButton}
            innerStyle={styles.actionButtonInner}
          >
            <Text style={styles.actionText}>ثبت</Text>
          </AnimatedPressable>
        </View>
        <Text style={styles.selectedLine}>
          مدل عنوان: {settings.titleModel ? ltr(settings.titleModel) : 'خودکار از اولین پیام'}
        </Text>
        <FetchedModelList
          key={settings.titleProvider}
          provider={settings.titleProvider}
          selected={settings.titleModel}
          onSelect={(id) => props.onTitleModelChange(id)}
          getKey={() => loadApiKey(settings.titleProvider)}
        />

        <View style={styles.divider} />
        <Text style={styles.rowTitle}>سطح دسترسی پیش فرض گفتگوهای تازه</Text>
        <View style={styles.segmentRow}>
          {(['strict', 'auto', 'full'] as AiAccessTier[]).map((t) => {
            const active = settings.defaultTier === t;
            return (
              <Pressable
                key={t}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                onPress={() => props.onDefaultTierChange(t)}
                style={[styles.segment, active ? styles.segmentActive : null]}
              >
                <Text style={[styles.segmentText, active ? styles.segmentTextActive : null]}>
                  {TIER_LABELS[t].label}
                </Text>
              </Pressable>
            );
          })}
        </View>
        <Text style={styles.rowHint}>{TIER_LABELS[settings.defaultTier].hint}</Text>
        <Text style={styles.rowHint}>{TIER_LABELS[settings.defaultTier].riskLabel}</Text>
        {settings.provider === 'openrouter' ? (
          <Text style={styles.rowHint}>{OPENROUTER_ROUTING_NOTICE_FA}</Text>
        ) : null}
        {settings.titleModel ? <Text style={styles.rowHint}>{TITLE_MODEL_NOTICE_FA}</Text> : null}
        <Text style={styles.rowHint}>
          این سطح را می‌شود برای هر گفتگو از نوار نوشتن در صفحهٔ گفتگو عوض کرد. در سطح سخت‌گیرانه، خواندن و جست‌وجو هم پیش از ارسال به ارائه‌دهنده تأیید می‌خواهند؛ پنجره‌های خود اندروید (انتخاب فایل و اشتراک‌گذاری) هم همیشه از کاربر می‌پرسند.
        </Text>
      </View>
    </FadeRise>
  );
}

function createStyles(theme: ThemeTokens) {
  return StyleSheet.create({
    sectionTitleRow: {
      flexDirection: 'row-reverse',
      alignItems: 'center',
      gap: theme.spacing.xs,
      marginTop: theme.spacing.xl,
      marginBottom: theme.spacing.sm,
    },
    sectionTitle: {
      color: theme.muted,
      fontFamily: theme.font.semiBold,
      fontSize: 13,
      textAlign: 'right',
    },
    card: {
      backgroundColor: theme.surface,
      borderRadius: theme.radius.lg,
      padding: theme.spacing.md,
    },
    segmentRow: {
      flexDirection: 'row-reverse',
      flexWrap: 'wrap',
      gap: theme.spacing.sm,
      marginBottom: theme.spacing.sm,
    },
    segment: {
      minHeight: 44,
      justifyContent: 'center',
      paddingHorizontal: theme.spacing.md,
      borderRadius: theme.radius.md,
      backgroundColor: theme.surface2,
    },
    segmentActive: { backgroundColor: theme.accentDim },
    segmentText: {
      color: theme.muted,
      fontFamily: theme.font.medium,
      fontSize: 13,
      textAlign: 'center',
    },
    segmentTextActive: { color: theme.text },
    rowTitle: {
      color: theme.text,
      fontFamily: theme.font.semiBold,
      fontSize: 14.5,
      lineHeight: 25,
      textAlign: 'right',
      marginTop: theme.spacing.md,
    },
    rowHint: {
      color: theme.muted,
      fontFamily: theme.font.regular,
      fontSize: 12.5,
      lineHeight: 21,
      textAlign: 'right',
      marginTop: theme.spacing.xs,
    },
    keyRow: {
      flexDirection: 'row-reverse',
      alignItems: 'center',
      gap: theme.spacing.sm,
      marginTop: theme.spacing.sm,
    },
    keyInput: {
      flex: 1,
      minHeight: 48,
      backgroundColor: theme.surface2,
      borderRadius: theme.radius.md,
      paddingHorizontal: theme.spacing.md,
      color: theme.text,
      fontFamily: theme.font.regular,
      fontSize: 13,
    },
    filterInput: {
      minHeight: 44,
      backgroundColor: theme.surface2,
      borderRadius: theme.radius.md,
      paddingHorizontal: theme.spacing.md,
      color: theme.text,
      fontFamily: theme.font.regular,
      fontSize: 13,
      marginTop: theme.spacing.md,
      textAlign: 'right',
    },
    iconButton: { padding: theme.spacing.sm },
    buttonRow: {
      flexDirection: 'row-reverse',
      flexWrap: 'wrap',
      gap: theme.spacing.sm,
      marginTop: theme.spacing.sm,
    },
    actionButton: {
      borderRadius: theme.radius.md,
      backgroundColor: theme.surface2,
      minHeight: 46,
    },
    actionButtonDisabled: { opacity: 0.45 },
    actionButtonInner: {
      flexDirection: 'row-reverse',
      alignItems: 'center',
      justifyContent: 'center',
      gap: theme.spacing.xs,
      paddingHorizontal: theme.spacing.md,
      minHeight: 46,
    },
    actionText: {
      color: theme.text,
      fontFamily: theme.font.medium,
      fontSize: 13.5,
      lineHeight: 23,
    },
    busyRow: {
      flexDirection: 'row-reverse',
      alignItems: 'center',
      gap: theme.spacing.sm,
      marginTop: theme.spacing.sm,
    },
    busyText: {
      color: theme.muted,
      fontFamily: theme.font.regular,
      fontSize: 12.5,
      textAlign: 'right',
    },
    catalogAge: {
      color: theme.faint,
      fontFamily: theme.font.regular,
      fontSize: 12,
      textAlign: 'right',
      alignSelf: 'center',
    },
    errorText: {
      color: theme.danger,
      fontFamily: theme.font.regular,
      fontSize: 12.5,
      lineHeight: 21,
      textAlign: 'right',
      marginTop: theme.spacing.sm,
    },
    modelList: { maxHeight: 240, marginTop: theme.spacing.sm },
    modelRow: {
      flexDirection: 'row-reverse',
      alignItems: 'center',
      gap: theme.spacing.sm,
      paddingVertical: theme.spacing.sm,
      paddingHorizontal: theme.spacing.sm,
      borderRadius: theme.radius.md,
      borderBottomColor: theme.borderSoft,
      borderBottomWidth: 1,
    },
    modelRowActive: { backgroundColor: theme.accentDim },
    modelTextWrap: { flex: 1 },
    modelLabel: {
      color: theme.text,
      fontFamily: theme.font.medium,
      fontSize: 13.5,
      textAlign: 'left',
    },
    modelId: {
      color: theme.muted,
      fontFamily: theme.font.regular,
      fontSize: 11.5,
      textAlign: 'left',
    },
    modelDetail: {
      color: theme.faint,
      fontFamily: theme.font.regular,
      fontSize: 11,
      textAlign: 'right',
    },
    selectedLine: {
      color: theme.muted,
      fontFamily: theme.font.regular,
      fontSize: 12,
      textAlign: 'right',
      marginTop: theme.spacing.sm,
    },
    divider: {
      height: 1,
      backgroundColor: theme.borderSoft,
      marginVertical: theme.spacing.md,
    },
  });
}
