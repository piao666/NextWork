/** Stable bundle identities: renaming the product must not change its channel. */
export const MacBrandProfiles = {
  prod: {
    bundleName: 'KoniKoni.app',
    bundleId: 'com.nextwork.app',
    legacyBundles: { 'NextWork.app': 'com.nextwork.app', 'NextClaw.app': 'com.nextclaw.app' },
  },
  test: {
    bundleName: 'KoniKoni Test.app',
    bundleId: 'com.nextwork.test',
    legacyBundles: { 'NextWork Test.app': 'com.nextwork.test' },
  },
} as const;
