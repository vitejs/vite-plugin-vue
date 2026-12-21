import fs from 'node:fs'
import type { ModuleNode, Plugin, ResolvedConfig, ViteDevServer } from 'vite'
import { createFilter, normalizePath } from 'vite'
import type {
  SFCBlock,
  SFCScriptCompileOptions,
  SFCStyleCompileOptions,
  SFCTemplateCompileOptions,
} from 'vue/compiler-sfc'
import type * as _compiler from 'vue/compiler-sfc'
import { computed, shallowRef } from 'vue'
import {
  exactRegex,
  makeIdFiltersToMatchWithQuery,
} from '@rolldown/pluginutils'
import { version } from '../package.json'
import { resolveCompiler } from './compiler'
import { parseVueRequest } from './utils/query'
import { assertFileLoadingAllowed } from './utils/fsServe'
import { resolveEnvironmentOptions } from './utils/environmentOptions'
import {
  type ExtendedSFCDescriptor,
  getDescriptor,
  getSrcDescriptor,
  getTempSrcDescriptor,
} from './utils/descriptorCache'
import {
  clearScriptCache,
  invalidateScript,
  resolveScriptBlock,
  typeDepToSFCMap,
} from './script'
import { transformMain } from './main'
import { handleHotUpdate, handleTypeDepChange } from './handleHotUpdate'
import { transformTemplateAsModule } from './template'
import { transformStyle } from './style'
import { EXPORT_HELPER_ID, helperCode } from './helper'

export { parseVueRequest } from './utils/query'
export type { VueQuery } from './utils/query'

export interface Options {
  include?: string | RegExp | (string | RegExp)[]
  exclude?: string | RegExp | (string | RegExp)[]

  /**
   * In Vite, this option follows Vite's config.
   */
  isProduction?: boolean

  // options to pass on to vue/compiler-sfc
  script?: Partial<
    Omit<
      SFCScriptCompileOptions,
      | 'id'
      | 'isProd'
      | 'inlineTemplate'
      | 'templateOptions'
      | 'sourceMap'
      | 'genDefaultAs'
      | 'customElement'
      | 'defineModel'
      | 'propsDestructure'
    >
  > & {
    /**
     * @deprecated defineModel is now a stable feature and always enabled if
     * using Vue 3.4 or above.
     */
    defineModel?: boolean
    /**
     * @deprecated moved to `features.propsDestructure`.
     */
    propsDestructure?: boolean
  }
  template?: Partial<
    Omit<
      SFCTemplateCompileOptions,
      | 'id'
      | 'source'
      | 'ast'
      | 'filename'
      | 'scoped'
      | 'slotted'
      | 'isProd'
      | 'inMap'
      | 'ssr'
      | 'ssrCssVars'
      | 'preprocessLang'
    >
  >
  style?: Partial<
    Omit<
      SFCStyleCompileOptions,
      | 'filename'
      | 'id'
      | 'isProd'
      | 'source'
      | 'scoped'
      | 'cssDevSourcemap'
      | 'postcssOptions'
      | 'map'
      | 'postcssPlugins'
      | 'preprocessCustomRequire'
      | 'preprocessLang'
      | 'preprocessOptions'
    >
  >

  /**
   * Use custom compiler-sfc instance. Can be used to force a specific version.
   */
  compiler?: typeof _compiler

