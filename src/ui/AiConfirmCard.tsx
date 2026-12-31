/**
 * App-level AI prompt cards (کارت‌های تأیید دستیار): the tool
 * confirmation and the sync-PIN sheet, rendered by App above every
 * screen so a background run can ask wherever the user currently is.
 * Persian lines stay right-aligned; Latin runs (file names) are
 * isolated on their own lines.
 */
import { useState } from 'react';
import type { JSX } from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import { Check, KeyRound, ShieldCheck, X } from 'lucide-react-native';
import { syncErrorFa, validPin } from '../library/syncClient';
import type { ToolCall } from '../ai/types';
import { alignFor, ltr } from './bidi';
import { useTheme } from './ThemeContext';
import type { ThemeTokens } from './theme';
import { stylesForTheme } from './styleCache';

export interface AiConfirmCardProps {
  title: string;
  lines: readonly string[] | null;
  /** Raw argument dump shown when no human lines exist (Latin, small). */
  fallbackText?: string | null;
  /** Chat/provider/model/tier context for the pending action. */
  contextLines?: readonly string[] | null;
  /** Egress disclosure (provider routing, title model) for this run. */
  egressNotice?: string | null;
  /** Injection-risk label of the tier this action runs under. */
  riskLabel?: string | null;
  onAccept: () => void;
  onDecline: () => void;
}

export function AiConfirmCard(props: AiConfirmCardProps): JSX.Element {
  const { theme } = useTheme();
  const styles = stylesForTheme(createStyles, theme);
  const { height: windowHeight } = useWindowDimensions();
  const lines = props.lines && props.lines.length > 0 ? props.lines : null;
  const contextLines =
    props.contextLines && props.contextLines.length > 0 ? props.contextLines : null;
  return (
    // A long confirmation scrolls its body instead of pushing the
    // accept/decline buttons off the screen.
    <View style={[styles.card, { maxHeight: Math.max(240, windowHeight * 0.72) }]}>
      <View style={styles.titleRow}>
        <ShieldCheck size={18} color={theme.accent} strokeWidth={2} />
        <Text style={styles.title}>{props.title}</Text>
      </View>
      <ScrollView style={styles.bodyScroll} bounces={false} showsVerticalScrollIndicator={false}>
        {contextLines
          ? contextLines.map((line, i) => (
              <Text key={`ctx-${i}`} selectable style={[styles.contextLine, { textAlign: alignFor(line) }]} numberOfLines={2}>
                {line}
              </Text>
            ))
          : null}
        {props.riskLabel ? (
          <Text selectable style={[styles.contextLine, styles.riskLine]} numberOfLines={3}>
            {props.riskLabel}
          </Text>
        ) : null}
        {lines
          ? lines.map((line, i) => (
              <Text
                key={i}
                selectable
                style={[styles.line, { textAlign: alignFor(line) }]}
                numberOfLines={6}
              >
                {line}
              </Text>
            ))
          : props.fallbackText ? (
              <Text selectable style={styles.fallback} numberOfLines={6}>
                {ltr(props.fallbackText)}
              </Text>
            ) : null}
        {props.egressNotice ? (
          <Text selectable style={[styles.contextLine, styles.egressLine]} numberOfLines={4}>
            {props.egressNotice}
          </Text>
        ) : null}
      </ScrollView>
      <View style={styles.buttons}>
        <Pressable accessibilityRole="button" onPress={props.onAccept} style={[styles.buttonYes]}>
          <Check size={16} color={theme.onAccent} strokeWidth={2.4} />
          <Text style={styles.buttonYesText}>انجام بده</Text>
        </Pressable>
        <Pressable accessibilityRole="button" onPress={props.onDecline} style={[styles.buttonNo]}>
          <X size={16} color={theme.danger} strokeWidth={2.4} />
          <Text style={styles.buttonNoText}>نه، انجام نده</Text>
        </Pressable>
      </View>
    </View>
  );
}

export interface AiPinCardProps {
  address?: string | null;
  /** Title of the chat asking for the PIN, shown so the asking chat is identifiable. */
  chatTitle?: string | null;
  onSubmit: (pin: string) => void;
  onCancel: () => void;
}

