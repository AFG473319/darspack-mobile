/**
 * In-chat model picker (انتخاب مدل در گفتگو): a bottom sheet opened
 * from the chat header. The provider can be switched here as well as
 * the model — picking a model makes its provider the active one.
 * The list comes from the shared on-device catalog, so a recent
 * list opens instantly and refreshes in the background; a manual
 * model-id entry covers ids the provider list does not show.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { JSX } from 'react';
import {
  ActivityIndicator,
  FlatList,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Check, RefreshCw, Search, X } from 'lucide-react-native';
import { catalogAgeLabel } from '../ai/modelCatalog';
import { loadApiKey } from '../ai/keyStore';
import { persianDigits } from '../core/normalize';
import type { AiModelOption, AiProviderId, AiSettings } from '../ai/types';
import { AnimatedPressable } from './motion';
import { useTheme } from './ThemeContext';
import { useModelCatalog } from './useModelCatalog';
import type { ThemeTokens } from './theme';
import { stylesForTheme } from './styleCache';

export interface ModelPickerSheetProps {
  visible: boolean;
  settings: AiSettings;
  onSelect: (provider: AiProviderId, model: string) => void;
  onClose: () => void;
  onOpenSettings?: () => void;
  /**
   * Screenshot-harness fixture list: when set, the sheet renders it
   * verbatim instead of loading the catalog (defaults keep the
   * production loading behavior).
   */
  initialModels?: readonly AiModelOption[];
  initialFetchedAt?: number;
}

const PROVIDER_LABELS: Record<AiProviderId, string> = {
  openrouter: 'OpenRouter',
  google: 'Google AI Studio',
};

const PROVIDERS: readonly AiProviderId[] = ['openrouter', 'google'];

