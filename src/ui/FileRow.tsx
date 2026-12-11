/**
 * One library file as an RTL list row: name, subject/kind/position/size
 * meta line, a duplicate/conflict flag, and an unavailable state.
 */
import { useEffect, useMemo, useRef } from 'react';
import type { JSX } from 'react';
import { Animated, Pressable, StyleSheet, Text, View } from 'react-native';
import { Check } from 'lucide-react-native';
import { formatBytes } from '../core/format';
import { persianDigits } from '../core/normalize';
import type { LibraryFile } from '../core/types';
import type { FileIssueKind } from '../core/dedupe';
import { useTheme } from './ThemeContext';
import type { ThemeTokens } from './theme';

export interface FileRowProps {
  file: LibraryFile;
  issueKind?: FileIssueKind | null;
  index?: number;
  selected?: boolean;
  onPress: (file: LibraryFile) => void;
  onLongPress?: (file: LibraryFile) => void;
}

function positionText(file: LibraryFile): string {
  const parts: string[] = [];
  if (file.chapter != null) {
    parts.push(`فصل ${persianDigits(String(file.chapter))}`);
  }
  if (file.lesson != null) {
    parts.push(`درس ${persianDigits(String(file.lesson))}`);
  }
  return parts.join(' / ');
}

export function issueLabel(kind: FileIssueKind): string {
  return kind === 'duplicate' ? 'تکراری' : 'هم‌نام متفاوت';
}

export function FileRow({ file, issueKind, index = 0, selected = false, onPress, onLongPress }: FileRowProps): JSX.Element {
  const { theme } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);

  // Entrance: rows fade/rise in with a capped stagger when the list mounts.
  const entrance = useRef(new Animated.Value(0)).current;
  const entranceTranslateY = useMemo(
    () => entrance.interpolate({ inputRange: [0, 1], outputRange: [12, 0] }),
    [entrance],
  );
  useEffect(() => {
    entrance.setValue(0);
    Animated.timing(entrance, {
      toValue: 1,
      duration: 260,
      delay: Math.min(index, 10) * 40,
      useNativeDriver: true,
    }).start();
  }, [entrance, index]);
  const metaParts: string[] = [file.subject ?? 'بدون درس'];
  const position = positionText(file);
  if (position) metaParts.push(position);
  metaParts.push(formatBytes(file.size));

  const badgeColor = file.kind ? theme.kindColors[file.kind] : null;

  return (
    <Animated.View
      style={{
        opacity: entrance,
        transform: [{ translateY: entranceTranslateY }],
      }}
    >
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected }}
      onPress={() => onPress(file)}
      onLongPress={() => onLongPress?.(file)}
      style={({ pressed }) => [
        styles.row,
        pressed ? styles.rowPressed : null,
        selected ? styles.rowSelected : null,
        file.available ? null : styles.rowUnavailable,
      ]}
    >
      <View style={styles.main}>
        <Text
          numberOfLines={2}
          style={[styles.name, file.available ? null : styles.nameUnavailable]}
        >
          {file.name}
        </Text>
        <View style={styles.metaRow}>
          <Text style={styles.meta}>{metaParts.join(' · ')}</Text>
          {issueKind ? <Text style={styles.issue}>{issueLabel(issueKind)}</Text> : null}
          {file.available ? null : (
            <Text style={styles.missing}>در دسترس نیست</Text>
          )}
        </View>
      </View>
      {selected ? (
        <View style={styles.checkBadge}>
          <Check size={13} color={theme.onAccent} strokeWidth={3} />
        </View>
      ) : null}
      {file.kind && badgeColor ? (
        <View
          style={[
            styles.badge,
            { borderColor: `${badgeColor}66`, backgroundColor: `${badgeColor}26` },
          ]}
        >
          <Text style={[styles.badgeText, { color: badgeColor }]}>{file.kind}</Text>
        </View>
      ) : null}
    </Pressable>
    </Animated.View>
  );
}

function createStyles(theme: ThemeTokens) {
  return StyleSheet.create({
  row: {
    flexDirection: 'row-reverse',
    alignItems: 'flex-start',
    backgroundColor: theme.surface,
    borderColor: theme.border,
    borderWidth: 1,
    borderRadius: theme.radius.md,
    paddingHorizontal: theme.spacing.md,
    paddingVertical: theme.spacing.md,
    marginBottom: theme.spacing.sm + 2,
  },
  rowPressed: {
    backgroundColor: theme.surface2,
    transform: [{ scale: 0.985 }],
  },
  rowUnavailable: {
    opacity: 0.75,
  },
  rowSelected: {
    backgroundColor: theme.accentDim,
    borderColor: theme.accent,
  },
  checkBadge: {
    width: 24,
    height: 24,
    borderRadius: 999,
    backgroundColor: theme.accent,
    alignItems: 'center',
    justifyContent: 'center',
    marginStart: theme.spacing.sm,
  },
  main: {
    flex: 1,
    minWidth: 0,
  },
  name: {
    color: theme.text,
    fontFamily: theme.font.semiBold,
    fontSize: 15,
    lineHeight: 26,
    textAlign: 'right',
  },
  nameUnavailable: {
    color: theme.muted,
  },
  metaRow: {
    flexDirection: 'row-reverse',
    flexWrap: 'wrap',
    alignItems: 'center',
    marginTop: theme.spacing.xs + 2,
  },
  meta: {
    color: theme.muted,
    fontFamily: theme.font.regular,
    fontSize: 12.5,
    lineHeight: 21,
    textAlign: 'right',
  },
  issue: {
    color: theme.warning,
    fontFamily: theme.font.semiBold,
    fontSize: 12,
    lineHeight: 20,
    textAlign: 'right',
    marginStart: theme.spacing.sm,
  },
  missing: {
    color: theme.danger,
    fontFamily: theme.font.semiBold,
    fontSize: 12,
    lineHeight: 20,
    textAlign: 'right',
    marginStart: theme.spacing.sm,
  },
  badge: {
    borderWidth: 1,
    borderRadius: theme.radius.pill,
    paddingHorizontal: theme.spacing.sm,
    paddingVertical: 3,
    marginStart: theme.spacing.sm,
  },
  badgeText: {
    fontFamily: theme.font.medium,
    fontSize: 11.5,
    lineHeight: 20,
    textAlign: 'right',
  },
  });
}
