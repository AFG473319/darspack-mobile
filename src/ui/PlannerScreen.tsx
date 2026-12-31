/**
 * Planner screen (برنامه‌ریزی): the on-device to-do list.
 *
 * Tasks are grouped by day section (عقب‌افتاده / امروز / فردا /
 * آینده / بدون تاریخ / انجام‌شده). A row opens the task form; the
 * round checkbox toggles completion in place. Swiping a row left
 * toggles completion; swiping right asks to confirm deletion. Dates
 * come from the Jalali calendar helpers in their stored
 * Gregorian-key form.
 */
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ComponentRef, JSX } from 'react';
import {
  Animated,
  Easing,
  PanResponder,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
import { Check, Plus, RotateCcw, Search, Settings as SettingsIcon, Trash2, X } from 'lucide-react-native';
import { persianDigits } from '../core/normalize';
import {
  describeTaskTiming,
  groupTasks,
  openTaskCount,
  searchTasks,
} from '../planner/tasks';
import type { PlannerTask, TaskSection } from '../planner/tasks';
import { ltrRun } from './bidi';
import { AnimatedPressable, FadeRise, useReducedMotion } from './motion';
import { clampedScrollOffset } from './scrollRestore';
import { ConfirmSheet } from './ConfirmSheet';
import { SECTION_SWITCH_HEIGHT, SectionSwitch } from './SectionSwitch';
import { useTheme } from './ThemeContext';
import type { ThemeTokens } from './theme';
import { stylesForTheme } from './styleCache';

export interface PlannerScreenProps {
  tasks: PlannerTask[];
  /** Gregorian `YYYY-MM-DD` key for today (injected for previews). */
  todayKey: string;
  plannerBadge: number;
  trashCount: number;
  onOpenLibrary: () => void;
  onOpenTrash: () => void;
  onOpenSettings: () => void;
  onAddTask: () => void;
  onEditTask: (task: PlannerTask) => void;
  onToggleTask: (task: PlannerTask, done: boolean) => void;
  onDeleteTask: (task: PlannerTask) => void;
  /** Optional starting query for preview harnesses; omitted in the app. */
  initialQuery?: string;
  /**
   * Screen-local state to restore on mount (held by the app shell
   * while this screen is unmounted). All optional; omitted in previews.
   */
  initialScrollOffset?: number;
  onQueryChange?: (query: string) => void;
  onScrollOffsetChange?: (offset: number) => void;
  /**
   * Reserve the section-switch slot without rendering the switch:
   * the app shell draws one shared switch over both home sections.
   */
  hideSectionSwitch?: boolean;
  /** Reports the reserved slot's Y offset within this screen. */
  onSectionSwitchLayout?: (y: number) => void;
}

/** Screen-local UI state the app shell can hold across unmounts. */
export interface PlannerScreenUiState {
  query: string;
  scrollOffset: number;
}

function fa(n: number): string {
  return persianDigits(String(n));
}

/** Horizontal drag distance (dp) that commits a swipe action. */
const SWIPE_TRIGGER = 88;
/** Hard drag limit before resistance takes over. */
const SWIPE_LIMIT = 128;

/** Drag distance with soft resistance past the limit. */
function resistedSwipe(dx: number): number {
  const abs = Math.abs(dx);
  if (abs <= SWIPE_LIMIT) return dx;
  const sign = dx < 0 ? -1 : 1;
  return sign * Math.min(144, SWIPE_LIMIT + (abs - SWIPE_LIMIT) * 0.35);
}

const TaskRow = memo(function TaskRow({
  task,
  sectionId,
  todayKey,
  index,
  onEdit,
  onToggle,
  onDeleteRequest,
  styles,
}: {
  task: PlannerTask;
  sectionId: TaskSection['id'];
  todayKey: string;
  index: number;
  onEdit: (task: PlannerTask) => void;
  onToggle: (task: PlannerTask, done: boolean) => void;
  onDeleteRequest: (task: PlannerTask) => void;
  styles: ReturnType<typeof createStyles>;
}): JSX.Element {
  const { theme } = useTheme();
  const reduced = useReducedMotion();
  const timing = describeTaskTiming(task, todayKey);
  const overdue = sectionId === 'overdue' && !task.done;

  const translateX = useRef(new Animated.Value(0)).current;
  const propsRef = useRef({ task, onToggle, onDeleteRequest });
  propsRef.current = { task, onToggle, onDeleteRequest };
  const reducedRef = useRef(reduced);
  reducedRef.current = reduced;

  // Horizontal swipes only: the responder claims the gesture once the
  // drag is clearly horizontal, so vertical list scrolling and row
  // taps keep working untouched. Left completes/reopens, right asks
  // to delete (the parent shows the confirmation).
  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponderCapture: (_event, gesture) =>
          Math.abs(gesture.dx) > 12 && Math.abs(gesture.dx) > Math.abs(gesture.dy) * 1.4,
        onPanResponderTerminationRequest: () => false,
        onPanResponderMove: (_event, gesture) => {
          translateX.setValue(resistedSwipe(gesture.dx));
        },
        onPanResponderRelease: (_event, gesture) => {
          const current = propsRef.current;
          const springBack = (): void => {
            if (reducedRef.current) {
              translateX.setValue(0);
              return;
            }
            Animated.spring(translateX, {
              toValue: 0,
              stiffness: 320,
              damping: 26,
              mass: 0.7,
              useNativeDriver: true,
            }).start();
          };
          if (gesture.dx <= -SWIPE_TRIGGER) {
            if (reducedRef.current) {
              current.onToggle(current.task, !current.task.done);
              translateX.setValue(0);
              return;
            }
            Animated.timing(translateX, {
              toValue: -SWIPE_LIMIT,
              duration: 170,
              easing: Easing.out(Easing.cubic),
              useNativeDriver: true,
            }).start(({ finished }) => {
              if (finished) {
                current.onToggle(current.task, !current.task.done);
                translateX.setValue(0);
              }
            });
          } else if (gesture.dx >= SWIPE_TRIGGER) {
            springBack();
            current.onDeleteRequest(current.task);
          } else {
            springBack();
          }
        },
        onPanResponderTerminate: () => {
          if (reducedRef.current) {
            translateX.setValue(0);
          } else {
            Animated.spring(translateX, {
              toValue: 0,
              stiffness: 320,
              damping: 26,
              mass: 0.7,
              useNativeDriver: true,
            }).start();
          }
        },
      }),
    [translateX],
  );

  const doneOpacity = useMemo(
    () => translateX.interpolate({ inputRange: [-SWIPE_TRIGGER, 0], outputRange: [1, 0] }),
    [translateX],
  );
  const deleteOpacity = useMemo(
    () => translateX.interpolate({ inputRange: [0, SWIPE_TRIGGER], outputRange: [0, 1] }),
    [translateX],
  );
  const DoneIcon = task.done ? RotateCcw : Check;

  return (
    <FadeRise delay={Math.min(index, 8) * 35} rise={8}>
      <View style={styles.rowWrap}>
        <Animated.View
          pointerEvents="none"
          style={[styles.swipeLayer, styles.swipeDoneLayer, { opacity: doneOpacity }]}
        >
          <DoneIcon size={22} color={theme.accent} strokeWidth={2.4} />
        </Animated.View>
        <Animated.View
          pointerEvents="none"
          style={[styles.swipeLayer, styles.swipeDeleteLayer, { opacity: deleteOpacity }]}
        >
          <Trash2 size={21} color={theme.danger} strokeWidth={2.1} />
        </Animated.View>
        <Animated.View style={[styles.rowAnimated, { transform: [{ translateX }] }]} {...panResponder.panHandlers}>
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
        </Animated.View>
      </View>
    </FadeRise>
  );
});

