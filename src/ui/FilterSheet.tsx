/**
 * Filter bottom sheet: kind + subject selection in one place.
 *
 * Replaces the old pair of always-visible chip rows. Selection applies
 * on tap; «نمایش» just closes the sheet. Hardware back closes it via
 * the modal's onRequestClose — it never leaves the library screen.
 */
import { useMemo } from 'react';
import type { JSX } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { persianDigits } from '../core/normalize';
import { ALLOWED_KINDS } from '../core/types';
import type { FileKind } from '../core/types';
import { Check, X } from 'lucide-react-native';
import { useTheme } from './ThemeContext';
import type { ThemeTokens } from './theme';

export type SubjectFilter = string | null | 'unclassified';

export interface FilterSheetProps {
  visible: boolean;
  kindFilter: FileKind | null;
  subjectFilter: SubjectFilter;
  kindCounts: Map<FileKind, number>;
  subjectCounts: Array<{ name: string; count: number }>;
  unclassifiedCount: number;
  totalCount: number;
  onSelectKind: (kind: FileKind | null) => void;
  onSelectSubject: (subject: SubjectFilter) => void;
  onClearAll: () => void;
  onClose: () => void;
}

function fa(n: number): string {
  return persianDigits(String(n));
}

function OptionRow({
  label,
  count,
  active,
  onPress,
  styles,
}: {
  label: string;
  count: number | null;
  active: boolean;
  onPress: () => void;
  styles: ReturnType<typeof createStyles>;
}): JSX.Element {
  const { theme } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      onPress={onPress}
      style={({ pressed }) => [styles.option, pressed ? styles.optionPressed : null]}
    >
      <Text style={[styles.optionText, active ? styles.optionTextActive : null]}>{label}</Text>
      <View style={styles.optionEnd}>
        {count != null ? <Text style={styles.optionCount}>{fa(count)}</Text> : null}
        {active ? <Check size={17} color={theme.accent} strokeWidth={2.6} /> : null}
      </View>
    </Pressable>
  );
}

export function FilterSheet({
  visible,
  kindFilter,
  subjectFilter,
  kindCounts,
  subjectCounts,
  unclassifiedCount: unclassified,
  totalCount,
  onSelectKind,
  onSelectSubject,
  onClearAll,
  onClose,
}: FilterSheetProps): JSX.Element {
  const { theme } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.modalRoot}>
        <Pressable style={styles.backdrop} onPress={onClose} accessibilityLabel="بستن" />
        <View style={styles.sheet}>
          <View style={styles.handle} />
          <View style={styles.sheetHeader}>
            <Text style={styles.sheetTitle}>فیلتر</Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="بستن"
              onPress={onClose}
              style={({ pressed }) => [styles.closeButton, pressed ? styles.closePressed : null]}
            >
              <X size={20} color={theme.muted} strokeWidth={2.2} />
            </Pressable>
          </View>

          <ScrollView contentContainerStyle={styles.sections} showsVerticalScrollIndicator={false}>
            <Text style={styles.sectionTitle}>نوع فایل</Text>
            <OptionRow label="همهٔ نوع‌ها" count={totalCount} active={kindFilter === null} onPress={() => onSelectKind(null)} styles={styles} />
            {ALLOWED_KINDS.map((kind) => (
              <OptionRow
                key={kind}
                label={kind}
                count={kindCounts.get(kind) ?? 0}
                active={kindFilter === kind}
                onPress={() => onSelectKind(kind)}
                styles={styles}
              />
            ))}

            <Text style={styles.sectionTitle}>درس</Text>
            <OptionRow label="همهٔ درس‌ها" count={totalCount} active={subjectFilter === null} onPress={() => onSelectSubject(null)} styles={styles} />
            <OptionRow
              label="بدون درس"
              count={unclassified}
              active={subjectFilter === 'unclassified'}
              onPress={() => onSelectSubject('unclassified')}
              styles={styles}
            />
            {subjectCounts.map((subject) => (
              <OptionRow
                key={subject.name}
                label={subject.name}
                count={subject.count}
                active={subjectFilter === subject.name}
                onPress={() => onSelectSubject(subject.name)}
                styles={styles}
              />
            ))}
          </ScrollView>

          <View style={styles.footer}>
            <Pressable accessibilityRole="button" onPress={onClearAll} style={styles.clearButton}>
              <Text style={styles.clearText}>پاک‌کردن همهٔ فیلترها</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              onPress={onClose}
              style={({ pressed }) => [styles.showButton, pressed ? styles.showPressed : null]}
            >
              <Text style={styles.showText}>نمایش</Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