  /**
   * Requires @vitejs/plugin-vue@^5.1.0
   */
  features?: {
    /**
     * Enable reactive destructure for `defineProps`.
     * - Available in Vue 3.4 and later.
     * - **default:** `false` in Vue 3.4 (**experimental**), `true` in Vue 3.5+
     */
    propsDestructure?: boolean
    /**
     * Transform Vue SFCs into custom elements.
     * - `true`: all `*.vue` imports are converted into custom elements
     * - `string | RegExp`: matched files are converted into custom elements
     * - **default:** /\.ce\.vue$/
     */
    customElement?: boolean | string | RegExp | (string | RegExp)[]
    /**
     * Force all <script setup> Vue SFC (`.vue`) files to compile in Vapor mode.
     * When enabled, this acts as a plugin-level fallback for SFCs without the
     * per-file `vapor` marker.
     * - Available in Vue 3.6 and later.
     * - **default:** `false`
     */
    vapor?: boolean
    /**
     * Set to `false` to disable Options API support and allow related code in
     * Vue core to be dropped via dead-code elimination in production builds,
     * resulting in smaller bundles.
     * - **default:** `true`
     */
    optionsAPI?: boolean
    /**
     * Set to `true` to enable devtools support in production builds.
     * Results in slightly larger bundles.
     * - **default:** `false`
     */
    prodDevtools?: boolean
    /**
     * Set to `true` to enable detailed information for hydration mismatch
     * errors in production builds. Results in slightly larger bundles.
     * - **default:** `false`
     */
    prodHydrationMismatchDetails?: boolean
    /**
     * Customize the component ID generation strategy.
     * - `'filepath'`: hash the file path (relative to the project root)
     * - `'filepath-source'`: hash the file path and the source code
     * - `function`: custom function that takes the file path, source code,
     *   whether in production mode, and the default hash function as arguments
     * - **default:** `'filepath'` in development, `'filepath-source'` in production
     */
    componentIdGenerator?:
      | 'filepath'
      | 'filepath-source'
      | ((
          filepath: string,
          source: string,
          isProduction: boolean | undefined,
          getHash: (text: string) => string,
        ) => string)
  }

  /**
   * @deprecated moved to `features.customElement`.
   */
  customElement?: boolean | string | RegExp | (string | RegExp)[]
}

export interface ResolvedOptions extends Omit<Options, 'include' | 'exclude'> {
  compiler: typeof _compiler
  root: string
  sourceMap: boolean
  cssDevSourcemap: boolean
  devServer?: ViteDevServer
  viteConfig?: ResolvedConfig
  devToolsEnabled?: boolean
}

export interface Api {
  get options(): ResolvedOptions
  set options(value: ResolvedOptions)

  get include(): string | RegExp | (string | RegExp)[] | undefined
  /** include cannot be updated after `options` hook is called */
  set include(value: string | RegExp | (string | RegExp)[] | undefined)
  get exclude(): string | RegExp | (string | RegExp)[] | undefined
  /** exclude cannot be updated after `options` hook is called */
  set exclude(value: string | RegExp | (string | RegExp)[] | undefined)

  version: string
}

