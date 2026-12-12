/**
 * Planner screen (برنامه‌ریزی): the on-device to-do list.
 *
 * Tasks are grouped by day section (عقب‌افتاده / امروز / فردا /
 * آینده / بدون تاریخ / انجام‌شده). A row opens the task form; the
 * round checkbox toggles completion in place. Dates come from the
 * Jalali calendar helpers in their stored Gregorian-key form.
 */
import { useMemo, useState } from 'react';
import type { JSX } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Check, Plus, Search, X } from 'lucide-react-native';
import { persianDigits } from '../core/normalize';
import {
  describeTaskTiming,
  groupTasks,
  openTaskCount,
  searchTasks,
} from '../planner/tasks';
import type { PlannerTask, TaskSection } from '../planner/tasks';
import { AnimatedPressable, FadeRise } from './motion';
import { SectionSwitch } from './SectionSwitch';
import { useTheme } from './ThemeContext';
import type { ThemeTokens } from './theme';

export interface PlannerScreenProps {
  tasks: PlannerTask[];
  /** Gregorian `YYYY-MM-DD` key for today (injected for previews). */
  todayKey: string;
  plannerBadge: number;
  onOpenLibrary: () => void;
  onAddTask: () => void;
  onEditTask: (task: PlannerTask) => void;
  onToggleTask: (task: PlannerTask, done: boolean) => void;
  /** Optional starting query for preview harnesses; omitted in the app. */
  initialQuery?: string;
}

function fa(n: number): string {
  return persianDigits(String(n));
}

function TaskRow({
  task,
  sectionId,
  todayKey,
  index,
  onEdit,
  onToggle,
  styles,
}: {
  task: PlannerTask;
  sectionId: TaskSection['id'];
  todayKey: string;
  index: number;
  onEdit: (task: PlannerTask) => void;
  onToggle: (task: PlannerTask, done: boolean) => void;
  styles: ReturnType<typeof createStyles>;
}): JSX.Element {
  const { theme } = useTheme();
  const timing = describeTaskTiming(task, todayKey);
  const overdue = sectionId === 'overdue' && !task.done;
  return (
    <FadeRise delay={Math.min(index, 8) * 35} rise={8}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={task.title}
        onPress={() => onEdit(task)}
        style={({ pressed }) => [styles.row, pressed ? styles.rowPressed : null]}
      >
        <Pressable
          accessibilityRole="checkbox"
          accessibilityLabel={task.done ? 'باز کردن برنامه' : 'انجام شد'}
          accessibilityState={{ checked: task.done }}
          onPress={() => onToggle(task, !task.done)}
          style={styles.checkboxHit}
        >
          <View style={[styles.checkbox, task.done ? styles.checkboxDone : null]}>
            {task.done ? <Check size={16} color={theme.onAccent} strokeWidth={3} /> : null}
          </View>
        </Pressable>
        <View style={styles.rowText}>
          <Text
            style={[styles.rowTitle, task.done ? styles.rowTitleDone : null]}
            numberOfLines={2}
          >
            {task.title}
          </Text>
          {timing ? (
            <Text style={[styles.rowMeta, overdue ? styles.rowMetaOverdue : null]} numberOfLines={1}>
              {timing}
            </Text>
          ) : null}
          {task.note ? (
            <Text style={styles.rowNote} numberOfLines={1}>
              {task.note}
            </Text>
          ) : null}
        </View>
      </Pressable>
    </FadeRise>
  );
}

