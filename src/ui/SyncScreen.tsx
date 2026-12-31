/**
 * LAN sync (همگام‌سازی با رایانه): connect to the desktop share
 * server with its address + PIN, preview the two-way merge per file,
 * then run it with progress and a result summary.
 *
 * Nothing moves before the preview is confirmed. Checkboxes default
 * to checked; the totals (count + size per direction) follow the
 * selection so a low-storage phone can drop big files. Metadata
 * fills and conflicts are shown as information — fills always apply
 * fill-blanks-only, conflicts keep this device's values.
 */
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { JSX } from 'react';
import {
  ActivityIndicator,
  Animated,
  Easing,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { Check, QrCode } from 'lucide-react-native';
import { formatBytes } from '../core/format';
import { persianDigits } from '../core/normalize';
import {
  isLocalSyncAddress,
  parseScannedAddress,
  parseSyncAddress,
  syncErrorFa,
  validPin,
  SyncError,
} from '../library/syncClient';
import type {
  MetaFill,
  MetaMergeEntry,
  SkippedFile,
  SyncPlan,
  SyncProgress,
  SyncResult,
  SyncScalarField,
  SyncSelection,
} from '../library/syncPlan';
import { fillIsEmpty } from '../library/syncPlan';
import { BackBar } from './BackBar';
import { ltr, ltrRun } from './bidi';
import { AnimatedPressable, FadeRise, FocusBar, usePop } from './motion';
import { useTheme } from './ThemeContext';
import type { ThemeTokens } from './theme';
import { stylesForTheme } from './styleCache';

export interface SyncScreenProps {
  /** Last used desktop address (the PIN is never persisted). */
  initialAddress: string | null;
  onBack: () => void;
  onConnect: (baseUrl: string, pin: string) => Promise<SyncPlan>;
  onExecute: (
    selection: SyncSelection,
    onProgress: (progress: SyncProgress) => void,
  ) => Promise<SyncResult>;
  onCancel: () => void;
  onRememberAddress: (baseUrl: string) => void;
  /**
   * Address draft held by the app shell across unmounts (the PIN is
   * never held this way). Optional; omitted in previews.
   */
  initialAddressDraft?: string | null;
  onAddressDraftChange?: (address: string) => void;
  /** Optional starting phase for preview harnesses; omitted in the app. */
  initialPhase?: SyncPhase;
  initialErrorText?: string;
  /**
   * Phase and checkbox selection held by the app shell across
   * unmounts (the PIN is never held this way). Optional; omitted in
   * previews. A held phase takes precedence over `initialPhase`.
   */
  initialSavedPhase?: SyncPhase | null;
  initialCheckedDownloads?: readonly string[];
  initialCheckedUploads?: readonly string[];
  initialConnectedBaseUrl?: string;
  onSavedPhaseChange?: (phase: SyncPhase) => void;
  onSelectionChange?: (
    checkedDownloads: readonly string[],
    checkedUploads: readonly string[],
    connectedBaseUrl: string,
  ) => void;
}

/** Screen-local UI state the app shell can hold across unmounts. */
export interface SyncScreenUiState {
  phase: SyncPhase;
  checkedDownloads: readonly string[];
  checkedUploads: readonly string[];
  connectedBaseUrl: string;
}

export type SyncPhase =
  | { kind: 'connect' }
  | { kind: 'preview'; plan: SyncPlan }
  | { kind: 'running'; progress: SyncProgress }
  | { kind: 'result'; result: SyncResult };

const FIELD_FA: Record<SyncScalarField, string> = {
  subject: 'درس',
  chapter: 'فصل',
  lesson: 'درس کتاب',
  kind: 'نوع فایل',
  schoolYear: 'سال تحصیلی',
  note: 'یادداشت',
};

const FIELD_ORDER: readonly SyncScalarField[] = [
  'subject',
  'chapter',
  'lesson',
  'kind',
  'schoolYear',
  'note',
];

const PREVIEW_RENDER_LIMIT = 100;

function fa(n: number): string {
  return persianDigits(String(n));
}

function fillFieldLabels(fill: MetaFill): string[] {
  const labels: string[] = [];
  for (const field of FIELD_ORDER) {
    if (fill[field] !== undefined) labels.push(FIELD_FA[field]);
  }
  if (fill.addTags.length > 0) labels.push('برچسب‌ها');
  return labels;
}

function skippedReasonFa(item: SkippedFile): string {
  if (item.reason === 'no-hash') return 'شناسهٔ محتوای فایل مشخص نیست';
  if (item.reason === 'missing-file') return 'فایل روی گوشی پیدا نشد';
  return 'فایل روی رایانه در دسترس نیست';
}

/** Progress fill that eases toward the latest percent. */
function ProgressFill({ percent, styles }: { percent: number; styles: ReturnType<typeof createStyles> }): JSX.Element {
  const width = useRef(new Animated.Value(percent)).current;
  useEffect(() => {
    Animated.timing(width, {
      toValue: percent,
      duration: 300,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: false,
    }).start();
  }, [percent, width]);
  const animatedWidth = width.interpolate({
    inputRange: [0, 100],
    outputRange: ['0%', '100%'],
  });
  return <Animated.View style={[styles.progressFill, { width: animatedWidth }]} />;
}

/** One selectable file in the preview; its check pops on toggle. */
const SyncCheckRow = memo(function SyncCheckRow({
  checked,
  sha,
  onToggle,
  name,
  meta,
  delay,
  styles,
}: {
  checked: boolean;
  sha: string;
  onToggle: (sha: string) => void;
  name: string;
  meta: string;
  delay: number;
  styles: ReturnType<typeof createStyles>;
}): JSX.Element {
  const { theme } = useTheme();
  const pop = usePop(checked);
  return (
    <FadeRise delay={delay} rise={8}>
      <Pressable
        accessibilityRole="checkbox"
        accessibilityState={{ checked }}
        onPress={() => onToggle(sha)}
        style={({ pressed }) => [styles.checkRow, pressed ? styles.checkRowPressed : null]}
      >
        <View style={[styles.checkBox, checked ? styles.checkBoxChecked : null]}>
          {checked ? (
            <Animated.View style={pop}>
              <Check size={14} color={theme.onAccent} strokeWidth={3} />
            </Animated.View>
          ) : null}
        </View>
        <View style={styles.checkRowText}>
          <Text style={styles.checkName} numberOfLines={2}>
            {name}
          </Text>
          <Text style={styles.checkMeta}>{meta}</Text>
        </View>
      </Pressable>
    </FadeRise>
  );
});

/** One metadata-fill entry in the preview. */
const SyncMetaRow = memo(function SyncMetaRow({
  entry,
  delay,
  styles,
}: {
  entry: MetaMergeEntry;
  delay: number;
  styles: ReturnType<typeof createStyles>;
}): JSX.Element {
  const toLocalLabels = fillFieldLabels(entry.toLocal);
  const toRemoteLabels = fillFieldLabels(entry.toRemote);
  return (
    <FadeRise delay={delay} rise={8}>
      <View style={styles.metaEntry}>
        <Text style={styles.metaName} numberOfLines={2}>
          {entry.name}
        </Text>
        {toLocalLabels.length > 0 ? (
          <Text style={styles.metaLine}>
            از رایانه روی این گوشی پر می‌شود: {toLocalLabels.join('، ')}
          </Text>
        ) : null}
        {toRemoteLabels.length > 0 ? (
          <Text style={styles.metaLine}>
            از این گوشی روی رایانه پر می‌شود: {toRemoteLabels.join('، ')}
          </Text>
        ) : null}
        {entry.conflicts.map((conflict) => (
          <Text key={conflict.field} style={styles.conflictLine}>
            تضاد در {FIELD_FA[conflict.field]}: «{ltrRun(persianDigits(conflict.localValue))}»
            این گوشی می‌ماند، نه «{ltrRun(persianDigits(conflict.remoteValue))}» رایانه.
          </Text>
        ))}
      </View>
    </FadeRise>
  );
});

export function SyncScreen(props: SyncScreenProps): JSX.Element {
  const { theme } = useTheme();
  const styles = stylesForTheme(createStyles, theme);
  const { initialAddress, initialAddressDraft, onAddressDraftChange, onBack, onConnect, onExecute, onCancel, onRememberAddress, initialPhase, initialErrorText } = props;

  const [phase, setPhase] = useState<SyncPhase>(
    props.initialSavedPhase ?? initialPhase ?? { kind: 'connect' },
  );
  const [address, setAddress] = useState(initialAddressDraft ?? initialAddress ?? '');
  const changeAddress = useCallback(
    (next: string): void => {
      setAddress(next);
      onAddressDraftChange?.(next);
    },
    [onAddressDraftChange],
  );
  const [pin, setPin] = useState('');
  const [focus, setFocus] = useState<string | null>(null);
  const [connectedBaseUrl, setConnectedBaseUrl] = useState(props.initialConnectedBaseUrl ?? '');
  const [connectBusy, setConnectBusy] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(initialErrorText ?? null);
  const [scanning, setScanning] = useState(false);
  const [cameraPermission, requestCameraPermission] = useCameraPermissions();
  const scanHandledRef = useRef(false);
  const [checkedDownloads, setCheckedDownloads] = useState<ReadonlySet<string>>(() =>
    props.initialCheckedDownloads
      ? new Set(props.initialCheckedDownloads)
      : initialPhase?.kind === 'preview'
        ? new Set(initialPhase.plan.downloads.map((d) => d.sha256))
        : new Set(),
  );
  const [checkedUploads, setCheckedUploads] = useState<ReadonlySet<string>>(() =>
    props.initialCheckedUploads
      ? new Set(props.initialCheckedUploads)
      : initialPhase?.kind === 'preview'
        ? new Set(initialPhase.plan.uploads.map((u) => u.sha256))
        : new Set(),
  );
  // Held-state reporting goes through refs so an in-flight connect or
  // execute that finishes after this screen unmounted still lands in
  // the shell-held state instead of dropping its result.
  const heldNotifyRef = useRef({ onSavedPhaseChange: props.onSavedPhaseChange, onSelectionChange: props.onSelectionChange });
  heldNotifyRef.current.onSavedPhaseChange = props.onSavedPhaseChange;
  heldNotifyRef.current.onSelectionChange = props.onSelectionChange;
  const checkedDownloadsRef = useRef(checkedDownloads);
  const checkedUploadsRef = useRef(checkedUploads);
  const connectedBaseUrlRef = useRef(connectedBaseUrl);
  const changePhase = useCallback((next: SyncPhase): void => {
    setPhase(next);
    heldNotifyRef.current.onSavedPhaseChange?.(next);
  }, []);
  const notifySelection = useCallback(
    (downloads: ReadonlySet<string>, uploads: ReadonlySet<string>, baseUrl: string): void => {
      heldNotifyRef.current.onSelectionChange?.([...downloads], [...uploads], baseUrl);
    },
    [],
  );
  const [showAllDownloads, setShowAllDownloads] = useState(false);
  const [showAllUploads, setShowAllUploads] = useState(false);
  const [showAllMeta, setShowAllMeta] = useState(false);
  const [showAllSkipped, setShowAllSkipped] = useState(false);
  const expandedForPlanRef = useRef<SyncPlan | null>(null);

  useEffect(() => {
    if (phase.kind !== 'preview') return;
    if (expandedForPlanRef.current === phase.plan) return;
    expandedForPlanRef.current = phase.plan;
    setShowAllDownloads(false);
    setShowAllUploads(false);
    setShowAllMeta(false);
    setShowAllSkipped(false);
  }, [phase]);

  const previewPlan = phase.kind === 'preview' ? phase.plan : null;
  const visibleDownloads = useMemo(
    () => (previewPlan ? (showAllDownloads ? previewPlan.downloads : previewPlan.downloads.slice(0, PREVIEW_RENDER_LIMIT)) : []),
    [previewPlan, showAllDownloads],
  );
  const visibleUploads = useMemo(
    () => (previewPlan ? (showAllUploads ? previewPlan.uploads : previewPlan.uploads.slice(0, PREVIEW_RENDER_LIMIT)) : []),
    [previewPlan, showAllUploads],
  );
  const visibleMetadata = useMemo(
    () => (previewPlan ? (showAllMeta ? previewPlan.metadata : previewPlan.metadata.slice(0, PREVIEW_RENDER_LIMIT)) : []),
    [previewPlan, showAllMeta],
  );
  const visibleSkipped = useMemo(
    () => (previewPlan ? (showAllSkipped ? previewPlan.skipped : previewPlan.skipped.slice(0, PREVIEW_RENDER_LIMIT)) : []),
    [previewPlan, showAllSkipped],
  );
  const selectedDownloads = useMemo(
    () => (previewPlan ? previewPlan.downloads.filter((d) => checkedDownloads.has(d.sha256)) : []),
    [previewPlan, checkedDownloads],
  );
  const selectedUploads = useMemo(
    () => (previewPlan ? previewPlan.uploads.filter((u) => checkedUploads.has(u.sha256)) : []),
    [previewPlan, checkedUploads],
  );
  const downloadBytes = useMemo(
    () => selectedDownloads.reduce((sum, d) => sum + d.size, 0),
    [selectedDownloads],
  );
  const uploadBytes = useMemo(
    () => selectedUploads.reduce((sum, u) => sum + u.size, 0),
    [selectedUploads],
  );
  const metaWork = previewPlan ? previewPlan.metaToLocalCount + previewPlan.metaToRemoteCount : 0;
  const hasMetaEntries = useMemo(
    () =>
      previewPlan
        ? previewPlan.metadata.some((m) => !fillIsEmpty(m.toLocal) || !fillIsEmpty(m.toRemote) || m.conflicts.length > 0)
        : false,
    [previewPlan],
  );
  const downloadMetaBySha = useMemo(() => {
    const map = new Map<string, string>();
    if (previewPlan) {
      for (const item of previewPlan.downloads) {
        const subjectText = item.remote.subject ? `درس: ${item.remote.subject}` : null;
        map.set(item.sha256, subjectText ? `${formatBytes(item.size)} · ${subjectText}` : formatBytes(item.size));
      }
    }
    return map;
  }, [previewPlan]);
  const uploadMetaBySha = useMemo(() => {
    const map = new Map<string, string>();
    if (previewPlan) {
      for (const item of previewPlan.uploads) map.set(item.sha256, formatBytes(item.size));
    }
    return map;
  }, [previewPlan]);

  const normalizedAddress = parseSyncAddress(address);

  const doConnect = async (): Promise<void> => {
    setErrorText(null);
    const baseUrl = parseSyncAddress(address);
    if (!baseUrl) {
      setErrorText(syncErrorFa('bad-address'));
      return;
    }
    if (!isLocalSyncAddress(baseUrl)) {
      setErrorText('نشانی باید نشانی شبکهٔ محلی باشد؛ رایانه باید روی همان وای‌فای این گوشی باشد.');
      return;
    }
    const normalizedPin = validPin(pin);
    if (!normalizedPin) {
      setErrorText(syncErrorFa('bad-pin'));
      return;
    }
    setConnectBusy(true);
    try {
      const plan = await onConnect(baseUrl, normalizedPin);
      onRememberAddress(baseUrl);
      changeAddress(baseUrl);
      connectedBaseUrlRef.current = baseUrl;
      setConnectedBaseUrl(baseUrl);
      const downloads = new Set(plan.downloads.map((d) => d.sha256));
      const uploads = new Set(plan.uploads.map((u) => u.sha256));
      checkedDownloadsRef.current = downloads;
      checkedUploadsRef.current = uploads;
      setCheckedDownloads(downloads);
      setCheckedUploads(uploads);
      notifySelection(downloads, uploads, baseUrl);
      changePhase({ kind: 'preview', plan });
    } catch (e) {
      setErrorText(e instanceof SyncError ? syncErrorFa(e.code) : syncErrorFa('http'));
    } finally {
      setConnectBusy(false);
    }
  };

  const startScan = async (): Promise<void> => {
    setErrorText(null);
    if (!cameraPermission?.granted) {
      const res = await requestCameraPermission();
      if (!res.granted) {
        setErrorText('اجازهٔ دوربین داده نشد؛ نشانی را دستی بنویسید.');
        return;
      }
    }
    scanHandledRef.current = false;
    setScanning(true);
  };

  const handleBarcode = (data: string): void => {
    if (scanHandledRef.current) return;
    const parsed = parseScannedAddress(data);
    if (!parsed) return; // not a desktop address — keep looking
    scanHandledRef.current = true;
    changeAddress(parsed);
    setScanning(false);
    if (!isLocalSyncAddress(parsed)) {
      setErrorText('نشانی این کد QR نشانی شبکهٔ محلی نیست؛ نشانی رایانه روی همان وای‌فای را بررسی کنید.');
    }
  };

  const toggleDownload = useCallback(
    (sha: string): void => {
      const next = new Set(checkedDownloadsRef.current);
      if (next.has(sha)) next.delete(sha);
      else next.add(sha);
      checkedDownloadsRef.current = next;
      setCheckedDownloads(next);
      notifySelection(next, checkedUploadsRef.current, connectedBaseUrlRef.current);
    },
    [notifySelection],
  );
  const toggleUpload = useCallback(
    (sha: string): void => {
      const next = new Set(checkedUploadsRef.current);
      if (next.has(sha)) next.delete(sha);
      else next.add(sha);
      checkedUploadsRef.current = next;
      setCheckedUploads(next);
      notifySelection(checkedDownloadsRef.current, next, connectedBaseUrlRef.current);
    },
    [notifySelection],
  );

  const doExecute = async (plan: SyncPlan): Promise<void> => {
    const selection: SyncSelection = {
      baseUrl: connectedBaseUrl,
      pin: validPin(pin) ?? '',
      downloads: plan.downloads.filter((d) => checkedDownloads.has(d.sha256)),
      uploads: plan.uploads.filter((u) => checkedUploads.has(u.sha256)),
      metadata: plan.metadata,
    };
    const total =
      selection.downloads.length +
      selection.uploads.length +
      selection.metadata.filter((m) => !fillIsEmpty(m.toRemote) || !fillIsEmpty(m.toLocal)).length;
    changePhase({
      kind: 'running',
      progress: { label: 'در حال آماده‌سازی…', done: 0, total, currentName: null },
    });
    setErrorText(null);
    try {
      const result = await onExecute(selection, (progress) =>
        changePhase({ kind: 'running', progress }),
      );
      changePhase({ kind: 'result', result });
    } catch (e) {
      const detail =
        e instanceof SyncError
          ? syncErrorFa(e.code)
          : e instanceof Error && e.message
            ? `${syncErrorFa('http')}\n${e.message.slice(0, 200)}`
            : syncErrorFa('http');
      setErrorText(detail);
      changePhase({ kind: 'preview', plan });
    }
  };

  if (phase.kind === 'running') {
    const { progress } = phase;
    const percent =
      progress.total > 0 ? Math.min(100, Math.round((progress.done / progress.total) * 100)) : 0;
    return (
      <View style={styles.root}>
        <BackBar title="همگام‌سازی با رایانه" onBack={onBack} />
        <FadeRise style={styles.runningBox}>
          <ActivityIndicator size="large" color={theme.accent} />
          <Text style={styles.runningLabel}>{progress.label}</Text>
          {progress.currentName ? (
            <Text style={styles.runningCurrent} numberOfLines={2}>
              {progress.currentName}
            </Text>
          ) : null}
          <Text style={styles.runningCount}>
            {fa(progress.done)} از {fa(progress.total)}
          </Text>
          <View style={styles.progressTrack}>
            <ProgressFill percent={percent} styles={styles} />
          </View>
          <AnimatedPressable onPress={onCancel} style={styles.cancelButton} innerStyle={styles.cancelButtonInner}>
            <Text style={styles.cancelText}>لغو همگام‌سازی</Text>
          </AnimatedPressable>
          <Text style={styles.runningHint}>
            فایل‌های تمام‌شده ذخیره می‌شوند؛ با لغو هم می‌توانی باقی‌مانده را بعداً همگام کنی.
          </Text>
        </FadeRise>
      </View>
    );
  }

  if (phase.kind === 'result') {
    const { result } = phase;
    return (
      <View style={styles.root}>
        <BackBar title="نتیجهٔ همگام‌سازی" onBack={onBack} />
        <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
          {result.cancelled ? (
            <FadeRise style={styles.warningCard}>
              <Text style={styles.warningText}>
                همگام‌سازی لغو شد؛ فایل‌های تمام‌شده ذخیره شده‌اند و با اجرای دوباره،
                باقی‌مانده‌ها همگام می‌شوند.
              </Text>
            </FadeRise>
          ) : null}
          <FadeRise delay={60} style={styles.card}>
            <View style={styles.statRow}>
              <Text style={styles.rowTitle}>از رایانه دریافت شد</Text>
              <Text style={styles.statValue}>{fa(result.downloaded)}</Text>
            </View>
            <View style={styles.statRow}>
              <Text style={styles.rowTitle}>به رایانه فرستاده شد</Text>
              <Text style={styles.statValue}>{fa(result.uploaded)}</Text>
            </View>
            <View style={styles.statRow}>
              <Text style={styles.rowTitle}>اطلاعات روی این گوشی تکمیل شد</Text>
              <Text style={styles.statValue}>{fa(result.metaLocal)}</Text>
            </View>
            <View style={styles.statRowLast}>
              <Text style={styles.rowTitle}>اطلاعات روی رایانه تکمیل شد</Text>
              <Text style={styles.statValue}>{fa(result.metaRemote)}</Text>
            </View>
          </FadeRise>

          {result.failed.length > 0 ? (
            <FadeRise delay={140}>
              <Text style={styles.sectionTitle}>ناموفق‌ها</Text>
              <View style={styles.card}>
                {result.failed.map((failure, index) => (
                  <View
                    key={`${failure.name}-${index}`}
                    style={index === result.failed.length - 1 ? styles.failRowLast : styles.failRow}
                  >
                    <Text style={styles.failName} numberOfLines={2}>
                      {failure.name}
                    </Text>
                    <Text style={styles.failReason}>{failure.reason}</Text>
                  </View>
                ))}
              </View>
            </FadeRise>
          ) : null}
        </ScrollView>
        <View style={styles.footer}>
          <AnimatedPressable
            onPress={() => {
              changePhase({ kind: 'connect' });
              void doConnect();
            }}
            style={styles.primaryButton}
            innerStyle={styles.primaryButtonInner}
          >
            <Text style={styles.primaryText}>همگام‌سازی دوباره</Text>
          </AnimatedPressable>
          <AnimatedPressable onPress={onBack} style={styles.secondaryButton} innerStyle={styles.secondaryButtonInner}>
            <Text style={styles.secondaryText}>بازگشت</Text>
          </AnimatedPressable>
        </View>
      </View>
    );
  }

  if (phase.kind === 'preview') {
    const { plan } = phase;
    const nothingToDo = selectedDownloads.length + selectedUploads.length === 0 && metaWork === 0;
    const buttonLabel =
      selectedDownloads.length + selectedUploads.length > 0
        ? `همگام‌سازی (${fa(selectedDownloads.length + selectedUploads.length)} فایل)`
        : 'تکمیل اطلاعات';
    const connectedLabel = connectedBaseUrl || normalizedAddress;

    return (
      <View style={styles.root}>
        <BackBar title="پیش‌نمایش همگام‌سازی" onBack={onBack} />
        <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
          <FadeRise>
            {connectedLabel ? (
              <Text selectable style={styles.connectedAddress}>
                رایانه: {ltr(connectedLabel)}
              </Text>
            ) : null}
            <Text style={styles.intro}>
              هیچ فایلی تا وقتی «همگام‌سازی» را نزنی جابه‌جا نمی‌شود. حذف‌ها همگام نمی‌شوند؛
              فایلی که در سطل زبالهٔ یکی از دو طرف است دوباره فرستاده نمی‌شود.
            </Text>
            {errorText ? <Text style={styles.errorText}>{errorText}</Text> : null}
          </FadeRise>

          {!validPin(pin) ? (
            <FadeRise delay={20} style={styles.card}>
              <Text style={styles.label}>رمز (PIN)</Text>
              <TextInput
                value={pin}
                onChangeText={setPin}
                placeholder="رمز ۶ رقمی"
                placeholderTextColor={theme.faint}
                style={[styles.input, styles.ltrInput]}
                keyboardType="number-pad"
                secureTextEntry
                autoCapitalize="none"
                autoCorrect={false}
                returnKeyType="done"
              />
              <Text style={styles.hint}>
                رمز ذخیره نمی‌شود؛ برای ادامهٔ همگام‌سازی، رمز رایانه را دوباره وارد کنید.
              </Text>
            </FadeRise>
          ) : null}

          {nothingToDo ? (
            <FadeRise delay={40} style={styles.card}>
              <Text style={styles.infoText}>
                فایل تازه‌ای برای همگام‌سازی نیست؛ کتابخانهٔ دو طرف همگام است.
              </Text>
            </FadeRise>
          ) : null}

          {plan.downloads.length > 0 ? (
            <FadeRise delay={80}>
              <Text style={styles.sectionTitle}>
                دریافت از رایانه ({fa(selectedDownloads.length)} از {fa(plan.downloads.length)} ·
                مجموع {formatBytes(downloadBytes)})
              </Text>
              <View style={styles.card}>
                {visibleDownloads.map((item, index) => (
                  <SyncCheckRow
                    key={item.sha256}
                    delay={Math.min(index, 8) * 35}
                    checked={checkedDownloads.has(item.sha256)}
                    sha={item.sha256}
                    onToggle={toggleDownload}
                    name={item.name}
                    meta={downloadMetaBySha.get(item.sha256) ?? ''}
                    styles={styles}
                  />
                ))}
                {!showAllDownloads && plan.downloads.length > PREVIEW_RENDER_LIMIT ? (
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => setShowAllDownloads(true)}
                    style={styles.showAllButton}
                  >
                    <Text style={styles.showAllText}>
                      نمایش همهٔ {fa(plan.downloads.length)} مورد
                    </Text>
                  </Pressable>
                ) : null}
              </View>
            </FadeRise>
          ) : null}

          {plan.uploads.length > 0 ? (
            <FadeRise delay={160}>
              <Text style={styles.sectionTitle}>
                ارسال به رایانه ({fa(selectedUploads.length)} از {fa(plan.uploads.length)} ·
                مجموع {formatBytes(uploadBytes)})
              </Text>
              <View style={styles.card}>
                {visibleUploads.map((item, index) => (
                  <SyncCheckRow
                    key={item.sha256}
                    delay={Math.min(index, 8) * 35}
                    checked={checkedUploads.has(item.sha256)}
                    sha={item.sha256}
                    onToggle={toggleUpload}
                    name={item.name}
                    meta={uploadMetaBySha.get(item.sha256) ?? ''}
                    styles={styles}
                  />
                ))}
                {!showAllUploads && plan.uploads.length > PREVIEW_RENDER_LIMIT ? (
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => setShowAllUploads(true)}
                    style={styles.showAllButton}
                  >
                    <Text style={styles.showAllText}>
                      نمایش همهٔ {fa(plan.uploads.length)} مورد
                    </Text>
                  </Pressable>
                ) : null}
              </View>
            </FadeRise>
          ) : null}

          {hasMetaEntries ? (
            <FadeRise delay={240}>
              <Text style={styles.sectionTitle}>تکمیل اطلاعات فایل‌های مشترک</Text>
              <View style={styles.card}>
                {visibleMetadata.map((entry, index) => (
                  <SyncMetaRow
                    key={entry.sha256}
                    entry={entry}
                    delay={Math.min(index, 8) * 35}
                    styles={styles}
                  />
                ))}
                {!showAllMeta && plan.metadata.length > PREVIEW_RENDER_LIMIT ? (
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => setShowAllMeta(true)}
                    style={styles.showAllButton}
                  >
                    <Text style={styles.showAllText}>
                      نمایش همهٔ {fa(plan.metadata.length)} مورد
                    </Text>
                  </Pressable>
                ) : null}
              </View>
            </FadeRise>
          ) : null}

          {plan.sameContentDifferentName.length > 0 ? (
            <FadeRise delay={300}>
              <Text style={styles.sectionTitle}>محتوای یکسان، نام متفاوت</Text>
              <View style={styles.card}>
                {plan.sameContentDifferentName.map((item) => (
                  <Text key={item.sha256} style={styles.metaLine}>
                    {ltrRun(item.localName)} — روی رایانه: {ltrRun(item.remoteName)} (نام‌ها دست نمی‌خورند)
                  </Text>
                ))}
              </View>
            </FadeRise>
          ) : null}

          {plan.skipped.length > 0 ? (
            <FadeRise delay={360}>
              <Text style={styles.sectionTitle}>ردشده‌ها ({fa(plan.skipped.length)})</Text>
              <View style={styles.card}>
                {visibleSkipped.map((item, index) => (
                  <Text
                    key={`${item.sha256 ?? 'nohash'}-${item.name}-${index}`}
                    style={styles.metaLine}
                  >
                    {ltrRun(item.name)} — {skippedReasonFa(item)}
                  </Text>
                ))}
                {!showAllSkipped && plan.skipped.length > PREVIEW_RENDER_LIMIT ? (
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => setShowAllSkipped(true)}
                    style={styles.showAllButton}
                  >
                    <Text style={styles.showAllText}>
                      نمایش همهٔ {fa(plan.skipped.length)} مورد
                    </Text>
                  </Pressable>
                ) : null}
              </View>
            </FadeRise>
          ) : null}
        </ScrollView>
        <View style={styles.footer}>
          <AnimatedPressable
            disabled={nothingToDo}
            accessibilityState={{ disabled: nothingToDo }}
            onPress={() => void doExecute(plan)}
            style={[styles.primaryButton, nothingToDo ? styles.primaryDisabled : null]}
            innerStyle={styles.primaryButtonInner}
          >
            <Text style={styles.primaryText}>{buttonLabel}</Text>
          </AnimatedPressable>
          <Text style={styles.footerTotals}>
            دریافت: {fa(selectedDownloads.length)} فایل ({formatBytes(downloadBytes)}) · ارسال:{' '}
            {fa(selectedUploads.length)} فایل ({formatBytes(uploadBytes)})
          </Text>
        </View>
      </View>
    );
  }

  return (
    <View style={styles.root}>
      <BackBar title="همگام‌سازی با رایانه" onBack={onBack} />
      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        <FadeRise>
          <Text style={styles.intro}>
            کتابخانهٔ این گوشی و کتابخانهٔ رایانه دوطرفه همگام می‌شوند: فایل‌های تازهٔ هر دو طرف
            ردوبدل می‌شود و اطلاعات خالی کامل می‌شود. نشانی و رمز را از پنجرهٔ «اشتراک‌گذاری» در
            برنامهٔ روی رایانه بردارید؛ رمز ذخیره نمی‌شود.
          </Text>
        </FadeRise>

        <FadeRise delay={70} style={styles.card}>
          <Text style={styles.label}>نشانی رایانه</Text>
          <TextInput
            value={address}
            onChangeText={changeAddress}
            onFocus={() => setFocus('address')}
            onBlur={() => setFocus(null)}
            placeholder="192.168.1.20:8765"
            placeholderTextColor={theme.faint}
            style={[styles.input, styles.ltrInput]}
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="done"
          />
          <FocusBar active={focus === 'address'} />
          {normalizedAddress ? (
            <Text selectable style={styles.addressHelper}>
              {normalizedAddress}
            </Text>
          ) : null}
          <AnimatedPressable
            onPress={() => {
              if (scanning) setScanning(false);
              else void startScan();
            }}
            style={styles.scanButton}
            innerStyle={styles.scanButtonInner}
          >
            <QrCode size={18} color={theme.text} strokeWidth={2} />
            <Text style={styles.secondaryText}>{scanning ? 'بستن دوربین' : 'اسکن کد QR رایانه'}</Text>
          </AnimatedPressable>
          {scanning ? (
            <FadeRise rise={8} style={styles.scannerBox}>
              {cameraPermission?.granted ? (
                <CameraView
                  style={styles.scanner}
                  facing="back"
                  barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
                  onBarcodeScanned={(e) => handleBarcode(e.data)}
                />
              ) : (
                <ActivityIndicator color={theme.accent} />
              )}
            </FadeRise>
          ) : null}
          <Text style={styles.label}>رمز (PIN)</Text>
          <TextInput
            value={pin}
            onChangeText={setPin}
            onFocus={() => setFocus('pin')}
            onBlur={() => setFocus(null)}
            placeholder="رمز ۶ رقمی"
            placeholderTextColor={theme.faint}
            style={[styles.input, styles.ltrInput]}
            keyboardType="number-pad"
            secureTextEntry
            returnKeyType="done"
            onSubmitEditing={() => void doConnect()}
          />
          <FocusBar active={focus === 'pin'} />
          <Text style={styles.hint}>
            هر دو دستگاه باید روی یک وای‌فای باشند و اشتراک‌گذاری در برنامهٔ روی رایانه روشن باشد.
          </Text>
          {errorText ? (
            <FadeRise rise={4}>
              <Text style={styles.errorText}>{errorText}</Text>
            </FadeRise>
          ) : null}
        </FadeRise>
      </ScrollView>
      <View style={styles.footer}>
        <AnimatedPressable
          disabled={connectBusy}
          accessibilityState={{ disabled: connectBusy }}
          onPress={() => void doConnect()}
          style={[styles.primaryButton, connectBusy ? styles.primaryDisabled : null]}
          innerStyle={styles.primaryButtonInner}
        >
          {connectBusy ? (
            <View style={styles.busyRow}>
              <ActivityIndicator color={theme.onAccent} />
              <Text style={styles.primaryText}>در حال اتصال…</Text>
            </View>
          ) : (
            <Text style={styles.primaryText}>اتصال و بررسی</Text>
          )}
        </AnimatedPressable>
      </View>
    </View>
  );
}

