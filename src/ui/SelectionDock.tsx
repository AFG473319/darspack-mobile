/**
 * Multi-selection actions, as a floating dock.
 *
 * Replaces the old bar/card that pushed the list down when selection
 * began: the dock springs up over the bottom of the list instead, the
 * files stay where they were, and the count badge pops each time the
 * selection changes. Long labels are avoided — icon over a short word.
 */
import { useEffect, useMemo, useRef } from 'react';
import type { JSX } from 'react';
import { Animated, Pressable, StyleSheet, Text, View } from 'react-native';
import { X } from 'lucide-react-native';
import { persianDigits } from '../core/normalize';
import { useEnter, useReducedMotion } from './motion';
import { useTheme } from './ThemeContext';
import type { ThemeTokens } from './theme';

export interface DockAction {
  key: string;
  label: string;
  Icon: typeof X;
  danger?: boolean;
  disabled?: boolean;
  onPress: () => void;
}

export interface SelectionDockProps {
  count: number;
  actions: DockAction[];
  onClose: () => void;
}

export function SelectionDock({ count, actions, onClose }: SelectionDockProps): JSX.Element {
  const { theme } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const enter = useEnter(0, { rise: 18, scaleFrom: 0.99 });
  const reduced = useReducedMotion();

  const badgeScale = useRef(new Animated.Value(1)).current;
  // Pop once the count settles: during slide-to-select the count
  // changes continuously, and popping on every step reads as jitter.
  useEffect(() => {
    if (reduced) return undefined;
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
  }, [count, reduced, badgeScale]);

  return (
    <Animated.View style={[styles.dock, enter]} pointerEvents="box-none">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="لغو انتخاب"
        onPress={onClose}
        style={({ pressed }) => [styles.closeButton, pressed ? styles.pressed : null]}
      >
        <X size={19} color={theme.muted} strokeWidth={2.2} />
      </Pressable>
      <Animated.View style={[styles.countBadge, { transform: [{ scale: badgeScale }] }]}>
        <Text style={styles.countBadgeText}>{persianDigits(String(count))}</Text>
      </Animated.View>
      <Text style={styles.countLabel}>انتخاب شده</Text>
      <View style={styles.spacer} />
      {actions.map((action) => (
        <Pressable
          key={action.key}
          accessibilityRole="button"
          accessibilityLabel={action.label}
          disabled={action.disabled}
          onPress={action.onPress}
          style={({ pressed }) => [
            styles.action,
            action.disabled ? styles.actionDisabled : null,
            pressed ? styles.pressed : null,
          ]}
        >
          <action.Icon
            size={19}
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
      bottom: theme.spacing.lg,
      flexDirection: 'row-reverse',
      alignItems: 'center',
      gap: theme.spacing.xs,
      backgroundColor: theme.surface,
      borderColor: theme.border,
      borderWidth: 1,
      borderRadius: theme.radius.lg + 4,
      paddingHorizontal: theme.spacing.md,
      paddingVertical: theme.spacing.sm,
      shadowColor: '#000000',
      shadowOpacity: 0.22,
      shadowRadius: 14,
      shadowOffset: { width: 0, height: 6 },
      elevation: 8,
    },
    closeButton: {
      width: 44,
      height: 52,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: theme.radius.md,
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
      marginStart: theme.spacing.xs,
    },
    spacer: {
      flex: 1,
    },
    action: {
      // Share the dock width evenly instead of overflowing on
      // narrow screens.
      flex: 1,
      minWidth: 0,
      minHeight: 52,
      alignItems: 'center',
      justifyContent: 'center',
      gap: 3,
      borderRadius: theme.radius.md,
      paddingHorizontal: theme.spacing.xs,
    },
    actionDisabled: {
      opacity: 0.45,
    },
    actionLabel: {
      color: theme.text,
      fontFamily: theme.font.medium,
      fontSize: 11,
      lineHeight: 18,
    },
    actionLabelDanger: {
      color: theme.danger,
    },
  });
}
