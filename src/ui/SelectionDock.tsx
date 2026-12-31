/**
 * Multi-selection actions, as a floating dock.
 *
 * Replaces the old bar/card that pushed the list down when selection
 * began: the dock springs up over the bottom of the list instead, the
 * files stay where they were, and the count badge pops each time the
 * selection changes. Long labels are avoided — icon over a short word,
 * so every action keeps its full tap target and its label never clips.
 *
 * Dismissal mirrors the entrance: while `visible` is false the dock
 * stays mounted for one short sink-and-fade and only then unmounts.
 * The count and actions on screen during that exit are the last ones
 * shown while visible, so clearing the selection does not blank the
 * dock (count zero, every action greyed) mid-animation.
 */
import { useEffect, useRef, useState } from 'react';
import type { JSX } from 'react';
import { Animated, Easing, Pressable, StyleSheet, Text, View } from 'react-native';
import { X } from 'lucide-react-native';
import { persianDigits } from '../core/normalize';
import { useReducedMotion } from './motion';
import { useTheme } from './ThemeContext';
import type { ThemeTokens } from './theme';
import { stylesForTheme } from './styleCache';

const ENTER_MS = 260;
const EXIT_MS = 190;

export interface DockAction {
  key: string;
  /** Short visible label (icon over word); keep it to one short word. */
  label: string;
  /** Full spoken label when it is longer than the visible one. */
  accessibilityLabel?: string;
  Icon: typeof X;
  danger?: boolean;
  disabled?: boolean;
  onPress: () => void;
}

export interface SelectionDockProps {
  /** Whether the dock is shown; dropping it plays the exit before unmounting. */
  visible: boolean;
  count: number;
  actions: DockAction[];
  onClose: () => void;
}

export function SelectionDock({ visible, count, actions, onClose }: SelectionDockProps): JSX.Element | null {
  const { theme } = useTheme();
  const styles = stylesForTheme(createStyles, theme);
  const reduced = useReducedMotion();

  const progress = useRef(new Animated.Value(0)).current;
  const [mounted, setMounted] = useState(visible);
  // Last content shown while visible, replayed during the exit so the
  // dock keeps its count and enabled actions while it sinks away.
  const lastShownRef = useRef({ count, actions });
  useEffect(() => {
    if (visible) lastShownRef.current = { count, actions };
  }, [visible, count, actions]);
  const shownCount = visible ? count : lastShownRef.current.count;
  const shownActions = visible ? actions : lastShownRef.current.actions;

  useEffect(() => {
    if (visible) {
      setMounted(true);
      progress.stopAnimation();
      const animation = Animated.timing(progress, {
        toValue: 1,
        duration: reduced ? 0 : ENTER_MS,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      });
      animation.start();
      return () => animation.stop();
    }
    const animation = Animated.timing(progress, {
      toValue: 0,
      duration: reduced ? 0 : EXIT_MS,
      easing: Easing.in(Easing.cubic),
      useNativeDriver: true,
    });
    animation.start(({ finished }) => {
      if (finished) setMounted(false);
    });
    return () => animation.stop();
  }, [visible, reduced, progress]);

  const badgeScale = useRef(new Animated.Value(1)).current;
  // Pop once the count settles: during slide-to-select the count
  // changes continuously, and popping on every step reads as jitter.
  useEffect(() => {
    if (!visible || reduced) return undefined;
    const timer = setTimeout(() => {
      badgeScale.setValue(0.75);
      Animated.spring(badgeScale, {
        toValue: 1,
        stiffness: 320,
        damping: 16,
        mass: 0.6,
        useNativeDriver: true,
      }).start();
    }, 220);
    return () => clearTimeout(timer);
  }, [count, visible, reduced, badgeScale]);

  if (!mounted) return null;

  return (
    <Animated.View
      style={[
        styles.dock,
        {
          opacity: progress,
          transform: [
            { translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [28, 0] }) },
            { scale: progress.interpolate({ inputRange: [0, 1], outputRange: [0.97, 1] }) },
          ],
        },
      ]}
      pointerEvents={visible ? 'box-none' : 'none'}
      accessibilityElementsHidden={!visible}
      importantForAccessibility={visible ? 'auto' : 'no-hide-descendants'}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="لغو انتخاب"
        disabled={!visible}
        onPress={onClose}
        style={({ pressed }) => [styles.closeButton, pressed ? styles.closePressed : null]}
      >
        <X size={18} color={theme.muted} strokeWidth={2.2} />
      </Pressable>
      <Animated.View style={[styles.countBadge, { transform: [{ scale: badgeScale }] }]}>
        <Text style={styles.countBadgeText}>{persianDigits(String(shownCount))}</Text>
      </Animated.View>
      <Text style={styles.countLabel}>انتخاب شده</Text>
      <View style={styles.divider} />
      {shownActions.map((action) => (
        <Pressable
          key={action.key}
          accessibilityRole="button"
          accessibilityLabel={action.accessibilityLabel ?? action.label}
          accessibilityState={{ disabled: Boolean(action.disabled) || !visible }}
          disabled={action.disabled || !visible}
          onPress={action.onPress}
          style={({ pressed }) => [
            styles.action,
            action.danger ? styles.actionDanger : null,
            action.disabled ? styles.actionDisabled : null,
            pressed ? (action.danger ? styles.actionDangerPressed : styles.pressed) : null,
          ]}
        >
          <action.Icon
            size={20}
            color={action.danger ? theme.danger : theme.text}
            strokeWidth={2}
          />
          <Text
            style={[styles.actionLabel, action.danger ? styles.actionLabelDanger : null]}
            numberOfLines={1}
          >
            {action.label}
          </Text>
        </Pressable>
      ))}
    </Animated.View>
  );
}