function createStyles(theme: ThemeTokens) {
  return StyleSheet.create({
    root: {
      flex: 1,
      backgroundColor: theme.background,
    },
    content: {
      paddingHorizontal: theme.spacing.lg,
      paddingTop: theme.spacing.lg,
      paddingBottom: theme.spacing.xl,
    },
    intro: {
      color: theme.muted,
      fontFamily: theme.font.regular,
      fontSize: 13.5,
      lineHeight: 24,
      textAlign: 'right',
      marginBottom: theme.spacing.md,
    },
    connectedAddress: {
      color: theme.text,
      fontFamily: theme.font.semiBold,
      fontSize: 14.5,
      lineHeight: 24,
      textAlign: 'left',
      marginBottom: theme.spacing.sm,
    },
    addressHelper: {
      color: theme.text,
      fontFamily: theme.font.semiBold,
      fontSize: 13.5,
      lineHeight: 22,
      textAlign: 'left',
      marginTop: theme.spacing.sm,
    },
    showAllButton: {
      minHeight: 48,
      alignItems: 'center',
      justifyContent: 'center',
      paddingVertical: theme.spacing.sm,
    },
    showAllText: {
      color: theme.accent,
      fontFamily: theme.font.semiBold,
      fontSize: 13.5,
      lineHeight: 22,
      textAlign: 'center',
    },
    sectionTitle: {
      color: theme.muted,
      fontFamily: theme.font.semiBold,
      fontSize: 13,
      lineHeight: 22,
      textAlign: 'right',
      marginTop: theme.spacing.lg,
      marginBottom: theme.spacing.sm,
    },
    card: {
      backgroundColor: theme.surface,
      borderRadius: theme.radius.lg,
      padding: theme.spacing.md,
    },
    label: {
      color: theme.text,
      fontFamily: theme.font.semiBold,
      fontSize: 13.5,
      lineHeight: 23,
      textAlign: 'right',
      marginBottom: theme.spacing.sm,
      marginTop: theme.spacing.sm,
    },
    input: {
      backgroundColor: theme.surface2,
      borderRadius: theme.radius.md,
      color: theme.text,
      fontFamily: theme.font.regular,
      fontSize: 15,
      lineHeight: 25,
      minHeight: 52,
      textAlign: 'right',
      paddingHorizontal: theme.spacing.md,
      paddingVertical: theme.spacing.sm + 2,
    },
    ltrInput: {
      textAlign: 'left',
    },
    hint: {
      color: theme.faint,
      fontFamily: theme.font.regular,
      fontSize: 12,
      lineHeight: 20,
      textAlign: 'right',
      marginTop: theme.spacing.sm,
    },
    errorText: {
      color: theme.danger,
      fontFamily: theme.font.medium,
      fontSize: 13,
      lineHeight: 22,
      textAlign: 'right',
      marginTop: theme.spacing.sm,
    },
    checkRow: {
      flexDirection: 'row-reverse',
      alignItems: 'flex-start',
      gap: theme.spacing.sm,
      paddingVertical: theme.spacing.sm,
      minHeight: 48,
    },
    checkRowPressed: {
      opacity: 0.7,
    },
    checkBox: {
      width: 24,
      height: 24,
      borderRadius: theme.radius.sm - 2,
      backgroundColor: theme.surface2,
      alignItems: 'center',
      justifyContent: 'center',
      marginTop: 2,
    },
    checkBoxChecked: {
      backgroundColor: theme.accent,
    },
    checkRowText: {
      flex: 1,
      minWidth: 0,
    },
    checkName: {
      color: theme.text,
      fontFamily: theme.font.semiBold,
      fontSize: 14,
      lineHeight: 24,
      textAlign: 'right',
    },
    checkMeta: {
      color: theme.faint,
      fontFamily: theme.font.regular,
      fontSize: 12,
      lineHeight: 20,
      textAlign: 'right',
      marginTop: 1,
    },
    metaEntry: {
      paddingVertical: theme.spacing.sm,
      borderBottomColor: theme.borderSoft,
      borderBottomWidth: 1,
    },
    metaName: {
      color: theme.text,
      fontFamily: theme.font.semiBold,
      fontSize: 14,
      lineHeight: 24,
      textAlign: 'right',
    },
    metaLine: {
      color: theme.muted,
      fontFamily: theme.font.regular,
      fontSize: 12.5,
      lineHeight: 21,
      textAlign: 'right',
      marginTop: 2,
    },
    conflictLine: {
      color: theme.warning,
      fontFamily: theme.font.regular,
      fontSize: 12.5,
      lineHeight: 21,
      textAlign: 'right',
      marginTop: 2,
    },
    infoText: {
      color: theme.muted,
      fontFamily: theme.font.regular,
      fontSize: 13.5,
      lineHeight: 23,
      textAlign: 'right',
    },
    warningCard: {
      backgroundColor: theme.warningBg,
      borderRadius: theme.radius.lg,
      padding: theme.spacing.md,
      marginBottom: theme.spacing.md,
    },
    warningText: {
      color: theme.text,
      fontFamily: theme.font.regular,
      fontSize: 13.5,
      lineHeight: 23,
      textAlign: 'right',
    },
    statRow: {
      flexDirection: 'row-reverse',
      alignItems: 'center',
      justifyContent: 'space-between',
      minHeight: 52,
      borderBottomColor: theme.borderSoft,
      borderBottomWidth: 1,
    },
    statRowLast: {
      flexDirection: 'row-reverse',
      alignItems: 'center',
      justifyContent: 'space-between',
      minHeight: 52,
    },
    rowTitle: {
      color: theme.text,
      fontFamily: theme.font.semiBold,
      fontSize: 14,
      lineHeight: 24,
      textAlign: 'right',
    },
    statValue: {
      color: theme.text,
      fontFamily: theme.font.semiBold,
      fontSize: 15,
      lineHeight: 25,
    },
    failRow: {
      paddingVertical: theme.spacing.sm,
      borderBottomColor: theme.borderSoft,
      borderBottomWidth: 1,
    },
    failRowLast: {
      paddingVertical: theme.spacing.sm,
    },
    failName: {
      color: theme.text,
      fontFamily: theme.font.semiBold,
      fontSize: 13.5,
      lineHeight: 23,
      textAlign: 'right',
    },
    failReason: {
      color: theme.danger,
      fontFamily: theme.font.regular,
      fontSize: 12.5,
      lineHeight: 21,
      textAlign: 'right',
      marginTop: 1,
    },
    footer: {
      paddingHorizontal: theme.spacing.lg,
      paddingTop: theme.spacing.sm,
      paddingBottom: theme.spacing.md,
      borderTopColor: theme.borderSoft,
      borderTopWidth: 1,
      backgroundColor: theme.background,
      gap: theme.spacing.sm,
    },
    primaryButton: {
      backgroundColor: theme.accent,
      borderRadius: theme.radius.md,
      minHeight: 54,
    },
    primaryButtonInner: {
      paddingHorizontal: theme.spacing.lg,
    },
    primaryDisabled: {
      opacity: 0.45,
    },
    primaryText: {
      color: theme.onAccent,
      fontFamily: theme.font.bold,
      fontSize: 15,
      lineHeight: 26,
      textAlign: 'right',
    },
    secondaryButton: {
      borderRadius: theme.radius.md,
      backgroundColor: theme.surface2,
      minHeight: 48,
    },
    secondaryButtonInner: {
      paddingHorizontal: theme.spacing.lg,
    },
    secondaryText: {
      color: theme.text,
      fontFamily: theme.font.medium,
      fontSize: 14,
      lineHeight: 24,
    },
    scanButton: {
      minHeight: 48,
      marginTop: theme.spacing.sm,
      borderRadius: theme.radius.md,
      backgroundColor: theme.surface2,
    },
    scanButtonInner: {
      flexDirection: 'row-reverse',
      alignItems: 'center',
      justifyContent: 'center',
      gap: theme.spacing.sm,
      paddingHorizontal: theme.spacing.lg,
    },
    scannerBox: {
      marginTop: theme.spacing.sm,
      borderRadius: theme.radius.lg,
      overflow: 'hidden',
      backgroundColor: theme.surface2,
      height: 260,
      alignItems: 'center',
      justifyContent: 'center',
    },
    scanner: {
      flex: 1,
      alignSelf: 'stretch',
    },
    footerTotals: {
      color: theme.muted,
      fontFamily: theme.font.regular,
      fontSize: 12.5,
      lineHeight: 21,
      textAlign: 'center',
    },
    busyRow: {
      flexDirection: 'row-reverse',
      alignItems: 'center',
      gap: theme.spacing.sm,
    },
    runningBox: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: theme.spacing.xl,
      gap: theme.spacing.md,
    },
    runningLabel: {
      color: theme.text,
      fontFamily: theme.font.semiBold,
      fontSize: 15,
      lineHeight: 25,
      textAlign: 'center',
    },
    runningCurrent: {
      color: theme.muted,
      fontFamily: theme.font.regular,
      fontSize: 13,
      lineHeight: 22,
      textAlign: 'center',
    },
    runningCount: {
      color: theme.accent,
      fontFamily: theme.font.semiBold,
      fontSize: 14,
      lineHeight: 24,
      textAlign: 'center',
    },
    progressTrack: {
      width: '100%',
      height: 8,
      borderRadius: theme.radius.pill,
      backgroundColor: theme.surface2,
      overflow: 'hidden',
    },
    progressFill: {
      height: '100%',
      backgroundColor: theme.accent,
    },
    cancelButton: {
      backgroundColor: theme.dangerBg,
      borderRadius: theme.radius.md,
      minHeight: 48,
      marginTop: theme.spacing.sm,
    },
    cancelButtonInner: {
      paddingHorizontal: theme.spacing.lg,
    },
    cancelText: {
      color: theme.danger,
      fontFamily: theme.font.semiBold,
      fontSize: 14,
      lineHeight: 24,
    },
    runningHint: {
      color: theme.faint,
      fontFamily: theme.font.regular,
      fontSize: 12.5,
      lineHeight: 21,
      textAlign: 'center',
    },
  });
}
