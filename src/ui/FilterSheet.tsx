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
import { Check } from 'lucide-react-native';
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
      style={[styles.option, active ? styles.optionActive : null]}
    >
      <Text style={[styles.optionText, active ? styles.optionTextActive : null]}>{label}</Text>
      <View style={styles.optionEnd}>
        {count != null ? <Text style={styles.optionCount}>{fa(count)}</Text> : null}
        {active ? <Check size={16} color={theme.accent} strokeWidth={2.6} /> : null}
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
        <View style={styles.sheetHeader}>
          <Text style={styles.sheetTitle}>فیلتر</Text>
          <Pressable accessibilityRole="button" onPress={onClose} style={styles.closeButton}>
            <Text style={styles.closeText}>بستن</Text>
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
          <Pressable accessibilityRole="button" onPress={onClose} style={styles.showButton}>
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
    borderTopLeftRadius: theme.radius.lg,
    borderTopRightRadius: theme.radius.lg,
    borderTopColor: theme.border,
    borderTopWidth: 1,
    maxHeight: '82%',
    paddingHorizontal: theme.spacing.lg,
    paddingTop: theme.spacing.md,
    paddingBottom: theme.spacing.lg,
  },
  sheetHeader: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    marginBottom: theme.spacing.sm,
  },
  sheetTitle: {
    flex: 1,
    color: theme.text,
    fontFamily: theme.font.bold,
    fontSize: 17,
    lineHeight: 29,
    textAlign: 'right',
  },
  closeButton: {
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: theme.spacing.md,
  },
  closeText: {
    color: theme.muted,
    fontFamily: theme.font.medium,
    fontSize: 14,
    lineHeight: 24,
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
    marginBottom: theme.spacing.sm,
  },
  option: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    minHeight: 50,
    backgroundColor: theme.surface2,
    borderColor: theme.border,
    borderWidth: 1,
    borderRadius: theme.radius.md,
    paddingHorizontal: theme.spacing.md,
    paddingVertical: theme.spacing.sm,
    marginBottom: theme.spacing.sm,
  },
  optionActive: {
    borderColor: theme.chipActiveBorder,
    backgroundColor: theme.chipActive,
  },
  optionText: {
    flex: 1,
    color: theme.text,
    fontFamily: theme.font.medium,
    fontSize: 14.5,
    lineHeight: 25,
    textAlign: 'right',
  },
  optionTextActive: {
    color: theme.text,
  },
  optionEnd: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: theme.spacing.sm,
  },
  optionCount: {
    color: theme.muted,
    fontFamily: theme.font.regular,
    fontSize: 12.5,
    lineHeight: 21,
  },
  check: {
    color: theme.accent,
    fontFamily: theme.font.bold,
    fontSize: 15,
    lineHeight: 25,
  },
  footer: {
    flexDirection: 'row-reverse',
    gap: theme.spacing.md,
    marginTop: theme.spacing.sm,
  },
  clearButton: {
    borderColor: theme.border,
    borderWidth: 1,
    borderRadius: theme.radius.md,
    minHeight: 50,
    justifyContent: 'center',
    paddingHorizontal: theme.spacing.md,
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
    minHeight: 50,
    alignItems: 'center',
    justifyContent: 'center',
  },
  showText: {
    color: theme.onAccent,
    fontFamily: theme.font.bold,
    fontSize: 15,
    lineHeight: 25,
  },
  });
}
