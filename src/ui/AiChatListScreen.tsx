/**
 * AI chat list (فهرست گفتگوها): every saved conversation, newest
 * first, with rename and delete. Reached from the history button
 * inside a chat; the Library AI button always opens a fresh chat.
 */
import { useCallback, useMemo, useState } from 'react';
import type { JSX } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Check, MessageSquare, Pencil, Plus, Trash2, X } from 'lucide-react-native';
import { persianDigits } from '../core/normalize';
import type { AiChat } from '../ai/types';
import { BackBar } from './BackBar';
import { AnimatedPressable, FadeRise } from './motion';
import { useTheme } from './ThemeContext';
import type { ThemeTokens } from './theme';

export interface AiChatListScreenProps {
  chats: readonly AiChat[];
  activeChatId: string | null;
  onBack: () => void;
  onOpen: (id: string) => void;
  onNew: () => void;
  onRename: (id: string, title: string) => void;
  onDelete: (id: string) => void;
}

/** First letter of the title, used as the row's monogram tile. */
function titleInitial(title: string): string {
  const clean = title.trim().replace(/^[«"'\s#>*-]+/, '');
  return Array.from(clean)[0] ?? '؟';
}

function faDate(ts: number): string {
  const d = new Date(ts);
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  if (sameDay) {
    const hh = persianDigits(String(d.getHours()).padStart(2, '0'));
    const mm = persianDigits(String(d.getMinutes()).padStart(2, '0'));
    return `${hh}:${mm}`;
  }
  return persianDigits(`${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`);
}

export function AiChatListScreen(props: AiChatListScreenProps): JSX.Element {
  const { theme } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftTitle, setDraftTitle] = useState('');
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const { onRename } = props;
  const commitRename = useCallback(
    (id: string): void => {
      const title = draftTitle.trim();
      if (title) onRename(id, title);
      setEditingId(null);
    },
    [draftTitle, onRename],
  );

  // Per-row display strings, computed once per chats change instead of
  // on every render (renaming re-renders this screen per keystroke).
  const rowMeta = useMemo(() => {
    const map = new Map<string, { initial: string; dateLabel: string; userCount: number }>();
    for (const chat of props.chats) {
      map.set(chat.id, {
        initial: titleInitial(chat.title),
        dateLabel: faDate(chat.updatedAt),
        userCount: chat.messages.filter((m) => m.role === 'user').length,
      });
    }
    return map;
  }, [props.chats]);

  return (
    <View style={styles.root}>
      <BackBar title="گفتگوهای دستیار" onBack={props.onBack} />
      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        <FadeRise>
          <AnimatedPressable onPress={props.onNew} style={styles.newButton} innerStyle={styles.newButtonInner}>
            <Plus size={18} color={theme.onAccent} strokeWidth={2.4} />
            <Text style={styles.newButtonText}>گفتگوی تازه</Text>
          </AnimatedPressable>
        </FadeRise>

        {props.chats.length === 0 ? (
          <FadeRise delay={60}>
            <View style={styles.emptyCard}>
              <View style={styles.emptyIconWrap}>
                <MessageSquare size={26} color={theme.accent} strokeWidth={1.8} />
              </View>
              <Text style={styles.emptyTitle}>هنوز گفتگویی نیست</Text>
              <Text style={styles.emptyHint}>
                از دکمهٔ «گفتگوی تازه» یا دکمهٔ دستیار در صفحهٔ کتابخانه، اولین گفتگو را شروع کنید.
              </Text>
            </View>
          </FadeRise>
        ) : null}

        {props.chats.map((chat, index) => (
          <FadeRise key={chat.id} delay={Math.min(index * 40, 240)}>
            <View style={[styles.rowCard, chat.id === props.activeChatId ? styles.rowCardActive : null]}>
              {editingId === chat.id ? (
                <View style={styles.renameRow}>
                  <TextInput
                    value={draftTitle}
                    onChangeText={setDraftTitle}
                    autoFocus
                    textAlign="right"
                    style={styles.renameInput}
                    onSubmitEditing={() => commitRename(chat.id)}
                  />
                  <Pressable accessibilityLabel="ثبت نام" onPress={() => commitRename(chat.id)} style={styles.smallIconButton}>
                    <Check size={18} color={theme.success} strokeWidth={2.2} />
                  </Pressable>
                  <Pressable accessibilityLabel="لغو" onPress={() => setEditingId(null)} style={styles.smallIconButton}>
                    <X size={18} color={theme.muted} strokeWidth={2.2} />
                  </Pressable>
                </View>
              ) : deletingId === chat.id ? (
                <View style={styles.renameRow}>
                  <Text style={styles.deleteText}>این گفتگو پاک شود؟</Text>
                  <Pressable
                    accessibilityLabel="بله، پاک شود"
                    onPress={() => {
                      setDeletingId(null);
                      props.onDelete(chat.id);
                    }}
                    style={styles.smallIconButton}
                  >
                    <Check size={18} color={theme.danger} strokeWidth={2.2} />
                  </Pressable>
                  <Pressable accessibilityLabel="نه" onPress={() => setDeletingId(null)} style={styles.smallIconButton}>
                    <X size={18} color={theme.muted} strokeWidth={2.2} />
                  </Pressable>
                </View>
              ) : (
                <Pressable
                  accessibilityRole="button"
                  onPress={() => props.onOpen(chat.id)}
                  style={styles.rowPress}
                >
                  <View
                    style={[
                      styles.rowTile,
                      chat.id === props.activeChatId ? styles.rowTileActive : null,
                    ]}
                  >
                    <Text
                      style={[
                        styles.rowTileText,
                        chat.id === props.activeChatId ? styles.rowTileTextActive : null,
                      ]}
                    >
                      {rowMeta.get(chat.id)?.initial ?? '؟'}
                    </Text>
                  </View>
                  <View style={styles.rowTextWrap}>
                    <Text style={styles.rowTitle} numberOfLines={1}>{chat.title}</Text>
                    <Text style={styles.rowMeta}>
                      {rowMeta.get(chat.id)?.dateLabel ?? ''} · {persianDigits(String(rowMeta.get(chat.id)?.userCount ?? 0))} پیام
                    </Text>
                  </View>
                </Pressable>
              )}
              {editingId !== chat.id && deletingId !== chat.id ? (
                <View style={styles.rowActions}>
                  <Pressable
                    accessibilityLabel="تغییر نام"
                    onPress={() => {
                      setDeletingId(null);
                      setDraftTitle(chat.title);
                      setEditingId(chat.id);
                    }}
                    style={styles.smallIconButton}
                  >
                    <Pencil size={16} color={theme.muted} strokeWidth={2} />
                  </Pressable>
                  <Pressable
                    accessibilityLabel="حذف گفتگو"
                    onPress={() => {
                      setEditingId(null);
                      setDeletingId(chat.id);
                    }}
                    style={styles.smallIconButton}
                  >
                    <Trash2 size={16} color={theme.danger} strokeWidth={2} />
                  </Pressable>
                </View>
              ) : null}
            </View>
          </FadeRise>
        ))}
      </ScrollView>
    </View>
  );
}

function createStyles(theme: ThemeTokens) {
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: theme.background },
    content: {
      paddingHorizontal: theme.spacing.lg,
      paddingTop: theme.spacing.md,
      paddingBottom: theme.spacing.xl,
      gap: theme.spacing.sm,
    },
    newButton: {
      backgroundColor: theme.accent,
      borderRadius: theme.radius.md,
      minHeight: 50,
      marginBottom: theme.spacing.sm,
    },
    newButtonInner: {
      flexDirection: 'row-reverse',
      alignItems: 'center',
      justifyContent: 'center',
      gap: theme.spacing.sm,
      minHeight: 50,
    },
    newButtonText: {
      color: theme.onAccent,
      fontFamily: theme.font.semiBold,
      fontSize: 14.5,
    },
    emptyCard: {
      backgroundColor: theme.surface,
      borderRadius: theme.radius.lg,
      padding: theme.spacing.lg,
      alignItems: 'center',
      gap: theme.spacing.sm,
    },
    emptyIconWrap: {
      width: 56,
      height: 56,
      borderRadius: theme.radius.pill,
      backgroundColor: theme.accentDim,
      alignItems: 'center',
      justifyContent: 'center',
    },
    emptyTitle: {
      color: theme.text,
      fontFamily: theme.font.semiBold,
      fontSize: 15,
      textAlign: 'center',
    },
    emptyHint: {
      color: theme.muted,
      fontFamily: theme.font.regular,
      fontSize: 12.5,
      lineHeight: 21,
      textAlign: 'center',
    },
    rowCard: {
      flexDirection: 'row-reverse',
      alignItems: 'center',
      backgroundColor: theme.surface,
      borderRadius: theme.radius.lg,
      paddingHorizontal: theme.spacing.md,
      minHeight: 62,
    },
    rowCardActive: { backgroundColor: theme.surface2 },
    rowPress: {
      flex: 1,
      flexDirection: 'row-reverse',
      alignItems: 'center',
      gap: theme.spacing.md,
      paddingVertical: theme.spacing.sm,
    },
    rowTile: {
      width: 42,
      height: 42,
      borderRadius: theme.radius.md,
      backgroundColor: theme.accentDim,
      alignItems: 'center',
      justifyContent: 'center',
    },
    rowTileActive: { backgroundColor: theme.accent },
    rowTileText: {
      color: theme.text,
      fontFamily: theme.font.semiBold,
      fontSize: 17,
      lineHeight: 24,
    },
    rowTileTextActive: { color: theme.onAccent },
    rowTextWrap: { flex: 1 },
    rowTitle: {
      color: theme.text,
      fontFamily: theme.font.medium,
      fontSize: 14,
      textAlign: 'right',
    },
    rowMeta: {
      color: theme.muted,
      fontFamily: theme.font.regular,
      fontSize: 11.5,
      textAlign: 'right',
      marginTop: 2,
    },
    rowActions: { flexDirection: 'row-reverse', gap: theme.spacing.xs },
    smallIconButton: { padding: theme.spacing.sm },
    renameRow: {
      flex: 1,
      flexDirection: 'row-reverse',
      alignItems: 'center',
      gap: theme.spacing.xs,
    },
    renameInput: {
      flex: 1,
      minHeight: 44,
      color: theme.text,
      fontFamily: theme.font.regular,
      fontSize: 14,
      textAlign: 'right',
    },
    deleteText: {
      flex: 1,
      color: theme.danger,
      fontFamily: theme.font.medium,
      fontSize: 13.5,
      textAlign: 'right',
    },
  });
}
