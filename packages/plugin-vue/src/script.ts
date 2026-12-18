import type {
  CompilerError,
  CompilerOptions,
  SFCDescriptor,
  SFCScriptBlock,
  SFCTemplateCompileOptions,
} from 'vue/compiler-sfc'
import { resolveTemplateCompilerOptions } from './template'
import { cache as descriptorCache } from './utils/descriptorCache'
import { isVaporMode } from './utils/vapor'
import type { ResolvedOptions } from './index'

export interface TemplateWarning {
  message: string
  loc?: CompilerError['loc']
  source: string
}

interface ResolvedScript {
  script: SFCScriptBlock
  warnings: TemplateWarning[]
}

// ssr and non ssr builds would output different script content
let clientCache = new WeakMap<SFCDescriptor, ResolvedScript>()
let ssrCache = new WeakMap<SFCDescriptor, ResolvedScript>()

export const typeDepToSFCMap = new Map<string, Set<string>>()
// Reverse index so that a resolved SFC only needs to clean up its own
// previous deps instead of scanning the whole typeDepToSFCMap.
const sfcToTypeDepsMap = new Map<string, string[]>()

export function invalidateScript(filename: string): void {
  const desc = descriptorCache.get(filename)
  if (desc) {
    clientCache.delete(desc)
    ssrCache.delete(desc)
  }
}

export function getResolvedScript(
  descriptor: SFCDescriptor,
  ssr: boolean,
): ResolvedScript | undefined {
  return (ssr ? ssrCache : clientCache).get(descriptor)
}

export function setResolvedScript(
  descriptor: SFCDescriptor,
  resolved: ResolvedScript,
  ssr: boolean,
): void {
  ;(ssr ? ssrCache : clientCache).set(descriptor, resolved)
}

export function clearScriptCache(): void {
  clientCache = new WeakMap()
  ssrCache = new WeakMap()
  typeDepToSFCMap.clear()
  sfcToTypeDepsMap.clear()
}

// Check if we can use compile template as inlined render function
// inside <script setup>. This can only be done for build because
// inlined template cannot be individually hot updated.
export function isUseInlineTemplate(
  descriptor: SFCDescriptor,
  options: ResolvedOptions,
): boolean {
  return (
    !options.devServer &&
    !options.devToolsEnabled &&
    !!descriptor.scriptSetup &&
    !descriptor.template?.src
  )
}

export const scriptIdentifier = `_sfc_main`

export function resolveScriptBlock(
  descriptor: SFCDescriptor,
  options: ResolvedOptions,
  ssr: boolean,
  customElement: boolean,
): SFCScriptBlock | null {
  const resolved = resolveScript(descriptor, options, ssr, customElement)
  if (resolved && 'error' in resolved) {
    throw resolved.error
  }
  return resolved?.script ?? null
}

export function resolveScript(
  descriptor: SFCDescriptor,
  options: ResolvedOptions,
  ssr: boolean,
  customElement: boolean,
): ResolvedScript | { error: unknown; warnings: TemplateWarning[] } | null {
  if (!descriptor.script && !descriptor.scriptSetup) {
    return null
  }

  const cached = getResolvedScript(descriptor, ssr)
  if (cached) {
    return cached
  }

  const warnings: TemplateWarning[] = []
  let script: SFCScriptBlock
  try {
    const inlineTemplate = isUseInlineTemplate(descriptor, options)
    let templateOptions = resolveTemplateCompilerOptions(
      descriptor,
      options,
      descriptor.filename,
      ssr,
    )
    if (inlineTemplate && templateOptions) {
      templateOptions = withTemplateWarnings(
        templateOptions,
        descriptor,
        warnings,
      )
    }

    script = options.compiler.compileScript(descriptor, {
      ...options.script,
      id: descriptor.id,
      isProd: options.isProduction,
      inlineTemplate,
      templateOptions,
      sourceMap: options.sourceMap,
      genDefaultAs: canInlineMain(descriptor, options)
        ? scriptIdentifier
        : undefined,
      customElement,
      // @ts-expect-error TODO remove when 3.6 is out
      vapor: !!descriptor.scriptSetup && isVaporMode(descriptor, options),
      propsDestructure:
        options.features?.propsDestructure ?? options.script?.propsDestructure,
    })
  } catch (error) {
    return { error, warnings }
  }

  if (!options.isProduction && script?.deps) {
    const filename = descriptor.filename
    const prevDeps = sfcToTypeDepsMap.get(filename)
    if (prevDeps) {
      for (const dep of prevDeps) {
        if (!script.deps.includes(dep)) {
          typeDepToSFCMap.get(dep)?.delete(filename)
        }
      }
    }
    sfcToTypeDepsMap.set(filename, script.deps)

    for (const dep of script.deps) {
      const existingSet = typeDepToSFCMap.get(dep)
      if (!existingSet) {
        typeDepToSFCMap.set(dep, new Set([filename]))
      } else {
        existingSet.add(filename)
      }
    }
  }

  const resolved = { script, warnings }
  setResolvedScript(descriptor, resolved, ssr)
  return resolved
}

type NodeTransform = NonNullable<CompilerOptions['nodeTransforms']>[number]

// compileScript() does not expose warnings from the inline template compile
function withTemplateWarnings(
  templateOptions: Omit<SFCTemplateCompileOptions, 'source'>,
  descriptor: SFCDescriptor,
  warnings: TemplateWarning[],
): Omit<SFCTemplateCompileOptions, 'source'> {
  const collectWarnings: NodeTransform = (node, context) => {
    if (node !== context.root) return
    const source = context.root.source || descriptor.template!.content
    context.onWarn = ({ message, loc }) => {
      warnings.push({
        message,
        source,
        loc: loc && { ...loc, start: { ...loc.start }, end: { ...loc.end } },
      })
    }
  }
  return {
    ...templateOptions,
    compilerOptions: {
      ...templateOptions.compilerOptions,
      nodeTransforms: [
        collectWarnings,
        ...(templateOptions.compilerOptions?.nodeTransforms || []),
      ],
    },
  }
}

// If the script is js/ts and has no external src, it can be directly placed
// in the main module. Skip for build
export function canInlineMain(
  descriptor: SFCDescriptor,
  options: ResolvedOptions,
): boolean {
  if (descriptor.script?.src || descriptor.scriptSetup?.src) {
    return false
  }
  const lang = descriptor.script?.lang || descriptor.scriptSetup?.lang
  if (!lang || lang === 'js') {
    return true
  }
  if (lang === 'ts' && options.devServer) {
    return true
  }
  return false
}