export const PlannerScreen = memo(function PlannerScreen({
  tasks,
  todayKey,
  plannerBadge,
  trashCount,
  onOpenLibrary,
  onOpenTrash,
  onOpenSettings,
  onAddTask,
  onEditTask,
  onToggleTask,
  onDeleteTask,
  initialQuery,
  initialScrollOffset,
  onQueryChange,
  onScrollOffsetChange,
  hideSectionSwitch = false,
  onSectionSwitchLayout,
}: PlannerScreenProps): JSX.Element {
  const { theme } = useTheme();
  const styles = stylesForTheme(createStyles, theme);
  const [query, setQuery] = useState(initialQuery ?? '');
  const [pendingDelete, setPendingDelete] = useState<PlannerTask | null>(null);

  const notifyRef = useRef({ onQueryChange, onScrollOffsetChange });
  notifyRef.current.onQueryChange = onQueryChange;
  notifyRef.current.onScrollOffsetChange = onScrollOffsetChange;
  const changeQuery = useCallback((next: string): void => {
    setQuery(next);
    notifyRef.current.onQueryChange?.(next);
  }, []);

  // Scroll restore: jump once layout and content sizes are both
  // known, clamped to the rendered content; a user drag before the
  // jump cancels the restore instead of fighting it.
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const scrollOffsetRef = useRef(initialScrollOffset ?? 0);
  const restoreTargetRef = useRef(initialScrollOffset ?? 0);
  const pendingRestoreRef = useRef((initialScrollOffset ?? 0) > 0);
  const layoutHeightRef = useRef(0);
  const contentHeightRef = useRef(0);
  const tryRestoreScroll = useCallback((): void => {
    if (!pendingRestoreRef.current) return;
    if (layoutHeightRef.current <= 0 || contentHeightRef.current <= 0) return;
    pendingRestoreRef.current = false;
    scrollRef.current?.scrollTo({
      y: clampedScrollOffset(restoreTargetRef.current, contentHeightRef.current, layoutHeightRef.current),
      animated: false,
    });
  }, []);
  const handleScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>): void => {
    if (pendingRestoreRef.current) return;
    scrollOffsetRef.current = event.nativeEvent.contentOffset.y;
    notifyRef.current.onScrollOffsetChange?.(scrollOffsetRef.current);
  }, []);
  const handleScrollBeginDrag = useCallback((): void => {
    pendingRestoreRef.current = false;
  }, []);
  useEffect(
    () => () => {
      notifyRef.current.onScrollOffsetChange?.(scrollOffsetRef.current);
    },
    [],
  );

  const visible = useMemo(() => searchTasks(tasks, query), [tasks, query]);
  const sections = useMemo(() => groupTasks(visible, todayKey), [visible, todayKey]);
  const open = openTaskCount(tasks);
  const searching = query.trim().length > 0;

  const confirmDeleteTask = useCallback((task: PlannerTask): void => setPendingDelete(task), []);

  return (
    <View style={styles.root}>
      <View style={styles.header}>
        <View style={styles.headerText}>
          <Text style={styles.title} numberOfLines={1}>
            برنامه‌ریزی
          </Text>
          <Text style={styles.subtitle} numberOfLines={1}>
            {open > 0
              ? `${fa(open)} برنامه‌ی باز`
              : tasks.length > 0
                ? 'همه انجام شده‌اند'
                : 'فهرست کارهایت'}
          </Text>
        </View>
        <AnimatedPressable
          accessibilityLabel="سطل زباله"
          onPress={onOpenTrash}
          style={styles.iconButton}
        >
          <Trash2 size={20} color={theme.text} strokeWidth={1.9} />
          {trashCount > 0 ? (
            <View style={styles.trashBadge}>
              <Text style={styles.trashBadgeText}>{fa(trashCount)}</Text>
            </View>
          ) : null}
        </AnimatedPressable>
        <AnimatedPressable
          accessibilityLabel="تنظیمات"
          onPress={onOpenSettings}
          style={styles.iconButton}
        >
          <SettingsIcon size={20} color={theme.text} strokeWidth={1.9} />
        </AnimatedPressable>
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

      {hideSectionSwitch ? (
        <View
          style={[styles.switchMount, styles.switchSpacer]}
          onLayout={(event) => onSectionSwitchLayout?.(event.nativeEvent.layout.y)}
        />
      ) : (
        <FadeRise delay={40} style={styles.switchMount}>
          <SectionSwitch active="planner" onSelect={(section) => { if (section === 'library') onOpenLibrary(); }} plannerBadge={plannerBadge} />
        </FadeRise>
      )}

      <FadeRise delay={80} style={styles.searchMount}>
        <View style={styles.searchWrap}>
          <Search size={19} color={theme.faint} strokeWidth={2} />
          <TextInput
            value={query}
            onChangeText={changeQuery}
            placeholder="جست‌وجو در برنامه‌ها…"
            placeholderTextColor={theme.faint}
            returnKeyType="search"
            style={styles.searchInput}
          />
          {query ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="پاک کردن جست‌وجو"
              onPress={() => changeQuery('')}
              style={styles.clearButton}
            >
              <X size={19} color={theme.muted} strokeWidth={2.2} />
            </Pressable>
          ) : null}
        </View>
      </FadeRise>

      <ScrollView
        ref={scrollRef}
        contentContainerStyle={styles.listContent}
        showsVerticalScrollIndicator={false}
        scrollEventThrottle={16}
        onScroll={handleScroll}
        onScrollBeginDrag={handleScrollBeginDrag}
        onLayout={(event) => {
          layoutHeightRef.current = event.nativeEvent.layout.height;
          tryRestoreScroll();
        }}
        onContentSizeChange={(_width, height) => {
          contentHeightRef.current = height;
          tryRestoreScroll();
        }}
      >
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
                onDeleteRequest={confirmDeleteTask}
                styles={styles}
              />
            ))}
          </View>
        ))}

        {visible.length === 0 ? (
          <FadeRise style={styles.emptyBox}>
            {tasks.length === 0 ? (
              <>
                <Text style={styles.emptyTitle}>هنوز برنامه‌ای نداری</Text>
                <Text style={styles.emptyText}>
                  کارت را بنویس، یک مهلت و ساعت انجام برایش بگذار و تیک بزن وقتی انجامش دادی.
                </Text>
                <AnimatedPressable onPress={onAddTask} style={styles.emptyPrimary} innerStyle={styles.emptyPrimaryInner}>
                  <Text style={styles.emptyPrimaryText}>کار تازه</Text>
                </AnimatedPressable>
              </>
            ) : (
              <>
                <Text style={styles.emptyTitle}>برنامه‌ای پیدا نشد</Text>
                {searching ? (
                  <AnimatedPressable onPress={() => changeQuery('')} style={styles.clearFiltersButton} innerStyle={styles.clearFiltersButtonInner}>
                    <Text style={styles.clearFiltersText}>پاک کردن جست‌وجو</Text>
                  </AnimatedPressable>
                ) : null}
              </>
            )}
          </FadeRise>
        ) : (
          <Text style={styles.footer}>
            {searching
              ? `نمایش ${fa(visible.length)} از ${fa(tasks.length)} برنامه`
              : `${fa(open)} برنامه‌ی باز`}
          </Text>
        )}
      </ScrollView>

      <ConfirmSheet
        visible={pendingDelete !== null}
        title="حذف برنامه"
        message={pendingDelete ? `«${ltrRun(pendingDelete.title)}» حذف شود؟` : ''}
        confirmLabel="حذف"
        onConfirm={() => {
          if (pendingDelete) onDeleteTask(pendingDelete);
          setPendingDelete(null);
        }}
        onClose={() => setPendingDelete(null)}
      />
    </View>
  );
});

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
      paddingTop: theme.spacing.sm,
      paddingBottom: theme.spacing.xs,
      gap: theme.spacing.xs,
    },
    headerText: {
      flex: 1,
      minWidth: 0,
    },
    title: {
      color: theme.text,
      fontFamily: theme.font.bold,
      fontSize: 23,
      lineHeight: 34,
      textAlign: 'right',
    },
    subtitle: {
      color: theme.muted,
      fontFamily: theme.font.regular,
      fontSize: 12,
      lineHeight: 19,
      textAlign: 'right',
    },
    addButton: {
      backgroundColor: theme.accent,
      borderRadius: theme.radius.pill,
      minHeight: 40,
      marginRight: theme.spacing.sm,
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
      marginTop: theme.spacing.xs,
    },
    switchSpacer: {
      height: SECTION_SWITCH_HEIGHT,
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
    iconButton: {
      width: 44,
      height: 44,
      borderRadius: theme.radius.pill,
    },
    trashBadge: {
      position: 'absolute',
      top: 2,
      right: 2,
      minWidth: 18,
      height: 18,
      borderRadius: 999,
      backgroundColor: theme.danger,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: 4,
    },
    trashBadgeText: {
      color: theme.onDanger,
      fontFamily: theme.font.bold,
      fontSize: 10,
      lineHeight: 14,
      textAlign: 'center',
    },
    rowWrap: {
      position: 'relative',
      borderBottomColor: theme.borderSoft,
      borderBottomWidth: 1,
    },
    rowAnimated: {
      backgroundColor: theme.background,
    },
    swipeLayer: {
      position: 'absolute',
      top: 0,
      bottom: 0,
      width: 88,
      alignItems: 'center',
      justifyContent: 'center',
    },
    swipeDoneLayer: {
      right: 0,
      backgroundColor: theme.accentDim,
    },
    swipeDeleteLayer: {
      left: 0,
      backgroundColor: theme.dangerBg,
    },
    row: {
      flexDirection: 'row-reverse',
      alignItems: 'flex-start',
      gap: theme.spacing.sm,
      minHeight: 56,
      paddingHorizontal: theme.spacing.lg,
      paddingVertical: theme.spacing.md,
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
