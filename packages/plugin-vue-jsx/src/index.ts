import crypto from 'node:crypto'
import path from 'node:path'
import { types } from '@babel/core'
import * as babel from '@babel/core'
import jsx from '@vue/babel-plugin-jsx'
import { createFilter, normalizePath } from 'vite'
import type { ComponentOptions } from 'vue'
import type { Plugin } from 'vite'
import {
  exactRegex,
  makeIdFiltersToMatchWithQuery,
} from '@rolldown/pluginutils'
import type { Options } from './types'
import { resolveSourceMap } from './sourcemap'

export type * from './types'

const ssrRegisterHelperId = '/__vue-jsx-ssr-register-helper'
const ssrRegisterHelperCode =
  `import { useSSRContext } from "vue"\n` +
  // the const here is just to work around the Bun bug where
  // Function.toString() isn't working as intended
  // https://github.com/oven-sh/bun/issues/9543
  `export const ssrRegisterHelper = ${ssrRegisterHelper.toString()}`

/**
 * This function is serialized with toString() and evaluated as a virtual
 * module during SSR
 */
function ssrRegisterHelper(comp: ComponentOptions, filename: string) {
  const setup = comp.setup
  comp.setup = (props, ctx) => {
    // @ts-expect-error -- ssrContext is not typed
    const ssrContext = useSSRContext()
    ;(ssrContext.modules || (ssrContext.modules = new Set())).add(filename)
    if (setup) {
      return setup(props, ctx)
    }
  }
}