export function AiPinCard(props: AiPinCardProps): JSX.Element {
  const { theme } = useTheme();
  const styles = stylesForTheme(createStyles, theme);
  const [pinText, setPinText] = useState('');
  const [pinError, setPinError] = useState<string | null>(null);
  const valid = validPin(pinText) !== null;
  const submit = (): void => {
    const pin = validPin(pinText);
    if (pin) {
      setPinError(null);
      props.onSubmit(pin);
    } else {
      setPinError(syncErrorFa('bad-pin'));
    }
  };
  const address = props.address?.trim() ?? '';
  const chatTitle = props.chatTitle?.trim() ?? '';
  return (
    <View style={styles.card}>
      <View style={styles.titleRow}>
        <KeyRound size={18} color={theme.accent} strokeWidth={2} />
        <Text style={styles.title}>پین همگام‌سازی</Text>
      </View>
      {chatTitle ? (
        <Text selectable style={[styles.line, { textAlign: alignFor(chatTitle) }]}>
          گفتگو: {chatTitle}
        </Text>
      ) : null}
      {address ? (
        <Text selectable style={styles.addressLine}>
          رایانه: {ltr(address)}
        </Text>
      ) : null}
      <Text style={styles.line}>
        پین پنجرهٔ اشتراک‌گذاری رایانه را اینجا وارد کنید. پین فقط برای همین همگام‌سازی استفاده می‌شود،
        ذخیره نمی‌شود و به مدل هم نشان داده نمی‌شود.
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
        onSubmitEditing={submit}
      />
      {pinError ? (
        <Text style={[styles.line, styles.pinError]}>{pinError}</Text>
      ) : null}
      <View style={styles.buttons}>
        <Pressable
          accessibilityRole="button"
          disabled={!valid}
          onPress={submit}
          style={[styles.buttonYes, !valid ? styles.buttonDisabled : null]}
        >
          <Check size={16} color={theme.onAccent} strokeWidth={2.4} />
          <Text style={styles.buttonYesText}>ادامه</Text>
        </Pressable>
        <Pressable accessibilityRole="button" onPress={props.onCancel} style={[styles.buttonNo]}>
          <X size={16} color={theme.danger} strokeWidth={2.4} />
          <Text style={styles.buttonNoText}>لغو همگام‌سازی</Text>
        </Pressable>
      </View>
    </View>
  );
}

/** Cap for the raw argument dump (code points) in a confirm card. */
export const CONFIRM_FALLBACK_MAX_CHARS = 2000;

export function confirmFallbackText(call: ToolCall): string {
  try {
    const text = JSON.stringify(call.args ?? {}, null, 1) ?? '';
    const chars = Array.from(text);
    return chars.length > CONFIRM_FALLBACK_MAX_CHARS
      ? `${chars.slice(0, CONFIRM_FALLBACK_MAX_CHARS).join('')}…`
      : text;
  } catch {
    return '';
  }
}

function createStyles(theme: ThemeTokens) {
  return StyleSheet.create({
    card: {
      backgroundColor: theme.surface,
      borderRadius: theme.radius.lg,
      borderWidth: 1,
      borderColor: theme.accent,
      padding: theme.spacing.md,
      shadowColor: theme.text,
      shadowOpacity: 0.18,
      shadowRadius: 16,
      shadowOffset: { width: 0, height: 6 },
      elevation: 8,
    },
    bodyScroll: {
      flexShrink: 1,
    },
    titleRow: {
      flexDirection: 'row-reverse',
      alignItems: 'center',
      gap: theme.spacing.xs,
      marginBottom: theme.spacing.xs,
    },
    title: {
      flex: 1,
      color: theme.text,
      fontFamily: theme.font.semiBold,
      fontSize: 14.5,
      textAlign: 'right',
    },
    line: {
      color: theme.muted,
      fontFamily: theme.font.regular,
      fontSize: 13,
      lineHeight: 22,
      marginTop: 2,
    },
    contextLine: {
      color: theme.faint,
      fontFamily: theme.font.regular,
      fontSize: 12,
      lineHeight: 20,
      marginTop: 2,
      textAlign: 'right',
    },
    riskLine: {
      color: theme.danger,
    },
    egressLine: {
      marginTop: theme.spacing.sm,
    },
    pinError: {
      color: theme.danger,
    },
    addressLine: {
      color: theme.text,
      fontFamily: theme.font.semiBold,
      fontSize: 14.5,
      lineHeight: 24,
      textAlign: 'left',
      marginTop: theme.spacing.xs,
    },
    fallback: {
      color: theme.faint,
      fontFamily: theme.font.regular,
      fontSize: 11.5,
      lineHeight: 18,
      textAlign: 'left',
      marginTop: theme.spacing.xs,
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
    buttons: {
      flexDirection: 'row-reverse',
      gap: theme.spacing.sm,
      marginTop: theme.spacing.md,
    },
    buttonYes: {
      flexDirection: 'row-reverse',
      alignItems: 'center',
      justifyContent: 'center',
      gap: theme.spacing.xs,
      minHeight: 46,
      paddingHorizontal: theme.spacing.md,
      borderRadius: theme.radius.md,
      backgroundColor: theme.accent,
    },
    buttonYesText: {
      color: theme.onAccent,
      fontFamily: theme.font.semiBold,
      fontSize: 13.5,
    },
    buttonNo: {
      flexDirection: 'row-reverse',
      alignItems: 'center',
      justifyContent: 'center',
      gap: theme.spacing.xs,
      minHeight: 46,
      paddingHorizontal: theme.spacing.md,
      borderRadius: theme.radius.md,
      backgroundColor: theme.surface2,
    },
    buttonNoText: {
      color: theme.danger,
      fontFamily: theme.font.medium,
      fontSize: 13.5,
    },
    buttonDisabled: { opacity: 0.45 },
  });
}
