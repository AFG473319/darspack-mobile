/**
 * Small shared controls: the choice chip used by every classification
 * form. Selecting a chip pulses it; pressing scales it toward the
 * finger. Full-size (44px minimum) so Persian glyphs are never clipped.
 */
import { useEffect, useRef } from 'react';
import type { JSX } from 'react';
import { Animated, Easing, Pressable, StyleSheet, Text } from 'react-native';
import { useTheme } from './ThemeContext';
import type { ThemeTokens } from './theme';
import { stylesForTheme } from './styleCache';

export function Chip({
  label,
  active,
  onPress,
}: {
  label: string;
  active: boolean;
  onPress: () => void;
}): JSX.Element {
  const { theme } = useTheme();
  const styles = stylesForTheme(createStyles, theme);
  const scale = useRef(new Animated.Value(1)).current;

  // Selecting pulses the chip once, then it settles.
  useEffect(() => {
    if (!active) return;
    scale.setValue(0.92);
    Animated.spring(scale, {
      toValue: 1,
      stiffness: 300,
      damping: 17,
      mass: 0.6,
      useNativeDriver: true,
    }).start();
  }, [active, scale]);

  return (
    <Animated.View style={{ transform: [{ scale }], alignSelf: 'flex-start' }}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ selected: active }}
        onPress={onPress}
        onPressIn={() =>
          Animated.timing(scale, {
            toValue: 0.95,
            duration: 80,
            easing: Easing.out(Easing.cubic),
            useNativeDriver: true,
          }).start()
        }
        onPressOut={() =>
          Animated.timing(scale, {
            toValue: 1,
            duration: 120,
            easing: Easing.out(Easing.cubic),
            useNativeDriver: true,
          }).start()
        }
        style={[styles.chip, active ? styles.chipActive : null]}
      >
        <Text style={[styles.chipText, active ? styles.chipTextActive : null]}>{label}</Text>
      </Pressable>
    </Animated.View>
  );
}

function createStyles(theme: ThemeTokens) {
  return StyleSheet.create({
    chip: {
      backgroundColor: theme.surface2,
      borderRadius: theme.radius.pill,
      minHeight: 44,
      justifyContent: 'center',
      paddingHorizontal: theme.spacing.lg,
      paddingVertical: theme.spacing.sm + 2,
    },
    chipActive: {
      backgroundColor: theme.text,
    },
    chipText: {
      color: theme.text,
      fontFamily: theme.font.medium,
      fontSize: 14,
      lineHeight: 24,
      textAlign: 'right',
    },
    chipTextActive: {
      color: theme.background,
    },
  });
}
