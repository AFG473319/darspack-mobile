/**
 * Shared notice bottom sheet: a check icon disc, a title and
 * message, an optional detail box, and one acknowledgement button.
 * Used for one-message outcomes (a save finished, a folder was
 * found) that need a single tap to dismiss. Hardware back, the
 * close button, and the backdrop all dismiss.
 *
 * The detail is rendered on its own line in a surface box, aligned
 * by its own direction, so long Latin file names stay intact
 * instead of breaking up the surrounding Persian sentence.
 */
import { memo } from 'react';
import type { JSX } from 'react';
import { Animated, Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { Check, X } from 'lucide-react-native';
import { AnimatedPressable, FadeRise, usePop } from './motion';
import { alignFor } from './bidi';
import { useTheme } from './ThemeContext';
import type { ThemeTokens } from './theme';
import { stylesForTheme } from './styleCache';

export interface NoticeSheetProps {
  visible: boolean;
  title: string;
  message: string;
  /** Optional own-line detail (a file name or path), selectable. */
  detail?: string;
  buttonLabel?: string;
  onClose: () => void;
}

export const NoticeSheet = memo(function NoticeSheet({
  visible,
  title,
  message,
  detail,
  buttonLabel = 'باشه',
  onClose,
}: NoticeSheetProps): JSX.Element {
  const { theme } = useTheme();
  const styles = stylesForTheme(createStyles, theme);
  const pop = usePop(visible);

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.modalRoot}>
        <Pressable style={styles.backdrop} onPress={onClose} accessibilityLabel="بستن" />
        <View style={styles.sheet}>
          <View style={styles.handle} />
          <View style={styles.sheetHeader}>
            <AnimatedPressable accessibilityLabel="بستن" onPress={onClose} style={styles.closeButton}>
              <X size={20} color={theme.muted} strokeWidth={2.2} />
            </AnimatedPressable>
          </View>

          <FadeRise rise={10} scaleFrom={0.6} style={styles.iconWrap}>
            <Animated.View style={[styles.iconCircle, pop]}>
              <Check size={26} color={theme.accent} strokeWidth={2.6} />
            </Animated.View>
          </FadeRise>

          <FadeRise delay={50} rise={8}>
            <Text style={styles.title}>{title}</Text>
          </FadeRise>
          <FadeRise delay={100} rise={8}>
            <Text style={styles.message}>{message}</Text>
          </FadeRise>

          {detail ? (
            <FadeRise delay={120} rise={8} style={styles.detailBox}>
              <Text style={[styles.detailText, { textAlign: alignFor(detail) }]} selectable>
                {detail}
              </Text>
            </FadeRise>
          ) : null}

          <FadeRise delay={150} rise={8} style={styles.buttonRow}>
            <AnimatedPressable onPress={onClose} style={styles.button}>
              <Text style={styles.buttonText}>{buttonLabel}</Text>
            </AnimatedPressable>
          </FadeRise>
        </View>
      </View>
    </Modal>
  );
});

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
      paddingHorizontal: theme.spacing.lg,
      paddingBottom: theme.spacing.xl,
      paddingTop: theme.spacing.sm,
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
      justifyContent: 'flex-start',
      minHeight: 44,
    },
    closeButton: {
      width: 44,
      height: 44,
      borderRadius: theme.radius.pill,
    },
    iconWrap: {
      alignItems: 'center',
      marginTop: theme.spacing.sm,
    },
    iconCircle: {
      width: 64,
      height: 64,
      borderRadius: 999,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.accentDim,
    },
    title: {
      color: theme.text,
      fontFamily: theme.font.bold,
      fontSize: 18,
      lineHeight: 30,
      textAlign: 'center',
      marginTop: theme.spacing.md,
    },
    message: {
      color: theme.muted,
      fontFamily: theme.font.regular,
      fontSize: 14,
      lineHeight: 24,
      textAlign: 'center',
      marginTop: theme.spacing.xs,
      paddingHorizontal: theme.spacing.lg,
    },
    detailBox: {
      backgroundColor: theme.surface2,
      borderRadius: theme.radius.md,
      marginTop: theme.spacing.md,
      paddingHorizontal: theme.spacing.md,
      paddingVertical: theme.spacing.sm + 2,
    },
    detailText: {
      color: theme.text,
      fontFamily: theme.font.medium,
      fontSize: 13,
      lineHeight: 21,
    },
    buttonRow: {
      marginTop: theme.spacing.xl,
    },
    button: {
      backgroundColor: theme.accent,
      borderRadius: theme.radius.md,
      minHeight: 54,
    },
    buttonText: {
      color: theme.onAccent,
      fontFamily: theme.font.bold,
      fontSize: 15,
      lineHeight: 25,
    },
  });
}
