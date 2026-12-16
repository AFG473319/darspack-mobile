/**
 * Unsaved-changes back guard for form screens: while the form is
 * dirty, both the on-screen back button and hardware back ask before
 * discarding; a clean form goes straight back. Hardware back with
 * the confirmation open only closes the confirmation.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { BackHandler } from 'react-native';

export interface UnsavedGuard {
  /** Whether the discard confirmation is showing. */
  confirmOpen: boolean;
  /** Back entry point shared by the back button and hardware back. */
  requestBack: () => void;
  /** Confirm the discard and leave. */
  discardNow: () => void;
  /** Cancel the discard and stay on the form. */
  cancel: () => void;
}

export function useUnsavedGuard(
  dirty: boolean,
  onBack: () => void,
  initialConfirmOpen = false,
): UnsavedGuard {
  const [confirmOpen, setConfirmOpen] = useState(initialConfirmOpen);
  const onBackRef = useRef(onBack);
  onBackRef.current = onBack;
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;

  const requestBack = useCallback((): void => {
    if (confirmOpen) {
      setConfirmOpen(false);
      return;
    }
    if (dirtyRef.current) {
      setConfirmOpen(true);
      return;
    }
    onBackRef.current();
  }, [confirmOpen]);

  useEffect(() => {
    if (!dirty && !confirmOpen) return undefined;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      requestBack();
      return true;
    });
    return () => subscription.remove();
  }, [dirty, confirmOpen, requestBack]);

  const discardNow = useCallback((): void => {
    setConfirmOpen(false);
    onBackRef.current();
  }, []);
  const cancel = useCallback((): void => setConfirmOpen(false), []);

  return { confirmOpen, requestBack, discardNow, cancel };
}
