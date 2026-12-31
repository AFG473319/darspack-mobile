/**
 * Top-level section switch (کتابخانه / برنامه‌ریزی) shown at the top
 * of both home sections. The active segment's pill springs between
 * the two halves when the section changes, and each segment's icon
 * and label colors ride the same progress value, so they reach
 * their active colors as the pill arrives. The planner segment
 * carries a small badge with the number of overdue and due-today
 * tasks.
 */
import { useEffect, useRef, useState } from 'react';
import type { JSX } from 'react';
import { Animated, Pressable, StyleSheet, Text, View } from 'react-native';
import { BookOpen, CalendarDays } from 'lucide-react-native';
import { persianDigits } from '../core/normalize';
import { SECTION_SPRING, useReducedMotion } from './motion';
import { useTheme } from './ThemeContext';
import type { ThemeTokens } from './theme';
import { stylesForTheme } from './styleCache';

export type HomeSection = 'library' | 'planner';

/** Total surface height: the 44dp segment plus the root's vertical padding. */
export const SECTION_SWITCH_HEIGHT = 52;

export interface SectionSwitchProps {
  active: HomeSection;
  onSelect: (section: HomeSection) => void;
  /** Overdue + due-today tasks; the badge hides at zero. */
  plannerBadge?: number;
}

export function SectionSwitch({ active, onSelect, plannerBadge = 0 }: SectionSwitchProps): JSX.Element {
  const { theme } = useTheme();
  const styles = stylesForTheme(createStyles, theme);
  const reduced = useReducedMotion();
  const [rootWidth, setRootWidth] = useState(0);

  // 0 = library (right half in RTL), 1 = planner (left half).
  const progress = useRef(new Animated.Value(active === 'planner' ? 1 : 0)).current;
  useEffect(() => {
    const toValue = active === 'planner' ? 1 : 0;
    if (reduced) {
      progress.setValue(toValue);
      return undefined;
    }
    // JS driver: the label/icon color interpolations below ride
    // the same value as the pill travel.
    const animation = Animated.spring(progress, {
      toValue,
      ...SECTION_SPRING,
      useNativeDriver: false,
    });
    animation.start();
    return () => animation.stop();
  }, [active, reduced, progress]);

  const pad = theme.spacing.xs;
  const gap = theme.spacing.xs;
  const segmentWidth = rootWidth > 0 ? (rootWidth - pad * 2 - gap) / 2 : 0;
  const indicatorX = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [segmentWidth + gap, 0],
  });

  const segment = (section: HomeSection, label: string, Icon: typeof BookOpen, badge: number): JSX.Element => {
    const isActive = active === section;
    // 0 while this segment is inactive, 1 once active; colors and
    // the icon crossfade follow it, in step with the pill.
    const amount =
      section === 'planner'
        ? progress.interpolate({ inputRange: [0, 1], outputRange: [0, 1], extrapolate: 'clamp' })
        : progress.interpolate({ inputRange: [0, 1], outputRange: [1, 0], extrapolate: 'clamp' });
    const labelColor = amount.interpolate({
      inputRange: [0, 1],
      outputRange: [theme.muted, theme.onAccent],
      extrapolate: 'clamp',
    });
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ selected: isActive }}
        accessibilityLabel={label}
        onPress={() => onSelect(section)}
        style={styles.segment}
      >
        <View style={styles.iconStack}>
          <Icon size={17} color={theme.muted} strokeWidth={2} />
          <Animated.View style={[styles.iconStackLayer, { opacity: amount }]}>
            <Icon size={17} color={theme.onAccent} strokeWidth={2} />
          </Animated.View>
        </View>
        <Animated.Text
          style={[styles.segmentText, isActive ? styles.segmentTextActive : null, { color: labelColor }]}
        >
          {label}
        </Animated.Text>
        {badge > 0 ? (
          <View style={[styles.badge, isActive ? styles.badgeActive : null]}>
            <Text style={[styles.badgeText, isActive ? null : styles.badgeTextInactive]}>
              {persianDigits(String(badge))}
            </Text>
          </View>
        ) : null}
      </Pressable>
    );
  };

  return (
    <View
      style={styles.root}
      onLayout={(event) => setRootWidth(event.nativeEvent.layout.width)}
    >
      <Animated.View
        style={[
          styles.indicator,
          {
            left: pad,
            width: segmentWidth,
            transform: [{ translateX: indicatorX }],
          },
        ]}
      />
      {segment('library', 'کتابخانه', BookOpen, 0)}
      {segment('planner', 'برنامه‌ریزی', CalendarDays, plannerBadge)}
    </View>
  );
}

function createStyles(theme: ThemeTokens) {
  return StyleSheet.create({
    root: {
      flexDirection: 'row-reverse',
      backgroundColor: theme.surface2,
      borderRadius: theme.radius.lg,
      padding: theme.spacing.xs,
      gap: theme.spacing.xs,
    },
    indicator: {
      position: 'absolute',
      top: theme.spacing.xs,
      bottom: theme.spacing.xs,
      borderRadius: theme.radius.md,
      backgroundColor: theme.accent,
    },
    segment: {
      flex: 1,
      flexDirection: 'row-reverse',
      alignItems: 'center',
      justifyContent: 'center',
      gap: theme.spacing.sm,
      minHeight: 44,
      borderRadius: theme.radius.md,
      paddingHorizontal: theme.spacing.sm,
    },
    segmentText: {
      color: theme.muted,
      fontFamily: theme.font.medium,
      fontSize: 14,
      lineHeight: 23,
    },
    segmentTextActive: {
      fontFamily: theme.font.bold,
    },
    iconStack: {
      width: 17,
      height: 17,
    },
    iconStackLayer: {
      position: 'absolute',
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
    },
    badge: {
      minWidth: 20,
      height: 20,
      borderRadius: 999,
      backgroundColor: theme.danger,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: 5,
    },
    badgeActive: {
      backgroundColor: theme.onAccent,
    },
    badgeText: {
      // The active badge sits on `onAccent` (always dark), so its text
      // stays light; the inactive badge is `danger`-filled and uses
      // the palette's own on-danger colour.
      color: '#ffffff',
      fontFamily: theme.font.bold,
      fontSize: 11,
      lineHeight: 15,
      textAlign: 'center',
    },
    badgeTextInactive: {
      color: theme.onDanger,
    },
  });
}
