import { generateChangelog, release } from '@vitejs/release-scripts'
import util from 'node:util'
import { logRecentCommits } from './releaseUtils'

release({
  repo: 'vite-plugin-vue',
  packages: ['plugin-vue', 'plugin-vue-jsx'],
  toTag: (pkg, version) => `${pkg}@${version}`,
  logChangelog: (pkg) => logRecentCommits(pkg),
  generateChangelog: async (pkgName) => {
    // eslint-disable-next-line n/no-unsupported-features/node-builtins -- our supported nodejs range supports `styleText` but in experimental state, which is fine
    console.log(util.styleText('cyan', '\nGenerating changelog...'))
    await generateChangelog({
      getPkgDir: () => `packages/${pkgName}`,
      tagPrefix: `${pkgName}@`,
    })
  },
})
