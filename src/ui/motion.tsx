/**
 * Shared motion primitives.
 *
 * One entrance treatment (fade + short rise, staggered by the caller
 * with a small delay), one press treatment (a quick scale toward the
 * finger), and a focus underline for text fields. Everything honours
 * the system reduce-motion setting: with it on, elements simply appear
 * in their final state.
 */
import { useEffect, useRef, useState } from 'react';
import type { JSX, ReactNode } from 'react';
import {
  AccessibilityInfo,
  Animated,
  Easing,
  Pressable,
  StyleSheet,
  View,
} from 'react-native';
import type { StyleProp, ViewStyle } from 'react-native';
import { useTheme } from './ThemeContext';

const ENTRANCE_MS = 260;

/**
 * Spring shared by the section switch pill and the home-section
 * layers, so the pill travel and the content move land together.
 */
export const SECTION_SPRING = {
  stiffness: 300,
  damping: 24,
  mass: 0.85,
} as const;

export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    let cancelled = false;
    AccessibilityInfo.isReduceMotionEnabled()
      .then((value) => {
        if (!cancelled) setReduced(value);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);
  return reduced;
}

/** Mount entrance: opacity + a short rise (and optional settle scale). */
export function useEnter(
  delay = 0,
  opts?: { rise?: number; scaleFrom?: number },
): { opacity: Animated.Value; transform: Array<{ translateY: Animated.AnimatedNode } | { scale: Animated.AnimatedNode }> } {
  const reduced = useReducedMotion();
  const anim = useRef(new Animated.Value(0)).current;
  const rise = opts?.rise ?? 12;
  const scaleFrom = opts?.scaleFrom ?? 1;

  useEffect(() => {
    if (reduced) {
      anim.setValue(1);
      return;
    }
    anim.setValue(0);
    const animation = Animated.timing(anim, {
      toValue: 1,
      duration: ENTRANCE_MS,
      delay,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    });
    animation.start();
    return () => animation.stop();
  }, [anim, delay, reduced]);

  return {
    opacity: anim,
    transform: [
      {
        translateY: anim.interpolate({
          inputRange: [0, 1],
          outputRange: [rise, 0],
        }),
      },
      {
        scale: anim.interpolate({
          inputRange: [0, 1],
          outputRange: [scaleFrom, 1],
        }),
      },
    ],
  };
}

export function FadeRise({
  delay = 0,
  rise,
  scaleFrom,
  style,
  children,
}: {
  delay?: number;
  rise?: number;
  scaleFrom?: number;
  style?: StyleProp<ViewStyle>;
  children: ReactNode;
}): JSX.Element {
  const anim = useEnter(delay, { rise, scaleFrom });
  return <Animated.View style={[style, anim]}>{children}</Animated.View>;
}

/**
 * A boolean state as a 0..1 fade: animates in when it turns on and,
 * when it turns off, keeps reporting `present` until the fade-out
 * finishes so the caller can unmount on completion instead of in one
 * frame. Reduced motion jumps straight to the end state.
 */
export function useActiveFade(
  active: boolean,
  opts?: { enterMs?: number; exitMs?: number },
): { value: Animated.Value; present: boolean } {
  const reduced = useReducedMotion();
  const enterMs = opts?.enterMs ?? 180;
  const exitMs = opts?.exitMs ?? 180;
  const value = useRef(new Animated.Value(active ? 1 : 0)).current;
  const [present, setPresent] = useState(active);

  useEffect(() => {
    if (reduced) {
      value.setValue(active ? 1 : 0);
      setPresent(active);
      return undefined;
    }
    if (active) {
      setPresent(true);
      const animation = Animated.timing(value, {
        toValue: 1,
        duration: enterMs,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      });
      animation.start();
      return () => animation.stop();
    }
    const animation = Animated.timing(value, {
      toValue: 0,
      duration: exitMs,
      easing: Easing.in(Easing.cubic),
      useNativeDriver: true,
    });
    animation.start(({ finished }) => {
      if (finished) setPresent(false);
    });
    return () => animation.stop();
  }, [active, reduced, value, enterMs, exitMs]);

  return { value, present };
}

/** Spring pop toward 1 whenever `active` turns true (checks, badges). */
export function usePop(active: boolean): { transform: Array<{ scale: Animated.AnimatedNode }> } {
  const value = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    if (!active) return;
    value.setValue(0.4);
    Animated.spring(value, {
      toValue: 1,
      stiffness: 260,
      damping: 16,
      mass: 0.7,
      useNativeDriver: true,
    }).start();
  }, [active, value]);
  return { transform: [{ scale: value }] };
}

/**
 * Pressable whose whole surface scales a little toward the finger.
 * `style` is the outer visual (fill, radius, size); `innerStyle` lays
 * out the content and fills the outer surface.
 */
export function AnimatedPressable({
  style,
  innerStyle,
  children,
  onPress,
  disabled,
  accessibilityLabel,
  accessibilityRole = 'button',
  accessibilityState,
}: {
  style?: StyleProp<ViewStyle>;
  innerStyle?: StyleProp<ViewStyle>;
  children: ReactNode;
  onPress?: () => void;
  disabled?: boolean;
  accessibilityLabel?: string;
  accessibilityRole?: 'button';
  accessibilityState?: { disabled?: boolean; selected?: boolean };
}): JSX.Element {
  const scale = useRef(new Animated.Value(1)).current;
  return (
    <Animated.View style={[style, { transform: [{ scale }] }]}>
      <Pressable
        accessibilityRole={accessibilityRole}
        accessibilityLabel={accessibilityLabel}
        accessibilityState={accessibilityState}
        disabled={disabled}
        onPress={onPress}
        onPressIn={() => {
          if (disabled) return;
          Animated.timing(scale, {
            toValue: 0.97,
            duration: 90,
            easing: Easing.out(Easing.cubic),
            useNativeDriver: true,
          }).start();
        }}
        onPressOut={() => {
          Animated.timing(scale, {
            toValue: 1,
            duration: 140,
            easing: Easing.out(Easing.cubic),
            useNativeDriver: true,
          }).start();
        }}
        style={[styles.fillCenter, innerStyle]}
      >
        {children}
      </Pressable>
    </Animated.View>
  );
}

/** Accent rule that grows under a focused text field. */
export function FocusBar({ active }: { active: boolean }): JSX.Element {
  const { theme } = useTheme();
  const value = useRef(new Animated.Value(active ? 1 : 0)).current;
  useEffect(() => {
    Animated.timing(value, {
      toValue: active ? 1 : 0,
      duration: 180,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    }).start();
  }, [active, value]);
  return (
    <View style={styles.focusBarWrap}>
      <Animated.View
        style={[
          styles.focusBar,
          {
            backgroundColor: theme.accent,
            opacity: value,
            transform: [{ scaleX: value }],
          },
        ]}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  fillCenter: {
    flex: 1,
    // Fill the whole outer surface even when a caller's outer style
    // centres its children (which would shrink the touch area to the
    // content and leave the visual edges of the button dead).
    // Stretch, not width:'100%': a percentage width inside a
    // content-sized outer surface (e.g. the header add button) has
    // no definite basis and inflates the button.
    alignSelf: 'stretch',
    alignItems: 'center',
    justifyContent: 'center',
  },
  focusBarWrap: {
    height: 6,
    paddingTop: 4,
  },
  focusBar: {
    height: 2,
    borderRadius: 1,
  },
});