function vueJsxPlugin(options: Options = {}): Plugin {
  let root = ''
  let needHmr = false
  let needSourceMap = true

  const {
    include = /\.[jt]sx$/,
    exclude,
    babelPlugins = [],
    defineComponentName = ['defineComponent'],
    tsPluginOptions = {},
    tsTransform,
    autoWrapDefaultSlot,
    ...babelPluginOptions
  } = options
  const filter = createFilter(include, exclude)
  let tsPluginPromise: Promise<babel.ConfigItem> | undefined
  const resolveTsPlugin = () => {
    tsPluginPromise ??=
      tsTransform === 'built-in'
        ? // @ts-expect-error missing type
          import('@babel/plugin-syntax-typescript').then((r) =>
            babel.createConfigItem([r.default, { isTSX: true }], {
              type: 'plugin',
            })!,
          )
        : // @ts-expect-error missing type
          import('@babel/plugin-transform-typescript').then((r) =>
            babel.createConfigItem(
              [
                r.default,
                { ...tsPluginOptions, isTSX: true, allowExtensions: true },
              ],
              { type: 'plugin' },
            )!,
          )
    return tsPluginPromise
  }

  return {
    name: 'vite:vue-jsx',

    config(config) {
      const parseDefine = (v: unknown) => {
        try {
          return typeof v === 'string' ? JSON.parse(v) : v
        } catch {
          return v
        }
      }
      const isRolldownVite = this && 'rolldownVersion' in this.meta
      const esbuildKey = (isRolldownVite ? 'oxc' : 'esbuild') as 'esbuild'
      return {
        // only apply esbuild to ts files
        // since we are handling jsx and tsx now
        [esbuildKey]:
          tsTransform === 'built-in'
            ? {
                // For 'built-in' we still need esbuild to transform ts syntax for `.tsx` files.
                // So we add `.jsx` extension to `exclude` and keep original `include`.
                // https://github.com/vitejs/vite/blob/v6.3.5/packages/vite/src/node/plugins/esbuild.ts#L246
                exclude: /\.jsx?$/,
              }
            : {
                include: /\.ts$/,
              },
        define: {
          __VUE_OPTIONS_API__:
            parseDefine(config.define?.__VUE_OPTIONS_API__) ?? true,
          __VUE_PROD_DEVTOOLS__:
            parseDefine(config.define?.__VUE_PROD_DEVTOOLS__) ?? false,
          __VUE_PROD_HYDRATION_MISMATCH_DETAILS__:
            parseDefine(
              config.define?.__VUE_PROD_HYDRATION_MISMATCH_DETAILS__,
            ) ?? false,
        },
        optimizeDeps: isRolldownVite
          ? {
              rolldownOptions: { transform: { jsx: 'preserve' } },
            }
          : {},
      }
    },

    configResolved(config) {
      needHmr = config.command === 'serve' && !config.isProduction
      needSourceMap = config.command === 'serve' || !!config.build.sourcemap
      root = config.root
    },

    resolveId: {
      filter: { id: exactRegex(ssrRegisterHelperId) },
      handler(id) {
        if (id === ssrRegisterHelperId) {
          return id
        }
      },
    },

    load: {
      filter: { id: exactRegex(ssrRegisterHelperId) },
      handler(id) {
        if (id === ssrRegisterHelperId) {
          return ssrRegisterHelperCode
        }
      },
    },

    transform: {
      // Use 'pre' stage for 'built-in'
      // to run jsx transformation before esbuild transformation.
      order: tsTransform === 'built-in' ? 'pre' : undefined,
      filter: {
        id: {
          include: include ? makeIdFiltersToMatchWithQuery(include) : undefined,
          exclude: exclude ? makeIdFiltersToMatchWithQuery(exclude) : undefined,
        },
      },
      async handler(code, id, opt) {
        const ssr = opt?.ssr === true
        const [filepath] = id.split('?')

        // use id for script blocks in Vue SFCs (e.g. `App.vue?vue&type=script&lang.jsx`)
        // use filepath for plain jsx files (e.g. App.jsx)
        if (filter(id) || filter(filepath)) {
          const plugins = [[jsx, babelPluginOptions], ...babelPlugins]
          if (autoWrapDefaultSlot) {
            plugins.unshift(createAutoWrapDefaultSlotPlugin())
          }
          if (id.endsWith('.tsx') || filepath.endsWith('.tsx')) {
            plugins.push(await resolveTsPlugin())
          }

          if (!ssr && !needHmr) {
            plugins.push(() => {
              return {
                visitor: {
                  CallExpression: {
                    enter(_path: babel.NodePath<types.CallExpression>) {
                      if (
                        isDefineComponentCall(_path.node, defineComponentName)
                      ) {
                        const callee = _path.node.callee as types.Identifier
                        callee.name = `/* @__PURE__ */ ${callee.name}`
                      }
                    },
                  },
                },
              }
            })
          } else {
            plugins.push(() => {
              return {
                visitor: {
                  ExportDefaultDeclaration: {
                    enter(
                      _path: babel.NodePath<types.ExportDefaultDeclaration>,
                    ) {
                      const unwrappedDeclaration = unwrapTypeAssertion(
                        _path.node.declaration,
                      )
                      if (
                        isDefineComponentCall(
                          unwrappedDeclaration,
                          defineComponentName,
                        )
                      ) {
                        const declaration =
                          unwrappedDeclaration as types.CallExpression
                        const nodesPath = _path.replaceWithMultiple([
                          // const __default__ = defineComponent(...)
                          types.variableDeclaration('const', [
                            types.variableDeclarator(
                              types.identifier('__default__'),
                              types.callExpression(
                                declaration.callee,
                                declaration.arguments,
                              ),
                            ),
                          ]),
                          // export default __default__
                          types.exportDefaultDeclaration(
                            types.identifier('__default__'),
                          ),
                        ])
                        _path.scope.registerDeclaration(nodesPath[0])
                      }
                    },
                  },
                },
              }
            })
          }

          const result = babel.transformSync(code, {
            babelrc: false,
            ast: true,
            plugins,
            sourceMaps: resolveSourceMap(
              needSourceMap,
              this.environment?.config,
            ),
            sourceFileName: id,
            configFile: false,
          })!

          if (!ssr && !needHmr) {
            if (!result.code) return
            return {
              code: result.code,
              map: result.map,
            }
          }

          interface HotComponent {
            local: string
            exported: string
            id: string
          }

          // check for hmr injection
          const declaredComponents = new Set<string>()
          const hotComponents: HotComponent[] = []

          // collect the declarations first, an export specifier can come
          // before the declaration it refers to
          for (const node of result.ast!.program.body) {
            if (node.type === 'VariableDeclaration') {
              const names = parseComponentDecls(node, defineComponentName)
              for (const name of names) {
                declaredComponents.add(name)
              }
            }
          }

          for (const node of result.ast!.program.body) {
            if (node.type === 'ExportNamedDeclaration') {
              if (
                node.declaration &&
                node.declaration.type === 'VariableDeclaration'
              ) {
                hotComponents.push(
                  ...parseComponentDecls(
                    node.declaration,
                    defineComponentName,
                  ).map((name) => ({
                    local: name,
                    exported: name,
                    id: getHash(id + name),
                  })),
                )
              } else if (node.specifiers.length) {
                for (const spec of node.specifiers) {
                  if (
                    spec.type === 'ExportSpecifier' &&
                    spec.exported.type === 'Identifier'
                  ) {
                    if (declaredComponents.has(spec.local.name)) {
                      hotComponents.push({
                        local: spec.local.name,
                        exported: spec.exported.name,
                        id: getHash(id + spec.exported.name),
                      })
                    }
                  }
                }
              }
            }

            if (node.type === 'ExportDefaultDeclaration') {
              if (node.declaration.type === 'Identifier') {
                const _name = node.declaration.name
                if (declaredComponents.has(_name)) {
                  hotComponents.push({
                    local: _name,
                    exported: 'default',
                    id: getHash(id + 'default'),
                  })
                }
              } else if (
                isDefineComponentCall(
                  unwrapTypeAssertion(node.declaration),
                  defineComponentName,
                )
              ) {
                hotComponents.push({
                  local: '__default__',
                  exported: 'default',
                  id: getHash(id + 'default'),
                })
              }
            }
          }

          if (hotComponents.length) {
            if (needHmr && !ssr && !id.includes('?vue&type=script')) {
              let code = result.code
              let callbackCode = ``
              for (const { local, exported, id } of hotComponents) {
                code +=
                  `\n${local}.__hmrId = "${id}"` +
                  `\n__VUE_HMR_RUNTIME__.createRecord("${id}", ${local})`
                callbackCode += `\n__VUE_HMR_RUNTIME__.reload("${id}", __${exported})`
              }

              const newCompNames = hotComponents
                .map((c) => `${c.exported}: __${c.exported}`)
                .join(',')

              code += `\nimport.meta.hot.accept(({${newCompNames}}) => {${callbackCode}\n})`
              result.code = code
            }

            if (ssr) {
              const normalizedId = normalizePath(path.relative(root, id))
              let ssrInjectCode =
                `\nimport { ssrRegisterHelper } from "${ssrRegisterHelperId}"` +
                `\nconst __moduleId = ${JSON.stringify(normalizedId)}`
              for (const { local } of hotComponents) {
                ssrInjectCode += `\nssrRegisterHelper(${local}, __moduleId)`
              }
              result.code += ssrInjectCode
            }
          }

          if (!result.code) return
          return {
            code: result.code,
            map: result.map,
          }
        }
      },
    },
  }
}

