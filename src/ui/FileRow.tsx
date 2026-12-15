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
import { memo, useCallback, useMemo, useRef } from 'react';
import type { JSX } from 'react';
import { Animated, Easing, Pressable, StyleSheet, Text, View, type LayoutChangeEvent } from 'react-native';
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
  onLongPress?: (file: LibraryFile, index: number) => void;
  /** Reports the rendered row height (drag-range selection mapping). */
  onRowLayout?: (height: number) => void;
  /** Stable-callback form of `onRowLayout`, keyed by file id. */
  onMeasureRow?: (fileId: number, height: number) => void;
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

function areFileRowPropsEqual(prev: FileRowProps, next: FileRowProps): boolean {
  return (
    prev.file === next.file &&
    (prev.issueKind ?? null) === (next.issueKind ?? null) &&
    (prev.index ?? 0) === (next.index ?? 0) &&
    Boolean(prev.selected) === Boolean(next.selected) &&
    prev.onPress === next.onPress &&
    prev.onLongPress === next.onLongPress &&
    prev.onRowLayout === next.onRowLayout &&
    prev.onMeasureRow === next.onMeasureRow
  );
}

// One stylesheet per palette, shared by every row instance instead
// of a StyleSheet.create per mounted row.
const stylesByTheme = new WeakMap<ThemeTokens, ReturnType<typeof createStyles>>();

function stylesForTheme(theme: ThemeTokens): ReturnType<typeof createStyles> {
  let styles = stylesByTheme.get(theme);
  if (!styles) {
    styles = createStyles(theme);
    stylesByTheme.set(theme, styles);
  }
  return styles;
}

function FileRowView({ file, issueKind, index = 0, selected = false, onPress, onLongPress, onRowLayout, onMeasureRow }: FileRowProps): JSX.Element {
  const { theme } = useTheme();
  const styles = stylesForTheme(theme);
  const enter = useEnter(Math.min(index, 8) * 35);
  const checkPop = usePop(selected);
  const selectedFade = useActiveFade(selected, { enterMs: 160, exitMs: 190 });
  const fadeValue = selectedFade.value;
  const rowBackground = useMemo(
    () =>
      fadeValue.interpolate({
        inputRange: [0, 1],
        outputRange: [theme.background, theme.accentDim],
      }),
    [fadeValue, theme.background, theme.accentDim],
  );
  const pressScale = useRef(new Animated.Value(1)).current;

  const metaText = useMemo(
    () =>
      [file.subject ?? 'بدون درس', positionText(file), formatBytes(file.size)]
        .filter(Boolean)
        .join(' · '),
    [file],
  );
  const badgeColor = useMemo(
    () => (file.kind ? theme.kindColors[file.kind] : null),
    [file.kind, theme],
  );

  const handlePressIn = useCallback(() => {
    Animated.timing(pressScale, {
      toValue: 0.985,
      duration: 90,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    }).start();
  }, [pressScale]);
  const handlePressOut = useCallback(() => {
    Animated.timing(pressScale, {
      toValue: 1,
      duration: 140,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    }).start();
  }, [pressScale]);
  const handleLayout = useCallback(
    (event: LayoutChangeEvent) => {
      const height = event.nativeEvent.layout.height;
      if (onMeasureRow) onMeasureRow(file.id, height);
      else onRowLayout?.(height);
    },
    [file.id, onMeasureRow, onRowLayout],
  );

  return (
    <Animated.View
      style={[
        enter,
        { transform: [...enter.transform, { scale: pressScale }], backgroundColor: rowBackground },
      ]}
      onLayout={handleLayout}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ selected }}
        onPress={() => onPress(file)}
        onLongPress={() => onLongPress?.(file, index)}
        onPressIn={handlePressIn}
        onPressOut={handlePressOut}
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

export const FileRow = memo(FileRowView, areFileRowPropsEqual);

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
