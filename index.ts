import { registerRootComponent } from 'expo';
import { I18nManager } from 'react-native';
import App from './src/App';

// The UI lays itself out right-to-left by hand (row-reverse containers,
// right-aligned Persian text, start/end edges chosen for that layout).
// On an RTL device locale React Native would mirror the layout again,
// flipping every row. Pin the layout direction to LTR; the setting is
// persisted and applies from the next launch.
I18nManager.allowRTL(false);

registerRootComponent(App);
