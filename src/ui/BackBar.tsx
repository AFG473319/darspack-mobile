/**
 * Standard sub-screen header: a quiet back button at the start edge
 * (right in RTL) and the screen title centred against an equal spacer,
 * so the title never drifts with the button's width. The hardware back
 * button does the same thing (handled in App).
 */
import type { JSX } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { ChevronRight } from 'lucide-react-native';
import { AnimatedPressable } from './motion';
import { useTheme } from './ThemeContext';
import type { ThemeTokens } from './theme';
import { stylesForTheme } from './styleCache';

export interface BackBarProps {
  title?: string;
  onBack: () => void;
}

export function BackBar({ title, onBack }: BackBarProps): JSX.Element {
  const { theme } = useTheme();
  const styles = stylesForTheme(createStyles, theme);
  return (
    <View style={styles.bar}>
      <AnimatedPressable accessibilityLabel="بازگشت" onPress={onBack} style={styles.backButton}>
        <ChevronRight size={22} color={theme.text} strokeWidth={2.2} />
      </AnimatedPressable>
      {title ? (
        <Text style={styles.title} numberOfLines={1}>
          {title}
        </Text>
      ) : (
        <View style={styles.title} />
      )}
      <View style={styles.spacer} />
    </View>
  );
}

function createStyles(theme: ThemeTokens) {
  return StyleSheet.create({
    bar: {
      flexDirection: 'row-reverse',
      alignItems: 'center',
      backgroundColor: theme.background,
      borderBottomColor: theme.borderSoft,
      borderBottomWidth: 1,
      paddingHorizontal: theme.spacing.sm,
      minHeight: 56,
    },
    backButton: {
      width: 44,
      height: 44,
      borderRadius: theme.radius.pill,
    },
    title: {
      flex: 1,
      color: theme.text,
      fontFamily: theme.font.semiBold,
      fontSize: 16,
      lineHeight: 27,
      textAlign: 'center',
    },
    spacer: {
      width: 44,
    },
  });
}