export default function vuePlugin(rawOptions: Options = {}): Plugin<Api> {
  clearScriptCache()

  const options = shallowRef<ResolvedOptions>({
    isProduction: process.env.NODE_ENV === 'production',
    // Initialized in configResolved for Vite integrations during warmup (#474).
    // Standalone Rollup/Rolldown skip that hook and initialize it in buildStart.
    compiler: null as any,
    customElement: /\.ce\.vue$/,
    ...rawOptions,
    root: process.cwd(),
    sourceMap: true,
    cssDevSourcemap: false,
  })
  const include = shallowRef<Exclude<Options['include'], undefined>>(
    rawOptions.include ?? /\.vue$/,
  )
  const exclude = shallowRef<Options['exclude']>(rawOptions.exclude)
  let optionsHookIsCalled = false

  const filter = computed(() => createFilter(include.value, exclude.value))
  const customElementFilter = computed(() => {
    const customElement =
      options.value.features?.customElement ?? options.value.customElement
    return typeof customElement === 'boolean'
      ? () => customElement
      : createFilter(customElement)
  })

  let transformCachedModule = false

  const plugin: Plugin<Api> = {
    name: 'vite:vue',

    api: {
      get options() {
        return options.value
      },
      set options(value) {
        options.value = value
      },
      get include() {
        return include.value
      },
      set include(value) {
        if (optionsHookIsCalled) {
          throw new Error(
            'include cannot be updated after `options` hook is called',
          )
        }
        include.value = value
      },
      get exclude() {
        return exclude.value
      },
      set exclude(value) {
        if (optionsHookIsCalled) {
          throw new Error(
            'exclude cannot be updated after `options` hook is called',
          )
        }
        exclude.value = value
      },
      version,
    },

    handleHotUpdate(ctx) {
      ctx.server.ws.send({
        type: 'custom',
        event: 'file-changed',
        data: { file: normalizePath(ctx.file) },
      })

      if (options.value.compiler.invalidateTypeCache) {
        options.value.compiler.invalidateTypeCache(ctx.file)
      }

      let typeDepModules: ModuleNode[] | undefined
      const matchesFilter = filter.value(ctx.file)
      if (typeDepToSFCMap.has(ctx.file)) {
        typeDepModules = handleTypeDepChange(
          typeDepToSFCMap.get(ctx.file)!,
          ctx,
        )
        if (!matchesFilter) return typeDepModules
      }
      if (matchesFilter) {
        return handleHotUpdate(
          ctx,
          options.value,
          customElementFilter.value(ctx.file),
          typeDepModules,
        )
      }
    },

    watchChange(id) {
      // the dev server goes through handleHotUpdate instead
      if (options.value.devServer) return

      const { compiler } = options.value
      const file = normalizePath(id)
      if (compiler?.invalidateTypeCache) {
        compiler.invalidateTypeCache(file)
      }

      const sfcs = typeDepToSFCMap.get(file)
      if (!sfcs) return
      for (const sfc of sfcs) {
        invalidateScript(sfc)
      }
      if (compiler?.invalidateTypeCache) {
        // the other type deps of these SFCs may have cached types that were
        // resolved from the changed file, e.g. an interface extending from it
        for (const [dep, depSfcs] of typeDepToSFCMap) {
          if (dep !== file && [...depSfcs].some((sfc) => sfcs.has(sfc))) {
            compiler.invalidateTypeCache(dep)
          }
        }
      }
    },

    config(config) {
      const parseDefine = (v: unknown) => {
        try {
          return typeof v === 'string' ? JSON.parse(v) : v
        } catch {
          return v
        }
      }
      return {
        resolve: {
          dedupe: config.build?.ssr ? [] : ['vue'],
        },
        define: {
          __VUE_OPTIONS_API__:
            options.value.features?.optionsAPI ??
            parseDefine(config.define?.__VUE_OPTIONS_API__) ??
            true,
          __VUE_PROD_DEVTOOLS__:
            (options.value.features?.prodDevtools ||
              parseDefine(config.define?.__VUE_PROD_DEVTOOLS__)) ??
            false,
          __VUE_PROD_HYDRATION_MISMATCH_DETAILS__:
            (options.value.features?.prodHydrationMismatchDetails ||
              parseDefine(
                config.define?.__VUE_PROD_HYDRATION_MISMATCH_DETAILS__,
              )) ??
            false,
        },
        ssr: {
          // @ts-expect-error -- config.legacy.buildSsrCjsExternalHeuristics will be removed in Vite 5
          external: config.legacy?.buildSsrCjsExternalHeuristics
            ? ['vue', '@vue/server-renderer']
            : [],
        },
      }
    },

    configResolved(config) {
      const { compiler, ...rest } = options.value

      // `dev.sourcemap` exists in Vite 8.4+
      const devSourcemap = config.dev?.sourcemap
      const devSourcemapCss =
        typeof devSourcemap === 'object' ? devSourcemap.css : devSourcemap

      options.value = {
        compiler: compiler ?? resolveCompiler(config.root),
        ...rest,
        root: config.root,
        viteConfig: config,
        sourceMap: config.command === 'build' ? !!config.build.sourcemap : true,
        cssDevSourcemap: devSourcemapCss ?? config.css?.devSourcemap ?? false,
        isProduction: config.isProduction,
        devToolsEnabled: !!(
          options.value.features?.prodDevtools ||
          config.define!.__VUE_PROD_DEVTOOLS__ ||
          !config.isProduction
        ),
      }
      // #507 suppress warnings for non-recognized pseudo selectors from lightningcss
      const _warn = config.logger.warn
      config.logger.warn = (...args) => {
        const msg = args[0]
        if (
          /\[lightningcss\] '(?:deep|slotted|global)' is not recognized as a valid pseudo-/.test(
            msg,
          )
        ) {
          return
        }
        _warn(...args)
      }

      transformCachedModule =
        config.command === 'build' &&
        options.value.sourceMap &&
        config.build.watch != null
    },

    options() {
      type TransformObjectHook = Extract<
        typeof plugin.transform,
        { filter?: unknown }
      >
      optionsHookIsCalled = true
      ;(plugin.transform as TransformObjectHook).filter = {
        id: {
          include: [
            ...makeIdFiltersToMatchWithQuery(ensureArray(include.value)),
            /[?&]vue\b/,
          ],
          exclude: exclude.value,
        },
      }
    },

    shouldTransformCachedModule({ id }) {
      const envConfig = this.environment?.config
      const shouldTransform =
        envConfig?.command != null
          ? envConfig.command === 'build' &&
            !!envConfig.build?.sourcemap &&
            envConfig.build?.watch != null
          : transformCachedModule
      if (shouldTransform && parseVueRequest(id).query.vue) {
        return true
      }
      return false
    },

    configureServer(server) {
      options.value.devServer = server
    },

    buildStart() {
      const compiler = (options.value.compiler =
        options.value.compiler || resolveCompiler(options.value.root))
      if (compiler.invalidateTypeCache) {
        options.value.devServer?.watcher.on('unlink', (file) => {
          compiler.invalidateTypeCache(file)
        })
      }
    },

    resolveId: {
      filter: {
        id: [exactRegex(EXPORT_HELPER_ID), /[?&]vue\b/],
      },
      handler(id) {
        // component export helper
        if (id === EXPORT_HELPER_ID) {
          return id
        }
        // serve sub-part requests (*?vue) as virtual modules
        if (parseVueRequest(id).query.vue) {
          return id
        }
      },
    },

    load: {
      filter: {
        id: [exactRegex(EXPORT_HELPER_ID), /[?&]vue\b/],
      },
      handler(id, opt) {
        if (id === EXPORT_HELPER_ID) {
          return helperCode
        }

        const ssr = opt?.ssr === true

        const { filename, query } = parseVueRequest(id)

        // select corresponding block for sub-part virtual modules
        if (query.vue) {
          const envConfig = this.environment?.config
          const envOptions = resolveEnvironmentOptions(options.value, envConfig)
          if (query.src) {
            assertFileLoadingAllowed(envOptions, envConfig, filename)
            try {
              return fs.readFileSync(filename, 'utf-8')
            } catch (error) {
              const owner = getSrcDescriptor(filename, query)?.filename
              const suffix = owner ? ` imported by ${owner}` : ''
              throw this.error(
                `Failed to load ${query.type || 'block'} src "${filename}"${suffix}: ${error instanceof Error ? error.message : String(error)}`,
              )
            }
          }
          const descriptor = getDescriptor(filename, envOptions, envConfig)!
          let block: SFCBlock | null | undefined
          if (query.type === 'script') {
            // handle <script> + <script setup> merge via compileScript()
            block = resolveScriptBlock(
              descriptor,
              envOptions,
              ssr,
              customElementFilter.value(filename),
            )
          } else if (query.type === 'template') {
            block = descriptor.template!
          } else if (query.type === 'style') {
            block = descriptor.styles[query.index!]
          } else if (query.index != null) {
            block = descriptor.customBlocks[query.index]
          }
          if (block) {
            return {
              code: block.content,
              map: (envOptions.sourceMap ? block.map : undefined) as any,
            }
          }
        }
      },
    },

    transform: {
      // filter is set in options() hook
      handler(code, id, opt) {
        const ssr = opt?.ssr === true
        const { filename, query } = parseVueRequest(id)

        if (query.raw || query.url) {
          return
        }

        if (!filter.value(filename) && !query.vue) {
          return
        }

        const envConfig = this.environment?.config
        const envOptions = resolveEnvironmentOptions(options.value, envConfig)

        if (!query.vue) {
          // main request
          return transformMain(
            code,
            filename,
            envOptions,
            this,
            ssr,
            customElementFilter.value(filename),
          )
        } else {
          // sub block request
          const descriptor: ExtendedSFCDescriptor = query.src
            ? getSrcDescriptor(filename, query) ||
              getTempSrcDescriptor(filename, query)
            : getDescriptor(filename, envOptions, envConfig)!

          if (query.src) {
            this.addWatchFile(filename)
          }

          if (query.type === 'template') {
            return transformTemplateAsModule(
              code,
              filename,
              descriptor,
              envOptions,
              this,
              ssr,
              customElementFilter.value(filename),
            )
          } else if (query.type === 'style') {
            return transformStyle(
              code,
              descriptor,
              Number(query.index || 0),
              envOptions,
              this,
              filename,
            )
          }
        }
      },
    },
  }
  return plugin
}

function ensureArray<T>(value: T | T[]): T[] {
  return Array.isArray(value) ? value : [value]
}

// Compat for require
function vuePluginCjs(this: unknown, options: Options): Plugin<Api> {
  return vuePlugin.call(this, options)
}
Object.assign(vuePluginCjs, {
  default: vuePluginCjs,
  parseVueRequest,
})
export { vuePluginCjs as 'module.exports' }
