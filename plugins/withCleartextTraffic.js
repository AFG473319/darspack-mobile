// Cleartext is enabled for user-entered local-network desktop
// addresses (desktop sync over plain HTTP at an address typed by
// the user). Android network-security config cannot express CIDR
// or private-range scoping for arbitrary user-entered hosts, so
// usesCleartextTraffic is set to true. The app restricts sync
// peers to local addresses in code.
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
