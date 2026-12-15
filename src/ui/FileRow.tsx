/**
 * One library file as a ruled-list row: name on a single line (the
 * full name is on the detail screen), then a single quiet meta line
 * (subject · position · size). Rows are separated by a hairline
 * like lines in a notebook; the file's kind shows as a short coloured
 * spine at the start edge rather than a badge nobody needs to read.
 * Rows rise in with a capped stagger, scale slightly toward the finger
 * when pressed, and the selection check pops in over a tint that fades
 * in and back out with the selection instead of switching in one frame.
 */
import { useMemo, useRef } from 'react';
import type { JSX } from 'react';
import { Animated, Easing, Pressable, StyleSheet, Text, View } from 'react-native';
import { Check } from 'lucide-react-native';
import { formatBytes } from '../core/format';
import { persianDigits } from '../core/normalize';
import type { LibraryFile } from '../core/types';
import type { FileIssueKind } from '../core/dedupe';
import { useActiveFade, useEnter, usePop } from './motion';
import { useTheme } from './ThemeContext';
import type { ThemeTokens } from './theme';

export interface FileRowProps {
  file: LibraryFile;
  issueKind?: FileIssueKind | null;
  index?: number;
  selected?: boolean;
  onPress: (file: LibraryFile) => void;
  onLongPress?: (file: LibraryFile) => void;
  /** Reports the rendered row height (drag-range selection mapping). */
  onRowLayout?: (height: number) => void;
}

function positionText(file: LibraryFile): string {
  const parts: string[] = [];
  if (file.chapter != null) {
    parts.push(`فصل ${persianDigits(String(file.chapter))}`);
  }
  if (file.lesson != null) {
    parts.push(`درس ${persianDigits(String(file.lesson))}`);
  }
  return parts.join('، ');
}

export function issueLabel(kind: FileIssueKind): string {
  return kind === 'duplicate' ? 'تکراری' : 'هم‌نام متفاوت';
}

export function FileRow({ file, issueKind, index = 0, selected = false, onPress, onLongPress, onRowLayout }: FileRowProps): JSX.Element {
  const { theme } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const enter = useEnter(Math.min(index, 8) * 35);
  const checkPop = usePop(selected);
  const selectedFade = useActiveFade(selected, { enterMs: 160, exitMs: 190 });
  const rowBackground = selectedFade.value.interpolate({
    inputRange: [0, 1],
    outputRange: [theme.background, theme.accentDim],
  });
  const pressScale = useRef(new Animated.Value(1)).current;

  const metaText = [file.subject ?? 'بدون درس', positionText(file), formatBytes(file.size)]
    .filter(Boolean)
    .join(' · ');
  const badgeColor = file.kind ? theme.kindColors[file.kind] : null;

  return (
    <Animated.View
      style={[
        enter,
        { transform: [...enter.transform, { scale: pressScale }], backgroundColor: rowBackground },
      ]}
      onLayout={(event) => onRowLayout?.(event.nativeEvent.layout.height)}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ selected }}
        onPress={() => onPress(file)}
        onLongPress={() => onLongPress?.(file)}
        onPressIn={() =>
          Animated.timing(pressScale, {
            toValue: 0.985,
            duration: 90,
            easing: Easing.out(Easing.cubic),
            useNativeDriver: true,
          }).start()
        }
        onPressOut={() =>
          Animated.timing(pressScale, {
            toValue: 1,
            duration: 140,
            easing: Easing.out(Easing.cubic),
            useNativeDriver: true,
          }).start()
        }
        style={({ pressed }) => [styles.row, pressed ? styles.rowPressed : null]}
      >
        <View style={[styles.spine, badgeColor ? { backgroundColor: badgeColor } : null]} />
        <View style={styles.main}>
          <Text numberOfLines={1} style={[styles.name, file.available ? null : styles.nameUnavailable]}>
            {file.name}
          </Text>
          <View style={styles.metaRow}>
            <Text style={styles.meta} numberOfLines={1}>
              {metaText}
            </Text>
            {issueKind ? <Text style={styles.issue}>{issueLabel(issueKind)}</Text> : null}
            {file.available ? null : <Text style={styles.missing}>در دسترس نیست</Text>}
          </View>
        </View>
        {selectedFade.present ? (
          <Animated.View style={[styles.checkBadge, checkPop, { opacity: selectedFade.value }]}>
            <Check size={13} color={theme.onAccent} strokeWidth={3} />
          </Animated.View>
        ) : null}
      </Pressable>
    </Animated.View>
  );
}

function createStyles(theme: ThemeTokens) {
  return StyleSheet.create({
    row: {
      flexDirection: 'row-reverse',
      alignItems: 'stretch',
      borderBottomColor: theme.borderSoft,
      borderBottomWidth: 1,
      paddingHorizontal: theme.spacing.lg,
      paddingVertical: theme.spacing.sm,
      gap: theme.spacing.md,
    },
    rowPressed: {
      backgroundColor: theme.surface2,
    },
    spine: {
      width: 3,
      borderRadius: 2,
      backgroundColor: theme.border,
      marginVertical: 2,
    },
    checkBadge: {
      width: 24,
      height: 24,
      borderRadius: 999,
      backgroundColor: theme.accent,
      alignItems: 'center',
      justifyContent: 'center',
      alignSelf: 'center',
    },
    main: {
      flex: 1,
      minWidth: 0,
      justifyContent: 'center',
    },
    name: {
      color: theme.text,
      fontFamily: theme.font.semiBold,
      fontSize: 14.5,
      lineHeight: 23,
      textAlign: 'right',
    },
    nameUnavailable: {
      color: theme.muted,
    },
    metaRow: {
      flexDirection: 'row-reverse',
      flexWrap: 'wrap',
      alignItems: 'center',
      marginTop: 2,
      gap: theme.spacing.sm,
    },
    meta: {
      color: theme.muted,
      fontFamily: theme.font.regular,
      fontSize: 12,
      lineHeight: 19,
      textAlign: 'right',
    },
    issue: {
      color: theme.warning,
      fontFamily: theme.font.semiBold,
      fontSize: 12,
      lineHeight: 18,
      textAlign: 'right',
    },
    missing: {
      color: theme.danger,
      fontFamily: theme.font.semiBold,
      fontSize: 12,
      lineHeight: 18,
      textAlign: 'right',
    },
  });
}
