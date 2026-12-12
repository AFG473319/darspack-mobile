/**
 * Root component of the screenshot (shots) build.
 *
 * Installed as the app entry point only by the screenshots workflow
 * (see shots/README.md); production builds keep src/App as entry.
 * Renders one deterministic scene (scenes.tsx) in a forced palette,
 * selected by deep link: darspack://shots?scene=<id>&palette=<name>.
 * The status bar is hidden and the root is full-bleed so captures
 * show app content only.
 */
import { useEffect, useState } from 'react';
import type { JSX } from 'react';
import { Linking, View } from 'react-native';
import { useFonts } from 'expo-font';
import { StatusBar } from 'expo-status-bar';
import { ThemeContext } from '../ui/ThemeContext';
import type { ThemeContextValue } from '../ui/ThemeContext';
import { PALETTES } from '../ui/theme';
import type { PaletteName, ThemeFamily } from '../ui/theme';
import { renderShotScene } from './scenes';
import { DEFAULT_SHOT_SCENE, isShotSceneId } from './sceneIds';
import type { ShotSceneId } from './sceneIds';

const noop = (): void => undefined;

const PALETTE_META: Record<PaletteName, { family: ThemeFamily; scheme: 'dark' | 'light' }> = {
  dark: { family: 'classic', scheme: 'dark' },
  light: { family: 'classic', scheme: 'light' },
  green: { family: 'green', scheme: 'dark' },
  green_light: { family: 'green', scheme: 'light' },
  pink: { family: 'pink', scheme: 'dark' },
  pink_light: { family: 'pink', scheme: 'light' },
  yellow: { family: 'yellow', scheme: 'dark' },
  yellow_light: { family: 'yellow', scheme: 'light' },
};

interface ShotParams {
  scene: ShotSceneId;
  palette: PaletteName;
}

function isPaletteName(value: string | null): value is PaletteName {
  return value !== null && value in PALETTES;
}

/** Parse scene/palette from a shots deep link; defaults are the populated library in dark. */
function parseShotUrl(url: string | null): ShotParams {
  const fallback: ShotParams = { scene: DEFAULT_SHOT_SCENE, palette: 'dark' };
  if (!url) return fallback;
  const queryStart = url.indexOf('?');
  if (queryStart < 0) return fallback;
  const params = new URLSearchParams(url.slice(queryStart + 1));
  const sceneParam = params.get('scene') ?? '';
  const paletteParam = params.get('palette');
  return {
    scene: isShotSceneId(sceneParam) ? sceneParam : DEFAULT_SHOT_SCENE,
    palette: isPaletteName(paletteParam) ? paletteParam : 'dark',
  };
}

export default function ShotsApp(): JSX.Element {
  // Same font faces as the production root. Rendering waits for the
  // fonts: captures taken before they load would silently fall back
  // to the system font (the load can take seconds on a cold emulator).
  const [fontsLoaded] = useFonts({
    Vazirmatn: require('../../assets/fonts/Vazirmatn-Regular.ttf'),
    'Vazirmatn-Medium': require('../../assets/fonts/Vazirmatn-Medium.ttf'),
    'Vazirmatn-SemiBold': require('../../assets/fonts/Vazirmatn-SemiBold.ttf'),
    'Vazirmatn-Bold': require('../../assets/fonts/Vazirmatn-Bold.ttf'),
  });
  const [params, setParams] = useState<ShotParams>(() => parseShotUrl(null));

  useEffect(() => {
    let cancelled = false;
    Linking.getInitialURL()
      .then((url) => {
        if (!cancelled && url) setParams(parseShotUrl(url));
      })
      .catch(() => undefined);
    const subscription = Linking.addEventListener('url', (event) => {
      setParams(parseShotUrl(event.url));
    });
    return () => {
      cancelled = true;
      subscription.remove();
    };
  }, []);

  const meta = PALETTE_META[params.palette];
  const themeValue: ThemeContextValue = {
    family: meta.family,
    scheme: meta.scheme,
    followSystem: false,
    paletteName: params.palette,
    theme: PALETTES[params.palette],
    setFamily: noop,
    setScheme: noop,
    setFollowSystem: noop,
  };

  if (!fontsLoaded) {
    return <View style={{ flex: 1, backgroundColor: PALETTES[params.palette].background }} />;
  }

  return (
    <ThemeContext.Provider value={themeValue}>
      <StatusBar hidden />
      <View
        key={`${params.scene}:${params.palette}`}
        style={{
          flex: 1,
          backgroundColor: PALETTES[params.palette].background,
          // Bottom inset like the production safe area, so footers
          // (save buttons) do not sit flush against the screen edge.
          paddingBottom: 36,
        }}
      >
        {renderShotScene(params.scene)}
      </View>
    </ThemeContext.Provider>
  );
}
