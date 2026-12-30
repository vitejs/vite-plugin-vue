import type { BuildEnvironmentOptions, ConfigEnv } from 'vite'

export function resolveSourceMap(
  fallback: boolean,
  environmentConfig?: {
    command?: ConfigEnv['command']
    build?: Pick<BuildEnvironmentOptions, 'sourcemap'>
  },
): boolean {
  return environmentConfig?.command != null
    ? environmentConfig.command === 'serve' ||
        !!environmentConfig.build?.sourcemap
    : fallback
}
