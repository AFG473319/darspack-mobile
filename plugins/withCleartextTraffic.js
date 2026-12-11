// The app's only network peer is a computer on the user's own local
// network, reached over plain HTTP at an address the user types in
// (desktop sync). Android denies cleartext traffic by default for
// apps targeting API 28+, which would block that address before any
// request leaves the phone, so opt in explicitly. No other cleartext
// endpoint is used by the app.
const { withAndroidManifest } = require('expo/config-plugins');

module.exports = function withCleartextTraffic(config) {
  return withAndroidManifest(config, (cfg) => {
    const application = cfg.modResults.manifest.application[0];
    if (application) {
      application.$['android:usesCleartextTraffic'] = 'true';
    }
    return cfg;
  });
};
