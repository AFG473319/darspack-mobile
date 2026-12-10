/**
 * Root component: font/config loading and the screen state machine
 * (library ⇄ detail ⇄ connect). No navigation library — screens are
 * switched by state with simple callbacks.
 *
 * Fonts are loaded with expo-font but never block rendering: until they
 * load (or if loading fails) the system fallback font is used.
 */
import { useEffect, useState } from 'react';
import type { JSX } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { useFonts } from 'expo-font';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import type { LibraryFile } from './core/types';
import {
  clearLanConfig,
  loadLanConfig,
  saveLanConfig,
} from './settings/storage';
import type { LanConfig } from './ui/ConnectScreen';
import { ConnectScreen } from './ui/ConnectScreen';
import { FileDetail } from './ui/FileDetail';
import { LibraryScreen } from './ui/LibraryScreen';
import { theme } from './ui/theme';

type Screen = 'library' | 'detail' | 'connect';

interface SelectedFile {
  file: LibraryFile;
  /** Remote URL, or null when the file came from the sample library. */
  fileUrl: string | null;
}

const EMPTY_CONFIG: LanConfig = { baseUrl: '', pin: '' };

export default function App(): JSX.Element {
  // Rendered regardless of font load state/error (fallback font).
  useFonts({
    Vazirmatn: require('../assets/fonts/Vazirmatn-Regular.ttf'),
    'Vazirmatn-Medium': require('../assets/fonts/Vazirmatn-Medium.ttf'),
    'Vazirmatn-SemiBold': require('../assets/fonts/Vazirmatn-SemiBold.ttf'),
    'Vazirmatn-Bold': require('../assets/fonts/Vazirmatn-Bold.ttf'),
  });

  const [config, setConfig] = useState<LanConfig | null>(null);
  const [configLoaded, setConfigLoaded] = useState(false);
  const [screen, setScreen] = useState<Screen>('library');
  const [selected, setSelected] = useState<SelectedFile | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    loadLanConfig()
      .then((cfg) => {
        if (cancelled) return;
        setConfig(cfg && cfg.baseUrl && cfg.pin ? cfg : null);
      })
      .catch(() => {
        if (!cancelled) setConfig(null);
      })
      .finally(() => {
        if (!cancelled) setConfigLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleSelectFile = (file: LibraryFile, fileUrl: string | null): void => {
    setSelected({ file, fileUrl });
    setScreen('detail');
  };

  const handleSaveConfig = (cfg: LanConfig): void => {
    // Persist best-effort; keep using the config for this session either way.
    saveLanConfig(cfg).catch(() => undefined);
    setConfig(cfg);
    setRefreshKey((k) => k + 1);
    setScreen('library');
  };

  const handleDisconnect = (): void => {
    clearLanConfig().catch(() => undefined);
    setConfig(null);
    setRefreshKey((k) => k + 1);
    setScreen('library');
  };

  return (
    <SafeAreaProvider>
      <SafeAreaView style={styles.root}>
        <StatusBar style="light" backgroundColor={theme.background} />
        {!configLoaded ? (
          <View style={styles.loading}>
            <ActivityIndicator color={theme.accent} />
            <Text style={styles.loadingText}>در حال بارگذاری…</Text>
          </View>
        ) : screen === 'connect' ? (
          <ConnectScreen
            initial={config ?? EMPTY_CONFIG}
            onSave={handleSaveConfig}
            onBack={() => setScreen('library')}
            onDisconnect={handleDisconnect}
          />
        ) : screen === 'detail' && selected ? (
          <FileDetail
            file={selected.file}
            fileUrl={selected.fileUrl}
            onBack={() => setScreen('library')}
          />
        ) : (
          <LibraryScreen
            lanConfig={config}
            refreshKey={refreshKey}
            onOpenConnect={() => setScreen('connect')}
            onSelectFile={handleSelectFile}
          />
        )}
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: theme.background,
  },
  loading: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: theme.spacing.md,
  },
  loadingText: {
    color: theme.muted,
    fontFamily: theme.font.regular,
    fontSize: 14,
    lineHeight: 21,
    textAlign: 'right',
  },
});
