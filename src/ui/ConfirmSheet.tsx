/**
 * Shared confirmation bottom sheet: a tinted icon disc, a title and
 * message, and cancel/confirm buttons. Used wherever an action
 * needs an explicit confirmation tap before it runs. Hardware back,
 * the close button, and the backdrop all cancel.
 */
import { memo } from 'react';
import type { JSX } from 'react';
import { Animated, Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { Check, Trash2, X } from 'lucide-react-native';
import { AnimatedPressable, FadeRise, usePop } from './motion';
import { useTheme } from './ThemeContext';
import type { ThemeTokens } from './theme';
import { stylesForTheme } from './styleCache';

export interface ConfirmSheetProps {
  visible: boolean;
  title: string;
  message: string;
  confirmLabel: string;
  cancelLabel?: string;
  /** Danger actions (delete) vs. accent actions (confirm/restore). */
  tone?: 'danger' | 'accent';
  onConfirm: () => void;
  onClose: () => void;
}

export const ConfirmSheet = memo(function ConfirmSheet({
  visible,
  title,
  message,
  confirmLabel,
  cancelLabel = 'لغو',
  tone = 'danger',
  onConfirm,
  onClose,
}: ConfirmSheetProps): JSX.Element {
  const { theme } = useTheme();
  const styles = stylesForTheme(createStyles, theme);
  const pop = usePop(visible);
  const danger = tone === 'danger';

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.modalRoot}>
        <Pressable style={styles.backdrop} onPress={onClose} accessibilityLabel={cancelLabel} />
        <View style={styles.sheet}>
          <View style={styles.handle} />
          <View style={styles.sheetHeader}>
            <AnimatedPressable accessibilityLabel="بستن" onPress={onClose} style={styles.closeButton}>
              <X size={20} color={theme.muted} strokeWidth={2.2} />
            </AnimatedPressable>
          </View>

          <FadeRise rise={10} scaleFrom={0.6} style={styles.iconWrap}>
            <Animated.View style={[styles.iconCircle, danger ? styles.iconCircleDanger : styles.iconCircleAccent, pop]}>
              {danger ? (
                <Trash2 size={26} color={theme.danger} strokeWidth={2} />
              ) : (
                <Check size={26} color={theme.accent} strokeWidth={2.6} />
              )}
            </Animated.View>
          </FadeRise>

          <FadeRise delay={50} rise={8}>
            <Text style={styles.title}>{title}</Text>
          </FadeRise>
          <FadeRise delay={100} rise={8}>
            <Text style={styles.message}>{message}</Text>
          </FadeRise>

          <FadeRise delay={150} rise={8} style={styles.buttonRow}>
            <AnimatedPressable
              onPress={onConfirm}
              style={[styles.confirmButton, danger ? styles.confirmButtonDanger : styles.confirmButtonAccent]}
            >
              <Text style={[styles.confirmText, danger ? styles.confirmTextDanger : null]}>
                {confirmLabel}
              </Text>
            </AnimatedPressable>
            <AnimatedPressable onPress={onClose} style={styles.cancelButton}>
              <Text style={styles.cancelText}>{cancelLabel}</Text>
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
    },
    iconCircleDanger: {
      backgroundColor: theme.dangerBg,
    },
    iconCircleAccent: {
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
    buttonRow: {
      flexDirection: 'row-reverse',
      gap: theme.spacing.md,
      marginTop: theme.spacing.xl,
    },
    confirmButton: {
      flex: 1,
      borderRadius: theme.radius.md,
      minHeight: 54,
    },
    confirmButtonDanger: {
      backgroundColor: theme.danger,
    },
    confirmButtonAccent: {
      backgroundColor: theme.accent,
    },
    confirmText: {
      color: theme.onAccent,
      fontFamily: theme.font.bold,
      fontSize: 15,
      lineHeight: 25,
    },
    confirmTextDanger: {
      color: theme.onDanger,
    },
    cancelButton: {
      flex: 1,
      backgroundColor: theme.surface2,
      borderRadius: theme.radius.md,
      minHeight: 54,
    },
    cancelText: {
      color: theme.text,
      fontFamily: theme.font.medium,
      fontSize: 15,
      lineHeight: 25,
    },
  });
}
