/**
 * Connection form: LAN address of the desktop computer + 6-digit PIN.
 *
 * Help text mirrors the desktop share dialog («اشتراک‌گذاری در شبکهٔ
 * محلی»): the desktop shows the address (IP and port — the port is
 * assigned when sharing starts) and a fresh random PIN each time.
 */
import { useState } from 'react';
import type { JSX } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
} from 'react-native';
import { latinDigits } from '../core/normalize';
import { theme } from './theme';

/** LAN connection settings, persisted via settings/storage. */
export interface LanConfig {
  baseUrl: string;
  pin: string;
}

export interface ConnectScreenProps {
  initial: LanConfig;
  onSave: (cfg: LanConfig) => void;
  onBack: () => void;
  onDisconnect?: () => void;
}

export function ConnectScreen({
  initial,
  onSave,
  onBack,
  onDisconnect,
}: ConnectScreenProps): JSX.Element {
  const [baseUrl, setBaseUrl] = useState(initial.baseUrl);
  const [pin, setPin] = useState(initial.pin);
  const [baseUrlError, setBaseUrlError] = useState<string | null>(null);
  const [pinError, setPinError] = useState<string | null>(null);

  const hasSavedConfig = Boolean(initial.baseUrl || initial.pin);

  const handlePinChange = (text: string): void => {
    // Accept Persian/Arabic digits, always store Latin digits (desktop hint).
    setPin(latinDigits(text).replace(/\D/g, '').slice(0, 6));
    if (pinError) setPinError(null);
  };

  const handleSave = (): void => {
    const cleanBaseUrl = baseUrl.trim().replace(/\/+$/, '');
    const cleanPin = latinDigits(pin).replace(/\D/g, '').slice(0, 6);
    let valid = true;

    if (!cleanBaseUrl) {
      setBaseUrlError('نشانی کامپیوتر را وارد کنید.');
      valid = false;
    } else {
      setBaseUrlError(null);
    }

    if (cleanPin.length !== 6) {
      setPinError('پین باید دقیقاً ۶ رقم باشد.');
      valid = false;
    } else {
      setPinError(null);
    }

    if (!valid) return;
    onSave({ baseUrl: cleanBaseUrl, pin: cleanPin });
  };

  return (
    <KeyboardAvoidingView
      style={styles.root}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <Pressable
        accessibilityRole="button"
        onPress={onBack}
        style={({ pressed }) => [styles.backButton, pressed ? styles.backPressed : null]}
      >
        <Text style={styles.backText}>بازگشت</Text>
      </Pressable>

      <ScrollView
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <Text style={styles.title}>اتصال به کامپیوتر</Text>
        <Text style={styles.subtitle}>
          در کامپیوتر درسپک، گزینهٔ «اشتراک‌گذاری در شبکهٔ محلی» را باز کنید؛
          نشانی کامپیوتر و رمز اتصال (PIN) نمایش داده می‌شود. همان نشانی و
          پین را اینجا وارد کنید. گوشی و کامپیوتر باید روی یک وای‌فای باشند.
        </Text>

        <Text style={styles.label}>آدرس کامپیوتر</Text>
        <TextInput
          value={baseUrl}
          onChangeText={(text) => {
            setBaseUrl(text);
            if (baseUrlError) setBaseUrlError(null);
          }}
          placeholder="مثلاً 192.168.1.5:12345"
          placeholderTextColor={theme.faint}
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="url"
          returnKeyType="next"
          style={styles.inputLtr}
        />
        {baseUrlError ? <Text style={styles.error}>{baseUrlError}</Text> : null}
        <Text style={styles.hint}>
          نشانی دقیقاً همان است که در پنجرهٔ اشتراک‌گذاری کامپیوتر می‌بینید؛
          شامل شمارهٔ پورت بعد از دو نقطه.
        </Text>

        <Text style={styles.label}>پین ۶ رقمی</Text>
        <TextInput
          value={pin}
          onChangeText={handlePinChange}
          placeholder="رمز ۶ رقمی"
          placeholderTextColor={theme.faint}
          keyboardType="number-pad"
          maxLength={6}
          secureTextEntry
          autoComplete="one-time-code"
          returnKeyType="done"
          onSubmitEditing={handleSave}
          style={styles.pinInput}
        />
        {pinError ? <Text style={styles.error}>{pinError}</Text> : null}
        <Text style={styles.hint}>رمز را با اعداد انگلیسی وارد کنید.</Text>

        <Pressable
          accessibilityRole="button"
          onPress={handleSave}
          style={({ pressed }) => [styles.primaryButton, pressed ? styles.primaryPressed : null]}
        >
          <Text style={styles.primaryText}>اتصال و ذخیره</Text>
        </Pressable>

        {onDisconnect && hasSavedConfig ? (
          <Pressable
            accessibilityRole="button"
            onPress={onDisconnect}
            style={({ pressed }) => [
              styles.disconnectButton,
              pressed ? styles.disconnectPressed : null,
            ]}
          >
            <Text style={styles.disconnectText}>قطع اتصال و پاک کردن اطلاعات</Text>
          </Pressable>
        ) : null}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: theme.background,
  },
  backButton: {
    alignSelf: 'flex-start',
    marginHorizontal: theme.spacing.lg,
    marginTop: theme.spacing.sm,
    paddingHorizontal: theme.spacing.md,
    paddingVertical: theme.spacing.sm,
    borderRadius: theme.radius.sm,
  },
  backPressed: {
    backgroundColor: theme.surface2,
  },
  backText: {
    color: theme.muted,
    fontFamily: theme.font.medium,
    fontSize: 14,
    textAlign: 'right',
  },
  content: {
    paddingHorizontal: theme.spacing.lg,
    paddingTop: theme.spacing.sm,
    paddingBottom: theme.spacing.xl,
  },
  title: {
    color: theme.text,
    fontFamily: theme.font.bold,
    fontSize: 20,
    lineHeight: 31,
    textAlign: 'right',
  },
  subtitle: {
    color: theme.muted,
    fontFamily: theme.font.regular,
    fontSize: 13.5,
    lineHeight: 22,
    textAlign: 'right',
    marginTop: theme.spacing.sm,
    marginBottom: theme.spacing.lg,
  },
  label: {
    color: theme.text,
    fontFamily: theme.font.semiBold,
    fontSize: 14,
    lineHeight: 21,
    textAlign: 'right',
    marginBottom: theme.spacing.sm,
  },
  inputLtr: {
    backgroundColor: theme.surface2,
    borderColor: theme.border,
    borderWidth: 1,
    borderRadius: theme.radius.md,
    color: theme.text,
    fontFamily: theme.font.regular,
    fontSize: 16,
    lineHeight: 24,
    textAlign: 'left',
    paddingHorizontal: theme.spacing.md,
    paddingVertical: theme.spacing.md,
  },
  pinInput: {
    backgroundColor: theme.surface2,
    borderColor: theme.border,
    borderWidth: 1,
    borderRadius: theme.radius.md,
    color: theme.text,
    fontFamily: theme.font.semiBold,
    fontSize: 20,
    lineHeight: 28,
    textAlign: 'center',
    letterSpacing: 6,
    paddingHorizontal: theme.spacing.md,
    paddingVertical: theme.spacing.md,
  },
  hint: {
    color: theme.faint,
    fontFamily: theme.font.regular,
    fontSize: 12.5,
    lineHeight: 19,
    textAlign: 'right',
    marginTop: theme.spacing.sm,
  },
  error: {
    color: theme.danger,
    fontFamily: theme.font.regular,
    fontSize: 13,
    lineHeight: 19,
    textAlign: 'right',
    marginTop: theme.spacing.sm,
  },
  primaryButton: {
    backgroundColor: theme.accent,
    borderRadius: theme.radius.md,
    alignItems: 'center',
    paddingVertical: theme.spacing.md,
    marginTop: theme.spacing.xl,
  },
  primaryPressed: {
    opacity: 0.85,
  },
  primaryText: {
    color: theme.onAccent,
    fontFamily: theme.font.bold,
    fontSize: 15.5,
    lineHeight: 24,
    textAlign: 'right',
  },
  disconnectButton: {
    borderColor: theme.border,
    borderWidth: 1,
    borderRadius: theme.radius.md,
    alignItems: 'center',
    paddingVertical: theme.spacing.md,
    marginTop: theme.spacing.md,
  },
  disconnectPressed: {
    backgroundColor: theme.surface2,
  },
  disconnectText: {
    color: theme.danger,
    fontFamily: theme.font.medium,
    fontSize: 14.5,
    lineHeight: 22,
    textAlign: 'right',
  },
});
