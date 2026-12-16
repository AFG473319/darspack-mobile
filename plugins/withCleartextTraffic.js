// Cleartext is enabled for user-entered local-network desktop
// addresses (desktop sync over plain HTTP at an address typed by
// the user). A network security config can only allow exact hosts
// or subdomain suffixes, so it cannot express the private,
// loopback, link-local, and single-label host ranges LAN sync
// accepts; usesCleartextTraffic therefore stays enabled and the
// app restricts sync peers to local addresses before connecting.
const { withAndroidManifest } = require('expo/config-plugins');

module.exports = function withCleartextTraffic(config) {
  return withAndroidManifest(config, (cfg) => {
    const application = cfg.modResults?.manifest?.application?.[0];
    if (!application) {
      throw new Error('Android manifest has no application element for cleartext traffic');
    }
    application.$ = application.$ ?? {};
    application.$['android:usesCleartextTraffic'] = 'true';
    if (application.$['android:usesCleartextTraffic'] !== 'true') {
      throw new Error('Failed to enable cleartext traffic in the Android manifest');
    }
    return cfg;
  });
};
