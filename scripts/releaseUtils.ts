import util from 'node:util'
import fs from 'fs-extra'
import { x } from 'tinyexec'

// eslint-disable-next-line n/no-unsupported-features/node-builtins -- our supported nodejs range supports `styleText` but in experimental state, which is fine
const style = util.styleText

export async function getLatestTag(pkgName: string): Promise<string> {
  const pkgJson = await fs.readJson(`packages/${pkgName}/package.json`)
  const version = pkgJson.version
  return `${pkgName}@${version}`
}

export async function logRecentCommits(pkgName: string): Promise<void> {
  const tag = await getLatestTag(pkgName)
  if (!tag) return
  const { stdout } = await x('git', ['rev-list', '-n', '1', tag], {
    throwOnError: true,
  })
  const sha = stdout.trim()
  console.log(
    style(
      'bold',
      `\n${style('blue', `i`)} Commits of ${style(
        'green',
        pkgName,
      )} since ${style('green', tag)} ${style('gray', `(${sha.slice(0, 5)})`)}`,
    ),
  )
  await x(
    'git',
    [
      '--no-pager',
      'log',
      `${sha}..HEAD`,
      '--oneline',
      '--',
      `packages/${pkgName}`,
    ],
    { nodeOptions: { stdio: 'inherit' }, throwOnError: true },
  )
  console.log()
}
