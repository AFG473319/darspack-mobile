/**
 * Standard sub-screen header: a quiet back button at the start edge
 * (right in RTL) and the screen title centred against an equal spacer,
 * so the title never drifts with the button's width. The hardware back
 * button does the same thing (handled in App).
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
        accessibilityLabel="بازگشت"
        onPress={onBack}
        style={({ pressed }) => [styles.backButton, pressed ? styles.backPressed : null]}
      >
        <ChevronRight size={22} color={theme.text} strokeWidth={2.2} />
      </Pressable>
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
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: theme.radius.pill,
    },
    backPressed: {
      backgroundColor: theme.surface2,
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