function parseComponentDecls(
  node: types.VariableDeclaration,
  fnNames: string[],
) {
  const names = []
  for (const decl of node.declarations) {
    if (
      decl.id.type === 'Identifier' &&
      isDefineComponentCall(unwrapTypeAssertion(decl.init), fnNames)
    ) {
      names.push(decl.id.name)
    }
  }
  return names
}

function isDefineComponentCall(
  node: types.Node | null | undefined,
  names: string[],
) {
  return (
    node &&
    node.type === 'CallExpression' &&
    node.callee.type === 'Identifier' &&
    names.includes(node.callee.name)
  )
}

function unwrapTypeAssertion(node: types.Node): types.Node
function unwrapTypeAssertion(
  node: types.Node | null | undefined,
): types.Node | null | undefined
function unwrapTypeAssertion(
  node: types.Node | null | undefined,
): types.Node | null | undefined {
  if (!node) return node
  let current = node
  while (
    current.type === 'TSAsExpression' ||
    current.type === 'TSSatisfiesExpression' ||
    current.type === 'TSTypeAssertion'
  ) {
    current = current.expression
  }
  return current
}

function getHash(text: string) {
  return crypto.hash('sha256', text, 'hex').substring(0, 8)
}

function createAutoWrapDefaultSlotPlugin(): babel.PluginObj {
  return {
    visitor: {
      JSXElement(path) {
        const { openingElement, children } = path.node
        if (children.length === 0) return

        // Skip if already has v-slots or v-slot
        const hasVSlots = openingElement.attributes.some(
          (attr) =>
            attr.type === 'JSXAttribute' &&
            (attr.name.name === 'v-slots' || attr.name.name === 'v-slot'),
        )
        if (hasVSlots) return

        const nameNode = openingElement.name
        let isComponent = false
        if (nameNode.type === 'JSXIdentifier') {
          if (/^[A-Z]/.test(nameNode.name)) {
            isComponent = true
          }
        } else if (nameNode.type === 'JSXMemberExpression') {
          isComponent = true
        } else if (nameNode.type === 'JSXNamespacedName') {
          isComponent = true
        }

        if (isComponent) {
          // Wrap children in a v-slots attribute
          const slotValue = types.jsxExpressionContainer(
            types.objectExpression([
              types.objectProperty(
                types.identifier('default'),
                types.arrowFunctionExpression(
                  [],
                  children.length === 1 && children[0].type === 'JSXElement'
                    ? children[0]
                    : types.jsxFragment(
                        types.jsxOpeningFragment(),
                        types.jsxClosingFragment(),
                        children,
                      ),
                ),
              ),
            ]),
          )

          openingElement.attributes.push(
            types.jsxAttribute(types.jsxIdentifier('v-slots'), slotValue),
          )
          path.node.children = []
        }
      },
    },
  }
}

export default vueJsxPlugin

// Compat for require
function vueJsxPluginCjs(this: unknown, options: Options): Plugin {
  return vueJsxPlugin.call(this, options)
}
Object.assign(vueJsxPluginCjs, {
  default: vueJsxPluginCjs,
})
export { vueJsxPluginCjs as 'module.exports' }
