/**
 * Markdown renderer (رندر مارک‌داون) for assistant replies, in the
 * app's paper-and-ink tokens: headings step down in the same
 * Vazirmatn family, lists hang from an accent marker, quotes sit
 * behind a start-edge rule, code blocks are quiet surface2 panels.
 * Alignment follows each block's direction so Persian prose stays
 * right-aligned while Latin/code stays left.
 */
import { memo, useMemo, useRef } from 'react';
import type { JSX, ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { persianDigits } from '../core/normalize';
import { alignFor, ltr } from './bidi';
import { parseMarkdown, parseMarkdownIncremental, type MdBlock } from './markdownParse';
import { useTheme } from './ThemeContext';
import type { ThemeTokens } from './theme';

// No lookbehind: Hermes (React Native's JS engine) does not support it.
const INLINE_RE = /(\*\*[^*\n]+\*\*|__[^_\n]+__|`[^`\n]+`|\*[^*\n]+\*|_[^_\n]+_|\[[^\]]+\]\([^)]+\))/g;
const WORD_CHAR_RE = /[A-Za-z0-9_\u0600-\u06FF]/;

function renderInline(text: string, theme: ThemeTokens, keyPrefix: string): ReactNode {
  const parts: ReactNode[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  INLINE_RE.lastIndex = 0;
  let n = 0;
  const push = (node: ReactNode): void => {
    parts.push(node);
  };
  while ((m = INLINE_RE.exec(text)) !== null) {
    if (m.index > last) push(text.slice(last, m.index));
    const token = m[0];
    const key = `${keyPrefix}-${n}`;
    n += 1;
    // Underscores inside identifiers (read_file_text, foo_bar) are
    // literal, not italic markers.
    const before = m.index > 0 ? text[m.index - 1] : '';
    const after = m.index + token.length < text.length ? text[m.index + token.length] : '';
    if (token.startsWith('_') && (WORD_CHAR_RE.test(before) || WORD_CHAR_RE.test(after))) {
      push(token);
      last = m.index + token.length;
      continue;
    }
    if (token.startsWith('**') || token.startsWith('__')) {
      push(
        <Text key={key} style={{ fontFamily: theme.font.semiBold }}>
          {token.slice(2, -2)}
        </Text>,
      );
    } else if (token.startsWith('`')) {
      push(
        <Text
          key={key}
          style={{
            fontFamily: theme.font.medium,
            fontSize: 12.5,
            color: theme.accent,
            backgroundColor: theme.surface2,
          }}
        >
          {` ${token.slice(1, -1)} `}
        </Text>,
      );
    } else if (token.startsWith('[')) {
      const label = token.slice(1, token.indexOf(']'));
      push(
        <Text key={key} style={{ color: theme.accent, textDecorationLine: 'underline' }}>
          {label}
        </Text>,
      );
    } else {
      push(
        <Text key={key} style={{ fontStyle: 'italic' }}>
          {token.slice(1, -1)}
        </Text>,
      );
    }
    last = m.index + token.length;
  }
  if (last < text.length) push(text.slice(last));
  return parts.length > 0 ? parts : text;
}

type Styles = ReturnType<typeof createStyles>;

const ListItemView = memo(function ListItemView({
  text,
  depth,
  ordered,
  index,
  theme,
  styles,
}: {
  text: string;
  depth: number;
  ordered: boolean;
  index: number;
  theme: ThemeTokens;
  styles: Styles;
}): JSX.Element {
  return (
    <View style={[styles.listItem, { paddingRight: depth * 14 }]}>
      <Text style={styles.listMarker}>
        {ordered ? `${persianDigits(String(index + 1))}.` : '•'}
      </Text>
      <Text selectable style={[styles.listText, { textAlign: alignFor(text) }]}>
        {renderInline(text, theme, `li-${index}`)}
      </Text>
    </View>
  );
});

