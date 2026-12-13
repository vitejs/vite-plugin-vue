import { createApp } from 'vue'
import { Named, NamedSpec, default as Default } from './Comps'
import { default as TsxDefault } from './Comp'
import OtherExt from './OtherExt.tesx'
import JsxScript from './Script.vue'
import JsxSrcImport from './SrcImport.vue'
import JsxSetupSyntax from './setup-syntax-jsx.vue'
// eslint-disable-next-line
import JsxWithQuery from './Query.jsx?query=true'
import TsImport from './TsImport.vue'
import ExportDefault from './ExportDefault'
import ExportDefaultAs from './ExportDefaultAs'
import { ExportBeforeDeclaration } from './ExportBeforeDeclaration'

function App() {
  return (
    <>
      <Named />
      <NamedSpec />
      <Default />
      <TsxDefault />
      <OtherExt />
      <JsxScript />
      <JsxSrcImport />
      <JsxSetupSyntax />
      <JsxWithQuery />
      <TsImport />
      <ExportDefault />
      <ExportDefaultAs />
      <ExportBeforeDeclaration />
    </>
  )
}

createApp(App).mount('#app')

// Expose __file values so e2e tests can assert they are set in dev mode
window.__jsxFileNamed = Named.__file
window.__jsxFileTsx = TsxDefault.__file
window.__jsxFileDefault = Default.__file
