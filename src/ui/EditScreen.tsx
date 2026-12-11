/**
 * Edit one file's classification (and display name / school year).
 * Saving goes back to the file's detail screen.
 */
import { useMemo, useRef, useState } from 'react';
import type { ComponentRef, JSX } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { LibraryFile } from '../core/types';
import { draftFromFile } from '../library/classify';
import type { ClassifyValues } from '../library/classify';
import { BackBar } from './BackBar';
import { ClassifyForm } from './ClassifyForm';
import { useFocusedInputScroll, useKeyboardHeight } from './keyboard';
import { useTheme } from './ThemeContext';
import type { ThemeTokens } from './theme';

export interface EditScreenProps {
  file: LibraryFile;
  subjects: readonly string[];
  onSave: (values: ClassifyValues) => void;
  onBack: () => void;
}

export function EditScreen({ file, subjects, onSave, onBack }: EditScreenProps): JSX.Element {
  const { theme } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const [values, setValues] = useState<ClassifyValues>(() => draftFromFile(file));
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const keyboardHeight = useKeyboardHeight();
  const focusScroll = useFocusedInputScroll(scrollRef, keyboardHeight);

  return (
    <View style={styles.root}>
      <BackBar title="ویرایش اطلاعات" onBack={onBack} />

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
          <Pressable
            accessibilityRole="button"
            onPress={() => onSave(values)}
            style={({ pressed }) => [styles.saveButton, pressed ? styles.savePressed : null]}
          >
            <Text style={styles.saveText}>ذخیره</Text>
          </Pressable>
        </View>
      ) : null}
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
    paddingTop: theme.spacing.md,
    paddingBottom: theme.spacing.xl,
  },
  footer: {
    paddingHorizontal: theme.spacing.lg,
    paddingVertical: theme.spacing.md,
    borderTopColor: theme.borderSoft,
    borderTopWidth: 1,
    backgroundColor: theme.surface,
  },
  saveButton: {
    backgroundColor: theme.accent,
    borderRadius: theme.radius.md,
    alignItems: 'center',
    justifyContent: 'center',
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