export function PlannerScreen({
  tasks,
  todayKey,
  plannerBadge,
  onOpenLibrary,
  onAddTask,
  onEditTask,
  onToggleTask,
  initialQuery,
}: PlannerScreenProps): JSX.Element {
  const { theme } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const [query, setQuery] = useState(initialQuery ?? '');

  const visible = useMemo(() => searchTasks(tasks, query), [tasks, query]);
  const sections = useMemo(() => groupTasks(visible, todayKey), [visible, todayKey]);
  const open = openTaskCount(tasks);
  const searching = query.trim().length > 0;

  return (
    <View style={styles.root}>
      <View style={styles.header}>
        <View style={styles.headerText}>
          <Text style={styles.title} numberOfLines={1}>
            برنامه\u200Cریزی
          </Text>
          <Text style={styles.subtitle} numberOfLines={1}>
            {open > 0
              ? `${fa(open)} برنامه\u200Cی باز`
              : tasks.length > 0
                ? 'همه انجام شده\u200Cاند'
                : 'فهرست کارهایت'}
          </Text>
        </View>
        <AnimatedPressable
          accessibilityLabel="کار تازه"
          onPress={onAddTask}
          style={styles.addButton}
          innerStyle={styles.addButtonInner}
        >
          <Plus size={17} color={theme.onAccent} strokeWidth={2.6} />
          <Text style={styles.addText}>کار</Text>
        </AnimatedPressable>
      </View>

      <FadeRise delay={40} style={styles.switchMount}>
        <SectionSwitch active="planner" onSelect={(section) => { if (section === 'library') onOpenLibrary(); }} plannerBadge={plannerBadge} />
      </FadeRise>

      <FadeRise delay={80} style={styles.searchMount}>
        <View style={styles.searchWrap}>
          <Search size={19} color={theme.faint} strokeWidth={2} />
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder="جست\u200Cوجو در برنامه\u200Cها…"
            placeholderTextColor={theme.faint}
            returnKeyType="search"
            style={styles.searchInput}
          />
          {query ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="پاک کردن جست\u200Cوجو"
              onPress={() => setQuery('')}
              style={styles.clearButton}
            >
              <X size={19} color={theme.muted} strokeWidth={2.2} />
            </Pressable>
          ) : null}
        </View>
      </FadeRise>

      <ScrollView contentContainerStyle={styles.listContent} showsVerticalScrollIndicator={false}>
        {sections.map((section, sectionIndex) => (
          <View key={section.id} style={styles.section}>
            <FadeRise
              delay={Math.min(sectionIndex, 5) * 40}
              rise={8}
              style={styles.sectionHeader}
            >
              <Text style={[styles.sectionTitle, section.id === 'overdue' ? styles.sectionTitleOverdue : null]}>
                {section.title}
              </Text>
              <Text style={styles.sectionCount}>{fa(section.tasks.length)}</Text>
            </FadeRise>
            {section.tasks.map((task, index) => (
              <TaskRow
                key={task.id}
                task={task}
                sectionId={section.id}
                todayKey={todayKey}
                index={index}
                onEdit={onEditTask}
                onToggle={onToggleTask}
                styles={styles}
              />
            ))}
          </View>
        ))}

        {visible.length === 0 ? (
          <FadeRise style={styles.emptyBox}>
            {tasks.length === 0 ? (
              <>
                <Text style={styles.emptyTitle}>هنوز برنامه\u200Cای نداری</Text>
                <Text style={styles.emptyText}>
                  کارت را بنویس، یک سررسید و ساعت انجام برایش بگذار و تیک بزن وقتی انجامش دادی.
                </Text>
                <AnimatedPressable onPress={onAddTask} style={styles.emptyPrimary} innerStyle={styles.emptyPrimaryInner}>
                  <Text style={styles.emptyPrimaryText}>کار تازه</Text>
                </AnimatedPressable>
              </>
            ) : (
              <>
                <Text style={styles.emptyTitle}>برنامه\u200Cای پیدا نشد</Text>
                {searching ? (
                  <AnimatedPressable onPress={() => setQuery('')} style={styles.clearFiltersButton} innerStyle={styles.clearFiltersButtonInner}>
                    <Text style={styles.clearFiltersText}>پاک کردن جست\u200Cوجو</Text>
                  </AnimatedPressable>
                ) : null}
              </>
            )}
          </FadeRise>
        ) : (
          <Text style={styles.footer}>
            {searching
              ? `نمایش ${fa(visible.length)} از ${fa(tasks.length)} برنامه`
              : `${fa(open)} برنامه\u200Cی باز`}
          </Text>
        )}
      </ScrollView>
    </View>
  );
}

