/**
 * Edit one file's classification (and display name / school year).
 * Saving goes back to the file's detail screen.
 */
import { useRef, useState } from 'react';
import type { ComponentRef, JSX } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import type { LibraryFile } from '../core/types';
import { draftFromFile } from '../library/classify';
import type { ClassifyValues } from '../library/classify';
import { BackBar } from './BackBar';
import { ClassifyForm } from './ClassifyForm';
import { ConfirmSheet } from './ConfirmSheet';
import { classifyValuesDirty } from './formDirty';
import { useUnsavedGuard } from './useUnsavedGuard';
import { useFocusedInputScroll, useKeyboardHeight } from './keyboard';
import { AnimatedPressable } from './motion';
import { useTheme } from './ThemeContext';
import type { ThemeTokens } from './theme';
import { stylesForTheme } from './styleCache';

export interface EditScreenProps {
  file: LibraryFile;
  subjects: readonly string[];
  onSave: (values: ClassifyValues) => void;
  onBack: () => void;
  /** Optional starting discard-confirmation state for preview harnesses; omitted in the app. */
  initialConfirmDiscard?: boolean;
}

export function EditScreen({ file, subjects, onSave, onBack, initialConfirmDiscard }: EditScreenProps): JSX.Element {
  const { theme } = useTheme();
  const styles = stylesForTheme(createStyles, theme);
  const [initialValues] = useState<ClassifyValues>(() => draftFromFile(file));
  const [values, setValues] = useState<ClassifyValues>(initialValues);
  const unsaved = useUnsavedGuard(classifyValuesDirty(values, initialValues), onBack, initialConfirmDiscard);
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const keyboardHeight = useKeyboardHeight();
  const focusScroll = useFocusedInputScroll(scrollRef, keyboardHeight);

  return (
    <View style={styles.root}>
      <BackBar title="ویرایش اطلاعات" onBack={unsaved.requestBack} />

      <ScrollView
        ref={scrollRef}
        onScroll={focusScroll.onScroll}
        scrollEventThrottle={16}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={[styles.content, { paddingBottom: theme.spacing.xl + keyboardHeight }]}
        showsVerticalScrollIndicator={false}
      >
        <ClassifyForm
          values={values}
          onChange={setValues}
          subjects={subjects}
          showName
          showSchoolYear
          onFieldFocus={focusScroll.onFieldFocus}
        />
      </ScrollView>

      {keyboardHeight === 0 ? (
        <View style={styles.footer}>
          <AnimatedPressable onPress={() => onSave(values)} style={styles.saveButton}>
            <Text style={styles.saveText}>ذخیره</Text>
          </AnimatedPressable>
        </View>
      ) : null}

      <ConfirmSheet
        visible={unsaved.confirmOpen}
        title="تغییرات ذخیره نشده‌اند"
        message="تغییرات این فایل ذخیره نشده است؛ با برگشتن از دست می‌روند."
        confirmLabel="دور انداختن تغییرات"
        cancelLabel="ادامهٔ ویرایش"
        onConfirm={unsaved.discardNow}
        onClose={unsaved.cancel}
      />
    </View>
  );
}

function createStyles(theme: ThemeTokens) {
  return StyleSheet.create({
    root: {
      flex: 1,
      backgroundColor: theme.background,
    },
    content: {
      paddingHorizontal: theme.spacing.lg,
      paddingTop: theme.spacing.lg,
      paddingBottom: theme.spacing.xl,
    },
    footer: {
      paddingHorizontal: theme.spacing.lg,
      paddingVertical: theme.spacing.md,
      borderTopColor: theme.borderSoft,
      borderTopWidth: 1,
      backgroundColor: theme.background,
    },
    saveButton: {
      backgroundColor: theme.accent,
      borderRadius: theme.radius.md,
      minHeight: 54,
    },
    savePressed: {
      opacity: 0.85,
    },
    saveText: {
      color: theme.onAccent,
      fontFamily: theme.font.bold,
      fontSize: 15.5,
      lineHeight: 26,
      textAlign: 'right',
    },
  });
}