function createStyles(theme: ThemeTokens) {
  return StyleSheet.create({
    dock: {
      position: 'absolute',
      zIndex: 10,
      left: theme.spacing.lg,
      right: theme.spacing.lg,
      bottom: theme.spacing.md,
      flexDirection: 'row-reverse',
      alignItems: 'center',
      gap: theme.spacing.xs,
      backgroundColor: theme.surface,
      borderColor: theme.border,
      borderWidth: 1,
      borderRadius: theme.radius.lg + 4,
      paddingHorizontal: theme.spacing.sm,
      paddingVertical: 6,
      shadowColor: '#000000',
      shadowOpacity: 0.22,
      shadowRadius: 14,
      shadowOffset: { width: 0, height: 6 },
      elevation: 8,
    },
    closeButton: {
      width: 44,
      height: 44,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: theme.radius.pill,
      backgroundColor: theme.surface2,
    },
    closePressed: {
      opacity: 0.7,
    },
    pressed: {
      backgroundColor: theme.surface2,
    },
    countBadge: {
      minWidth: 28,
      height: 28,
      borderRadius: 999,
      backgroundColor: theme.accent,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: theme.spacing.sm,
    },
    countBadgeText: {
      color: theme.onAccent,
      fontFamily: theme.font.bold,
      fontSize: 13,
      lineHeight: 20,
    },
    countLabel: {
      color: theme.text,
      fontFamily: theme.font.semiBold,
      fontSize: 13,
      lineHeight: 22,
      marginRight: theme.spacing.xs,
    },
    divider: {
      width: 1,
      height: 36,
      backgroundColor: theme.borderSoft,
      marginHorizontal: theme.spacing.xs,
    },
    action: {
      // Actions share all of the width left by the count cluster —
      // no spacer inflating the middle and squeezing them narrow.
      flex: 1,
      minWidth: 0,
      minHeight: 48,
      alignItems: 'center',
      justifyContent: 'center',
      gap: 3,
      borderRadius: theme.radius.md,
      paddingHorizontal: 2,
    },
    actionDanger: {
      backgroundColor: theme.dangerBg,
    },
    actionDangerPressed: {
      opacity: 0.75,
    },
    actionDisabled: {
      opacity: 0.45,
    },
    actionLabel: {
      color: theme.text,
      fontFamily: theme.font.medium,
      fontSize: 11.5,
      lineHeight: 18,
      textAlign: 'center',
    },
    actionLabelDanger: {
      color: theme.danger,
      fontFamily: theme.font.semiBold,
    },
  });
}