function createStyles(theme: ThemeTokens) {
  return StyleSheet.create({
    root: {
      flex: 1,
      backgroundColor: theme.background,
    },
    header: {
      flexDirection: 'row-reverse',
      alignItems: 'flex-end',
      backgroundColor: theme.background,
      paddingHorizontal: theme.spacing.lg,
      paddingTop: theme.spacing.md,
      paddingBottom: theme.spacing.sm,
      gap: theme.spacing.xs,
    },
    headerText: {
      flex: 1,
      minWidth: 0,
    },
    title: {
      color: theme.text,
      fontFamily: theme.font.bold,
      fontSize: 25,
      lineHeight: 40,
      textAlign: 'right',
    },
    subtitle: {
      color: theme.muted,
      fontFamily: theme.font.regular,
      fontSize: 12.5,
      lineHeight: 21,
      textAlign: 'right',
    },
    addButton: {
      backgroundColor: theme.accent,
      borderRadius: theme.radius.pill,
      minHeight: 40,
      marginStart: theme.spacing.sm,
    },
    addButtonInner: {
      flexDirection: 'row-reverse',
      alignItems: 'center',
      gap: theme.spacing.xs,
      paddingHorizontal: theme.spacing.lg,
    },
    addPressed: {
      opacity: 0.85,
    },
    addText: {
      color: theme.onAccent,
      fontFamily: theme.font.bold,
      fontSize: 13.5,
      lineHeight: 23,
      textAlign: 'right',
    },
    switchMount: {
      marginHorizontal: theme.spacing.lg,
      marginTop: theme.spacing.sm,
    },
    searchMount: {
      marginHorizontal: theme.spacing.lg,
      marginTop: theme.spacing.md,
    },
    searchWrap: {
      flexDirection: 'row-reverse',
      alignItems: 'center',
      gap: theme.spacing.sm,
      backgroundColor: theme.surface2,
      borderRadius: theme.radius.md,
      minHeight: 54,
      paddingHorizontal: theme.spacing.md,
    },
    searchInput: {
      flex: 1,
      color: theme.text,
      fontFamily: theme.font.regular,
      fontSize: 15.5,
      lineHeight: 26,
      minHeight: 54,
      textAlign: 'right',
      paddingVertical: theme.spacing.sm,
    },
    clearButton: {
      width: 36,
      height: 36,
      alignItems: 'center',
      justifyContent: 'center',
    },
    listContent: {
      paddingTop: theme.spacing.md,
      paddingBottom: theme.spacing.xl,
    },
    section: {
      marginBottom: theme.spacing.md,
    },
    sectionHeader: {
      flexDirection: 'row-reverse',
      alignItems: 'center',
      gap: theme.spacing.sm,
      paddingHorizontal: theme.spacing.lg,
      marginBottom: theme.spacing.xs,
    },
    sectionTitle: {
      color: theme.muted,
      fontFamily: theme.font.semiBold,
      fontSize: 13,
      lineHeight: 22,
      textAlign: 'right',
    },
    sectionTitleOverdue: {
      color: theme.danger,
    },
    sectionCount: {
      color: theme.faint,
      fontFamily: theme.font.regular,
      fontSize: 12,
      lineHeight: 20,
    },
    row: {
      flexDirection: 'row-reverse',
      alignItems: 'flex-start',
      gap: theme.spacing.sm,
      minHeight: 56,
      paddingHorizontal: theme.spacing.lg,
      paddingVertical: theme.spacing.md,
      borderBottomColor: theme.borderSoft,
      borderBottomWidth: 1,
    },
    rowPressed: {
      backgroundColor: theme.surface2,
    },
    checkboxHit: {
      width: 44,
      height: 44,
      alignItems: 'center',
      justifyContent: 'flex-start',
      paddingTop: 2,
    },
    checkbox: {
      width: 27,
      height: 27,
      borderRadius: 999,
      borderWidth: 2,
      borderColor: theme.border,
      alignItems: 'center',
      justifyContent: 'center',
    },
    checkboxDone: {
      backgroundColor: theme.accent,
      borderColor: theme.accent,
    },
    rowText: {
      flex: 1,
      minWidth: 0,
      paddingTop: 2,
    },
    rowTitle: {
      color: theme.text,
      fontFamily: theme.font.medium,
      fontSize: 15.5,
      lineHeight: 26,
      textAlign: 'right',
    },
    rowTitleDone: {
      color: theme.muted,
      textDecorationLine: 'line-through',
    },
    rowMeta: {
      color: theme.faint,
      fontFamily: theme.font.regular,
      fontSize: 12.5,
      lineHeight: 21,
      textAlign: 'right',
      marginTop: 2,
    },
    rowMetaOverdue: {
      color: theme.danger,
      fontFamily: theme.font.medium,
    },
    rowNote: {
      color: theme.muted,
      fontFamily: theme.font.regular,
      fontSize: 12.5,
      lineHeight: 21,
      textAlign: 'right',
      marginTop: 2,
    },
    emptyBox: {
      alignItems: 'center',
      paddingVertical: theme.spacing.xl + theme.spacing.xl,
      paddingHorizontal: theme.spacing.xl,
      gap: theme.spacing.md,
    },
    emptyTitle: {
      color: theme.text,
      fontFamily: theme.font.bold,
      fontSize: 19,
      lineHeight: 32,
      textAlign: 'center',
    },
    emptyText: {
      color: theme.muted,
      fontFamily: theme.font.regular,
      fontSize: 13.5,
      lineHeight: 24,
      textAlign: 'center',
    },
    emptyPrimary: {
      backgroundColor: theme.accent,
      borderRadius: theme.radius.pill,
      minHeight: 50,
    },
    emptyPrimaryInner: {
      paddingHorizontal: theme.spacing.xl,
    },
    primaryPressed: {
      opacity: 0.85,
    },
    emptyPrimaryText: {
      color: theme.onAccent,
      fontFamily: theme.font.bold,
      fontSize: 14.5,
      lineHeight: 25,
    },
    clearFiltersButton: {
      minHeight: 44,
    },
    clearFiltersButtonInner: {
      paddingHorizontal: theme.spacing.md,
    },
    clearFiltersText: {
      color: theme.accent,
      fontFamily: theme.font.semiBold,
      fontSize: 13.5,
      lineHeight: 23,
      textAlign: 'right',
    },
    footer: {
      color: theme.muted,
      fontFamily: theme.font.regular,
      fontSize: 12.5,
      lineHeight: 21,
      textAlign: 'center',
      paddingVertical: theme.spacing.lg,
    },
  });
}
