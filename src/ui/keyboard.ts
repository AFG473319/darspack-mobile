/**
 * Keyboard awareness for scrollable forms: track the keyboard height
 * and keep the focused input visible above it. The forms add the
 * keyboard height to their scroll padding, hide their footer while
 * the keyboard is up, and call `onFieldFocus` from each input so the
 * scroll view follows the field being typed in.
 */
import { useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import {
  Dimensions,
  Keyboard,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ScrollView,
  type TextInput,
} from 'react-native';

export function useKeyboardHeight(): number {
  const [height, setHeight] = useState(0);
  useEffect(() => {
    const show = Keyboard.addListener('keyboardDidShow', (event) => {
      setHeight(event.endCoordinates.height);
    });
    const hide = Keyboard.addListener('keyboardDidHide', () => setHeight(0));
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);
  return height;
}

export interface FocusScrollHandlers {
  onFieldFocus: (target: TextInput) => void;
  onScroll: (event: NativeSyntheticEvent<NativeScrollEvent>) => void;
}

export function useFocusedInputScroll(
  scrollRef: RefObject<ScrollView | null>,
  keyboardHeight: number,
): FocusScrollHandlers {
  const offsetRef = useRef(0);
  const focusedRef = useRef<TextInput | null>(null);
  const keyboardHeightRef = useRef(keyboardHeight);

  const scrollToFocused = (): void => {
    const target = focusedRef.current;
    const scrollView = scrollRef.current;
    if (!target || !scrollView) return;
    target.measureInWindow((_x, y, _width, height) => {
      const visibleBottom = Dimensions.get('window').height - keyboardHeightRef.current;
      const margin = 16;
      const bottom = y + height;
      if (bottom > visibleBottom - margin) {
        scrollView.scrollTo({
          y: Math.max(0, offsetRef.current + (bottom - (visibleBottom - margin))),
          animated: true,
        });
      }
    });
  };

  // Focus fires before the keyboard finishes animating in; follow up
  // once the keyboard height settles so the field ends up visible.
  useEffect(() => {
    keyboardHeightRef.current = keyboardHeight;
    if (keyboardHeight > 0) scrollToFocused();
    // scrollToFocused reads refs only; re-running it on height change is the point.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keyboardHeight]);

  return {
    onFieldFocus: (target) => {
      focusedRef.current = target;
      scrollToFocused();
    },
    onScroll: (event) => {
      offsetRef.current = event.nativeEvent.contentOffset.y;
    },
  };
}