const BlockView = memo(function BlockView({ block, theme, styles }: { block: MdBlock; theme: ThemeTokens; styles: Styles }): JSX.Element | null {
  switch (block.type) {
    case 'heading': {
      const size = block.level <= 1 ? 18 : block.level === 2 ? 16.5 : 15;
      return (
        <Text
          selectable
          style={[
            styles.heading,
            { fontSize: size, textAlign: alignFor(block.text) },
          ]}
        >
          {renderInline(block.text, theme, 'h')}
        </Text>
      );
    }
    case 'paragraph':
      return (
        <Text selectable style={[styles.paragraph, { textAlign: alignFor(block.text) }]}>
          {renderInline(block.text, theme, 'p')}
        </Text>
      );
    case 'quote':
      return (
        <View style={styles.quoteRow}>
          <View style={styles.quoteBar} />
          <Text selectable style={[styles.quoteText, { textAlign: alignFor(block.text) }]}>
            {renderInline(block.text, theme, 'q')}
          </Text>
        </View>
      );
    case 'hr':
      return <View style={styles.hr} />;
    case 'code':
      return (
        <View style={styles.codeBox}>
          <Text selectable style={styles.codeText}>
            {ltr(block.text)}
          </Text>
        </View>
      );
    case 'list': {
      // Ordering restarts per depth and when a shallower item begins a
      // new parent, so nested items do not inflate the parent number.
      const counters = new Map<number, number>();
      return (
        <View style={styles.list}>
          {block.items.map((item, i) => {
            for (const depth of [...counters.keys()]) {
              if (depth > item.depth) counters.delete(depth);
            }
            const number = (counters.get(item.depth) ?? 0) + 1;
            counters.set(item.depth, number);
            return (
              <ListItemView
                key={i}
                text={item.text}
                depth={item.depth}
                ordered={block.ordered}
                index={number - 1}
                theme={theme}
                styles={styles}
              />
            );
          })}
        </View>
      );
    }
    default:
      return null;
  }
});

// One stylesheet per palette, shared by every message instance
// instead of a StyleSheet.create per mounted message.
const stylesByTheme = new WeakMap<ThemeTokens, ReturnType<typeof createStyles>>();

function stylesForTheme(theme: ThemeTokens): ReturnType<typeof createStyles> {
  let styles = stylesByTheme.get(theme);
  if (!styles) {
    styles = createStyles(theme);
    stylesByTheme.set(theme, styles);
  }
  return styles;
}

function MarkdownTextView({ text }: { text: string }): JSX.Element {
  const { theme } = useTheme();
  const styles = stylesForTheme(theme);
  const previousRef = useRef<{ text: string; blocks: MdBlock[] } | null>(null);
  const blocks = useMemo(() => {
    const previous = previousRef.current;
    const next = previous
      ? parseMarkdownIncremental(previous.text, previous.blocks, text)
      : parseMarkdown(text);
    previousRef.current = { text, blocks: next };
    return next;
  }, [text]);
  return (
    <View style={styles.root}>
      {blocks.map((block, i) => (
        <BlockView key={i} block={block} theme={theme} styles={styles} />
      ))}
    </View>
  );
}

export const MarkdownText = memo(MarkdownTextView);

function createStyles(theme: ThemeTokens) {
  return StyleSheet.create({
    root: { gap: 7 },
    heading: {
      color: theme.text,
      fontFamily: theme.font.semiBold,
      lineHeight: 27,
      marginTop: 4,
    },
    paragraph: {
      color: theme.text,
      fontFamily: theme.font.regular,
      fontSize: 14.5,
      lineHeight: 25,
    },
    quoteRow: {
      flexDirection: 'row-reverse',
      alignItems: 'stretch',
      gap: theme.spacing.sm,
    },
    quoteBar: { width: 3, borderRadius: 2, backgroundColor: theme.accent },
    quoteText: {
      flex: 1,
      color: theme.muted,
      fontFamily: theme.font.regular,
      fontSize: 14,
      lineHeight: 24,
    },
    hr: {
      height: 1,
      backgroundColor: theme.borderSoft,
      marginVertical: 3,
    },
    codeBox: {
      backgroundColor: theme.surface2,
      borderRadius: theme.radius.md,
      paddingHorizontal: theme.spacing.md,
      paddingVertical: theme.spacing.sm,
    },
    codeText: {
      color: theme.text,
      fontFamily: theme.font.regular,
      fontSize: 12.5,
      lineHeight: 19,
      textAlign: 'left',
    },
    list: { gap: 4 },
    listItem: {
      flexDirection: 'row-reverse',
      alignItems: 'flex-start',
      gap: theme.spacing.sm,
    },
    listMarker: {
      color: theme.accent,
      fontFamily: theme.font.semiBold,
      fontSize: 14,
      lineHeight: 23,
      minWidth: 14,
      textAlign: 'center',
    },
    listText: {
      flex: 1,
      color: theme.text,
      fontFamily: theme.font.regular,
      fontSize: 14.5,
      lineHeight: 25,
    },
  });
}