export function ModelPickerSheet(props: ModelPickerSheetProps): JSX.Element {
  const { theme } = useTheme();
  const styles = stylesForTheme(createStyles, theme);
  const settings = props.settings;

  const [provider, setProvider] = useState<AiProviderId>(settings.provider);
  const [filter, setFilter] = useState('');
  const [manualOpen, setManualOpen] = useState(false);
  const [manualDraft, setManualDraft] = useState('');

  useEffect(() => {
    if (props.visible) {
      setProvider(settings.provider);
      setFilter('');
      setManualOpen(false);
      setManualDraft('');
    }
  }, [props.visible, settings.provider]);

  const getKey = useCallback(() => loadApiKey(provider), [provider]);
  const hasFixture = props.initialModels !== undefined;
  const catalog = useModelCatalog(provider, getKey, props.visible && !hasFixture);
  const models = hasFixture ? (props.initialModels ?? null) : catalog.models;
  const fetchedAt = hasFixture ? (props.initialFetchedAt ?? null) : catalog.fetchedAt;
  const loading = hasFixture ? false : catalog.loading;
  const refreshing = hasFixture ? false : catalog.refreshing;
  const error = hasFixture ? null : catalog.error;
  const refresh = hasFixture ? (): void => undefined : catalog.refresh;
  const busy = loading || refreshing;

  const selectedId = provider === 'openrouter' ? settings.openrouterModel : settings.googleModel;

  const visibleModels = useMemo(() => {
    const all = models ?? [];
    const q = filter.trim().toLowerCase();
    const filtered = q
      ? all.filter((m) => m.id.toLowerCase().includes(q) || m.label.toLowerCase().includes(q))
      : [...all];
    // With no search running, surface the current model first.
    if (!q && selectedId) {
      const index = filtered.findIndex((m) => m.id === selectedId);
      if (index > 0) {
        const [current] = filtered.splice(index, 1);
        filtered.unshift(current);
      }
    }
    return filtered;
  }, [models, filter, selectedId]);

  const applyManual = (): void => {
    const value = manualDraft.trim();
    if (!value) return;
    props.onSelect(provider, value);
  };

  const renderModel = ({ item }: { item: AiModelOption }): JSX.Element => {
    const active = selectedId === item.id;
    return (
      <Pressable
        accessibilityRole="radio"
        accessibilityLabel={`${item.label}، ${item.id}`}
        accessibilityState={{ selected: active }}
        onPress={() => props.onSelect(provider, item.id)}
        style={({ pressed }) => [
          styles.modelRow,
          active ? styles.modelRowActive : null,
          pressed ? styles.modelRowPressed : null,
        ]}
      >
        <View style={styles.modelTextWrap}>
          <View style={styles.modelLabelRow}>
            <Text style={styles.modelLabel} numberOfLines={1}>{item.label}</Text>
            {active ? (
              <View style={styles.currentBadge}>
                <Text style={styles.currentBadgeText}>مدل فعلی</Text>
              </View>
            ) : null}
          </View>
          <Text style={styles.modelId} numberOfLines={1}>{item.id}</Text>
          {item.detail ? <Text style={styles.modelDetail}>{persianDigits(item.detail)}</Text> : null}
        </View>
        {active ? <Check size={18} color={theme.accent} strokeWidth={2.4} /> : null}
      </Pressable>
    );
  };

  const hasList = models !== null && models.length > 0;
  const showEmptyProvider = !busy && models !== null && models.length === 0 && !error;

  return (
    <Modal visible={props.visible} transparent animationType="slide" onRequestClose={props.onClose}>
      <KeyboardAvoidingView
        style={styles.modalRoot}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <Pressable style={styles.backdrop} onPress={props.onClose} accessibilityLabel="بستن" />
        <View style={styles.sheet}>
          <View style={styles.handle} />
          <View style={styles.sheetHeader}>
            <Text style={styles.sheetTitle}>مدل دستیار</Text>
            <AnimatedPressable accessibilityLabel="بستن" onPress={props.onClose} style={styles.closeButton}>
              <X size={20} color={theme.muted} strokeWidth={2.2} />
            </AnimatedPressable>
          </View>
          <Text style={styles.sheetHint}>
            انتخاب یک مدل، ارائه‌دهندهٔ فعال گفتگو را هم همان ارائه‌دهنده می‌کند؛ از پیام بعدی همان مدل پاسخ می‌دهد.
          </Text>

          <View style={styles.segmentRow}>
            {PROVIDERS.map((p) => {
              const active = provider === p;
              return (
                <Pressable
                  key={p}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  onPress={() => {
                    setProvider(p);
                    setFilter('');
                  }}
                  style={[styles.segment, active ? styles.segmentActive : null]}
                >
                  <Text style={[styles.segmentText, active ? styles.segmentTextActive : null]}>
                    {PROVIDER_LABELS[p]}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          <View style={styles.searchRow}>
            <Search size={16} color={theme.faint} strokeWidth={2} />
            <TextInput
              value={filter}
              onChangeText={setFilter}
              placeholder="جست‌وجو در مدل‌ها…"
              placeholderTextColor={theme.faint}
              autoCapitalize="none"
              autoCorrect={false}
              textAlign="right"
              style={styles.searchInput}
            />
          </View>

          {!hasList && busy ? (
            <View style={styles.stateBox}>
              <ActivityIndicator size="small" color={theme.accent} />
              <Text style={styles.stateText}>در حال گرفتن مدل‌ها از {PROVIDER_LABELS[provider]}…</Text>
            </View>
          ) : !hasList && (error || showEmptyProvider) ? (
            <View style={styles.stateBox}>
              <Text style={styles.stateText}>
                {error ?? 'مدلی از ارائه‌دهنده برنگشت.'}
              </Text>
              <View style={styles.stateActions}>
                <AnimatedPressable onPress={refresh} style={styles.retryButton}>
                  <Text style={styles.retryText}>تلاش دوباره</Text>
                </AnimatedPressable>
                {props.onOpenSettings ? (
                  <AnimatedPressable onPress={props.onOpenSettings} style={styles.settingsButton}>
                    <Text style={styles.settingsButtonText}>تنظیمات</Text>
                  </AnimatedPressable>
                ) : null}
              </View>
            </View>
          ) : (
            <>
              {error ? <Text style={styles.errorText}>{error}</Text> : null}
              <FlatList
                data={visibleModels}
                keyExtractor={(m) => m.id}
                renderItem={renderModel}
                style={styles.list}
                initialNumToRender={14}
                windowSize={7}
                keyboardShouldPersistTaps="handled"
                ListEmptyComponent={<Text style={styles.stateText}>مدلی با این جست‌وجو پیدا نشد.</Text>}
              />
            </>
          )}

          <View style={styles.footer}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="به‌روزرسانی فهرست مدل‌ها"
              disabled={busy}
              onPress={refresh}
              style={styles.footerButton}
            >
              {refreshing ? (
                <ActivityIndicator size="small" color={theme.accent} />
              ) : (
                <RefreshCw size={15} color={theme.accent} strokeWidth={2.2} />
              )}
              <Text style={styles.footerButtonText}>به‌روزرسانی فهرست</Text>
            </Pressable>
            <View style={styles.footerSpacer} />
            {fetchedAt && hasList ? (
              <Text style={styles.catalogAge}>آخرین دریافت: {catalogAgeLabel(fetchedAt)}</Text>
            ) : null}
          </View>

          {manualOpen ? (
            <View style={styles.manualRow}>
              <TextInput
                value={manualDraft}
                onChangeText={setManualDraft}
                placeholder={selectedId ?? 'شناسهٔ دقیق مدل…'}
                placeholderTextColor={theme.faint}
                autoCapitalize="none"
                autoCorrect={false}
                textAlign="left"
                style={styles.manualInput}
                onSubmitEditing={applyManual}
              />
              <AnimatedPressable
                onPress={applyManual}
                disabled={!manualDraft.trim()}
                style={[styles.manualApply, !manualDraft.trim() ? styles.manualApplyDisabled : null]}
              >
                <Text style={styles.manualApplyText}>اعمال</Text>
              </AnimatedPressable>
            </View>
          ) : (
            <Pressable
              accessibilityRole="button"
              onPress={() => setManualOpen(true)}
              style={styles.manualToggle}
            >
              <Text style={styles.manualToggleText}>مدلتان در فهرست نیست؟ شناسه‌اش را دستی وارد کنید</Text>
            </Pressable>
          )}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

function createStyles(theme: ThemeTokens) {
  return StyleSheet.create({
    modalRoot: {
      flex: 1,
      justifyContent: 'flex-end',
    },
    backdrop: {
      position: 'absolute',
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      backgroundColor: 'rgba(0, 0, 0, 0.55)',
    },
    sheet: {
      backgroundColor: theme.surface,
      borderTopLeftRadius: theme.radius.lg + 4,
      borderTopRightRadius: theme.radius.lg + 4,
      maxHeight: '90%',
      paddingHorizontal: theme.spacing.lg,
      paddingTop: theme.spacing.sm,
      paddingBottom: theme.spacing.lg,
    },
    handle: {
      width: 36,
      height: 4,
      borderRadius: 2,
      backgroundColor: theme.border,
      alignSelf: 'center',
      marginVertical: theme.spacing.sm,
    },
    sheetHeader: {
      flexDirection: 'row-reverse',
      alignItems: 'center',
    },
    sheetTitle: {
      flex: 1,
      color: theme.text,
      fontFamily: theme.font.bold,
      fontSize: 18,
      lineHeight: 30,
      textAlign: 'right',
    },
    closeButton: {
      width: 44,
      height: 44,
      borderRadius: theme.radius.pill,
    },
    sheetHint: {
      color: theme.muted,
      fontFamily: theme.font.regular,
      fontSize: 12.5,
      lineHeight: 21,
      textAlign: 'right',
      marginTop: theme.spacing.xs,
    },
    segmentRow: {
      flexDirection: 'row-reverse',
      gap: theme.spacing.sm,
      marginTop: theme.spacing.md,
    },
    segment: {
      flex: 1,
      minHeight: 44,
      alignItems: 'center',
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
    searchRow: {
      flexDirection: 'row-reverse',
      alignItems: 'center',
      gap: theme.spacing.sm,
      minHeight: 48,
      backgroundColor: theme.surface2,
      borderRadius: theme.radius.md,
      paddingHorizontal: theme.spacing.md,
      marginTop: theme.spacing.md,
    },
    searchInput: {
      flex: 1,
      color: theme.text,
      fontFamily: theme.font.regular,
      fontSize: 13.5,
      textAlign: 'right',
    },
    list: { maxHeight: 420, marginTop: theme.spacing.sm },
    modelRow: {
      flexDirection: 'row-reverse',
      alignItems: 'center',
      gap: theme.spacing.sm,
      minHeight: 58,
      paddingVertical: theme.spacing.sm,
      paddingHorizontal: theme.spacing.sm,
      borderRadius: theme.radius.md,
      borderBottomColor: theme.borderSoft,
      borderBottomWidth: 1,
    },
    modelRowActive: { backgroundColor: theme.accentDim, borderBottomColor: 'transparent' },
    modelRowPressed: { backgroundColor: theme.surface2 },
    modelTextWrap: { flex: 1 },
    modelLabelRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.spacing.xs,
    },
    modelLabel: {
      flexShrink: 1,
      color: theme.text,
      fontFamily: theme.font.medium,
      fontSize: 13.5,
      textAlign: 'left',
    },
    currentBadge: {
      backgroundColor: theme.accent,
      borderRadius: theme.radius.pill,
      paddingHorizontal: theme.spacing.xs + 2,
      paddingVertical: 1,
    },
    currentBadgeText: {
      color: theme.onAccent,
      fontFamily: theme.font.semiBold,
      fontSize: 10,
      lineHeight: 16,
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
      textAlign: 'left',
    },
    stateBox: {
      alignItems: 'center',
      gap: theme.spacing.md,
      paddingVertical: theme.spacing.xl,
      paddingHorizontal: theme.spacing.lg,
      minHeight: 150,
      justifyContent: 'center',
    },
    stateText: {
      color: theme.muted,
      fontFamily: theme.font.regular,
      fontSize: 13,
      lineHeight: 22,
      textAlign: 'center',
    },
    stateActions: {
      flexDirection: 'row-reverse',
      gap: theme.spacing.sm,
    },
    retryButton: {
      backgroundColor: theme.accent,
      borderRadius: theme.radius.md,
      minHeight: 44,
      justifyContent: 'center',
      paddingHorizontal: theme.spacing.lg,
    },
    retryText: {
      color: theme.onAccent,
      fontFamily: theme.font.semiBold,
      fontSize: 13.5,
    },
    settingsButton: {
      backgroundColor: theme.surface2,
      borderRadius: theme.radius.md,
      minHeight: 44,
      justifyContent: 'center',
      paddingHorizontal: theme.spacing.lg,
    },
    settingsButtonText: {
      color: theme.text,
      fontFamily: theme.font.medium,
      fontSize: 13.5,
    },
    errorText: {
      color: theme.danger,
      fontFamily: theme.font.regular,
      fontSize: 12.5,
      lineHeight: 21,
      textAlign: 'right',
      marginTop: theme.spacing.sm,
    },
    footer: {
      flexDirection: 'row-reverse',
      alignItems: 'center',
      marginTop: theme.spacing.sm,
      minHeight: 40,
    },
    footerButton: {
      flexDirection: 'row-reverse',
      alignItems: 'center',
      gap: theme.spacing.xs,
      minHeight: 40,
      paddingHorizontal: theme.spacing.xs,
    },
    footerButtonText: {
      color: theme.accent,
      fontFamily: theme.font.medium,
      fontSize: 12.5,
    },
    footerSpacer: { flex: 1 },
    catalogAge: {
      color: theme.faint,
      fontFamily: theme.font.regular,
      fontSize: 11.5,
      textAlign: 'right',
    },
    manualToggle: {
      minHeight: 44,
      justifyContent: 'center',
      marginTop: theme.spacing.xs,
    },
    manualToggleText: {
      color: theme.accent,
      fontFamily: theme.font.medium,
      fontSize: 12.5,
      textAlign: 'right',
    },
    manualRow: {
      flexDirection: 'row-reverse',
      alignItems: 'center',
      gap: theme.spacing.sm,
      marginTop: theme.spacing.sm,
    },
    manualInput: {
      flex: 1,
      minHeight: 48,
      backgroundColor: theme.surface2,
      borderRadius: theme.radius.md,
      paddingHorizontal: theme.spacing.md,
      color: theme.text,
      fontFamily: theme.font.regular,
      fontSize: 13,
    },
    manualApply: {
      backgroundColor: theme.accent,
      borderRadius: theme.radius.md,
      minHeight: 48,
      justifyContent: 'center',
      paddingHorizontal: theme.spacing.lg,
    },
    manualApplyDisabled: { opacity: 0.45 },
    manualApplyText: {
      color: theme.onAccent,
      fontFamily: theme.font.semiBold,
      fontSize: 13.5,
    },
  });
}
