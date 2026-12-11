/**
 * Standard sub-screen header: an explicit back button and an optional
 * title. The hardware back button does the same thing (handled in App);
 * this bar is the on-screen equivalent.
 */
import { useMemo } from 'react';
import type { JSX } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { ChevronRight } from 'lucide-react-native';
import { useTheme } from './ThemeContext';
import type { ThemeTokens } from './theme';

export interface BackBarProps {
  title?: string;
  onBack: () => void;
}

export function BackBar({ title, onBack }: BackBarProps): JSX.Element {
  const { theme } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  return (
    <View style={styles.bar}>
      <Pressable
        accessibilityRole="button"
        onPress={onBack}
        style={({ pressed }) => [styles.backButton, pressed ? styles.backPressed : null]}
      >
        <ChevronRight size={18} color={theme.accent} strokeWidth={2.4} />
        <Text style={styles.backText}>بازگشت</Text>
      </Pressable>
      {title ? (
        <Text style={styles.title} numberOfLines={1}>
          {title}
        </Text>
      ) : null}
    </View>
  );
}

function createStyles(theme: ThemeTokens) {
  return StyleSheet.create({
  bar: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    backgroundColor: theme.surface,
    borderBottomColor: theme.borderSoft,
    borderBottomWidth: 1,
    paddingHorizontal: theme.spacing.md,
    paddingVertical: theme.spacing.sm,
    gap: theme.spacing.sm,
  },
  backButton: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: theme.spacing.xs,
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: theme.spacing.sm,
    borderRadius: theme.radius.sm,
  },
  backPressed: {
    backgroundColor: theme.surface2,
  },
  backText: {
    color: theme.accent,
    fontFamily: theme.font.semiBold,
    fontSize: 15,
    lineHeight: 25,
    textAlign: 'right',
  },
  title: {
    flex: 1,
    color: theme.text,
    fontFamily: theme.font.semiBold,
    fontSize: 15,
    lineHeight: 25,
    textAlign: 'right',
  },
  });
}
