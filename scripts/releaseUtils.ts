import colors from 'picocolors'
import fs from 'fs-extra'
import { x } from 'tinyexec'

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
    colors.bold(
      `\n${colors.blue(`i`)} Commits of ${colors.green(
        pkgName,
      )} since ${colors.green(tag)} ${colors.gray(`(${sha.slice(0, 5)})`)}`,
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