function createStyles(theme: ThemeTokens) {
  return StyleSheet.create({
    modalRoot: {
      flex: 1,
      justifyContent: 'flex-end',
    },
    backdrop: {
      position: 'absolute',
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      backgroundColor: 'rgba(0, 0, 0, 0.55)',
    },
    sheet: {
      backgroundColor: theme.surface,
      borderTopLeftRadius: theme.radius.lg + 4,
      borderTopRightRadius: theme.radius.lg + 4,
      maxHeight: '82%',
      paddingHorizontal: theme.spacing.lg,
      paddingTop: theme.spacing.sm,
      paddingBottom: theme.spacing.lg,
    },
    handle: {
      width: 36,
      height: 4,
      borderRadius: 2,
      backgroundColor: theme.border,
      alignSelf: 'center',
      marginVertical: theme.spacing.sm,
    },
    sheetHeader: {
      flexDirection: 'row-reverse',
      alignItems: 'center',
      marginBottom: theme.spacing.xs,
    },
    sheetTitle: {
      flex: 1,
      color: theme.text,
      fontFamily: theme.font.bold,
      fontSize: 18,
      lineHeight: 30,
      textAlign: 'right',
    },
    closeButton: {
      width: 44,
      height: 44,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: theme.radius.pill,
    },
    closePressed: {
      backgroundColor: theme.surface2,
    },
    sections: {
      paddingBottom: theme.spacing.md,
    },
    sectionTitle: {
      color: theme.muted,
      fontFamily: theme.font.semiBold,
      fontSize: 13,
      lineHeight: 22,
      textAlign: 'right',
      marginTop: theme.spacing.md,
      marginBottom: theme.spacing.xs,
    },
    option: {
      flexDirection: 'row-reverse',
      alignItems: 'center',
      minHeight: 52,
      paddingHorizontal: theme.spacing.sm,
      borderBottomColor: theme.borderSoft,
      borderBottomWidth: 1,
    },
    optionPressed: {
      backgroundColor: theme.surface2,
    },
    optionText: {
      flex: 1,
      color: theme.text,
      fontFamily: theme.font.regular,
      fontSize: 15,
      lineHeight: 25,
      textAlign: 'right',
    },
    optionTextActive: {
      fontFamily: theme.font.semiBold,
    },
    optionEnd: {
      flexDirection: 'row-reverse',
      alignItems: 'center',
      gap: theme.spacing.sm,
      minWidth: 24,
      justifyContent: 'flex-end',
    },
    optionCount: {
      color: theme.faint,
      fontFamily: theme.font.regular,
      fontSize: 12.5,
      lineHeight: 21,
    },
    footer: {
      flexDirection: 'row-reverse',
      alignItems: 'center',
      gap: theme.spacing.md,
      marginTop: theme.spacing.sm,
    },
    clearButton: {
      minHeight: 50,
      justifyContent: 'center',
      paddingHorizontal: theme.spacing.sm,
    },
    clearText: {
      color: theme.muted,
      fontFamily: theme.font.medium,
      fontSize: 14,
      lineHeight: 24,
    },
    showButton: {
      flex: 1,
      backgroundColor: theme.accent,
      borderRadius: theme.radius.md,
      minHeight: 52,
      alignItems: 'center',
      justifyContent: 'center',
    },
    showPressed: {
      opacity: 0.85,
    },
    showText: {
      color: theme.onAccent,
      fontFamily: theme.font.bold,
      fontSize: 15,
      lineHeight: 25,
    },
  });
}
