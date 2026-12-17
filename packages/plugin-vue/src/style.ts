import type { RawSourceMap } from 'source-map-js'
import type { Rollup } from 'vite'
import { formatPostcssSourceMap } from 'vite'
import type { ExtendedSFCDescriptor } from './utils/descriptorCache'
import type { ResolvedOptions } from './index'

// eslint-disable-next-line @typescript-eslint/explicit-module-boundary-types
export async function transformStyle(
  code: string,
  descriptor: ExtendedSFCDescriptor,
  index: number,
  options: ResolvedOptions,
  pluginContext: Rollup.TransformPluginContext,
  filename: string,
) {
  const block = descriptor.styles[index]
  // vite already handles pre-processors and CSS module so this is only
  // applying SFC-specific transforms like scoped mode and CSS vars rewrite (v-bind(var))
  const result = await options.compiler.compileStyleAsync({
    ...options.style,
    filename: descriptor.filename,
    id: `data-v-${descriptor.id}`,
    isProd: options.isProduction,
    source: code,
    scoped: block.scoped,
    ...(options.cssDevSourcemap
      ? {
          postcssOptions: {
            map: {
              from: filename,
              inline: false,
              annotation: false,
            },
          },
        }
      : {}),
  })

  if (result.errors.length) {
    result.errors.forEach((error: any) => {
      if (error.line && error.column) {
        error.loc = {
          file: descriptor.filename,
          line: error.line + block.loc.start.line,
          column: error.column,
        }
      }
      pluginContext.error(error)
    })
    return null
  }

  const map = result.map
    ? await formatPostcssSourceMap(
        // version property of result.map is declared as string
        // but actually it is a number
        result.map as Omit<
          RawSourceMap,
          'version'
        > as Rollup.ExistingRawSourceMap,
        filename,
      )
    : ({ mappings: '' } as any)

  return {
    code: result.code,
    map: map,
    meta:
      block.scoped && !descriptor.isTemp
        ? {
            vite: {
              cssScopeTo: [
                descriptor.filename,
                soleNamedExport(descriptor) ?? 'default',
              ] as const,
            },
          }
        : undefined,
  }
}

function soleNamedExport(
  descriptor: ExtendedSFCDescriptor,
): string | undefined {
  const scriptText = descriptor.script?.content || ''
  if (descriptor.scriptSetup || /\bexport\s+default\b/.test(scriptText)) {
    return undefined
  }
  const named = [
    ...scriptText.matchAll(
      /\bexport\s+(?:const|let|var|function|class)\s+([A-Za-z_$][\w$]*)/g,
    ),
  ].map((m) => m[1])
  return named.length === 1 ? named[0] : undefined
}
