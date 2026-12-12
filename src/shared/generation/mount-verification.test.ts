import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { verifyApplicationMounts } from './mount-verification.ts'
import type { PlanArchitecture } from './planning-tools.ts'

function verify(framework: string, files: Record<string, string>, file: string, shell: string, component = 'Screen', route = '/') {
  const architecture: PlanArchitecture = { shell, tree: Object.keys(files), mounts: [{ screenId: 'screen', component, file, shell, route }], howToWrite: 'Render screen.', section: '' }
  return verifyApplicationMounts(framework, architecture, [], async (name) => files[name] ?? null)
}

describe('native application mounts', () => {
  it('requires React import and rendering, not unused imports or comments', async () => {
    const files = { 'src/Screen.tsx': 'export const Screen = () => <div/>', 'src/App.tsx': "import {Screen as Home} from './Screen'; export default function App(){return <Home/>}" }
    assert.equal(await verify('react', files, 'src/Screen.tsx', 'src/App.tsx'), null)
    files['src/App.tsx'] = "import {Screen} from './Screen'; export default function App(){return <div/>} // <Screen/>"
    assert.match(await verify('react', files, 'src/Screen.tsx', 'src/App.tsx') ?? '', /does not import and render/)
  })

  it('accepts Vue script setup implicit exports and template aliases', async () => {
    const files = { 'src/Screen.vue': '<script setup lang="ts">const title = "Screen"</script><template><h1>{{title}}</h1></template>', 'src/App.vue': '<script setup lang="ts">import HomeScreen from "./Screen.vue"</script><template><home-screen /></template>' }
    assert.equal(await verify('vue', files, 'src/Screen.vue', 'src/App.vue'), null)
    files['src/App.vue'] = '<script setup lang="ts">import HomeScreen from "./Screen.vue"</script><template><div /></template>'
    assert.match(await verify('vue', files, 'src/Screen.vue', 'src/App.vue') ?? '', /does not render/)
  })

  it('requires normal Vue scripts to register their imported components', async () => {
    const files = { 'src/Screen.vue': '<template><h1>Screen</h1></template>', 'src/App.vue': '<script>import Screen from "./Screen.vue"; export default {components: {Screen}}</script><template><Screen /></template>' }
    assert.equal(await verify('vue', files, 'src/Screen.vue', 'src/App.vue'), null)
    files['src/App.vue'] = files['src/App.vue'].replace('components: {Screen}', '')
    assert.match(await verify('vue', files, 'src/Screen.vue', 'src/App.vue') ?? '', /does not register/)
  })

  it('validates Next App Router default pages, route groups and layout children', async () => {
    const files = { 'app/(public)/page.tsx': 'export default function Screen(){return <h1/>}', 'app/layout.tsx': 'export default function Layout({children}){return <html><body>{children}</body></html>}' }
    assert.equal(await verify('next', files, 'app/(public)/page.tsx', 'app/layout.tsx'), null)
    assert.match(await verify('next', files, 'app/(public)/page.tsx', 'app/layout.tsx', 'Screen', '/wrong') ?? '', /does not own route/)
    files['app/layout.tsx'] = 'export default function Layout({children}){return <html><body/></html>}'
    assert.match(await verify('next', files, 'app/(public)/page.tsx', 'app/layout.tsx') ?? '', /renders children/)
  })

  it('accepts Angular selector imports and checks actual bootstrap', async () => {
    const files = {
      'src/main.ts': "import {bootstrapApplication} from '@angular/platform-browser'; import {App} from './app/app.component'; bootstrapApplication(App)",
      'src/app/screen.component.ts': "import {Component} from '@angular/core'; @Component({selector:'app-screen', standalone:true, template:'<h1/>'}) export class Screen {}",
      'src/app/app.component.ts': "import {Component} from '@angular/core'; import {Screen} from './screen.component'; @Component({imports:[Screen], template:'<app-screen/>', standalone:true}) export class App {}"
    }
    assert.equal(await verify('angular', files, 'src/app/screen.component.ts', 'src/app/app.component.ts'), null)
    files['src/main.ts'] = files['src/main.ts'].replace('bootstrapApplication(App)', '// bootstrapApplication(App)')
    assert.match(await verify('angular', files, 'src/app/screen.component.ts', 'src/app/app.component.ts') ?? '', /must bootstrap/)
  })

  it('accepts configured Angular routes only with a connected provider and outlet', async () => {
    const files = {
      'src/main.ts': "import {bootstrapApplication} from '@angular/platform-browser'; import {App} from './app/app.component'; import {config} from './app/app.config'; bootstrapApplication(App, config)",
      'src/app/app.config.ts': "import {provideRouter} from '@angular/router'; import {routes} from './app.routes'; export const config = {providers:[provideRouter(routes)]}",
      'src/app/app.routes.ts': "import {Screen} from './screen.component'; export const routes = [{path:'', component:Screen}]",
      'src/app/screen.component.ts': "import {Component} from '@angular/core'; @Component({selector:'app-screen', template:'<h1/>', standalone:true}) export class Screen {}",
      'src/app/app.component.ts': "import {Component} from '@angular/core'; import {RouterOutlet} from '@angular/router'; @Component({imports:[RouterOutlet], template:'<router-outlet/>', standalone:true}) export class App {}"
    }
    assert.equal(await verify('angular', files, 'src/app/screen.component.ts', 'src/app/app.component.ts'), null)
    files['src/app/app.component.ts'] = files['src/app/app.component.ts'].replace('<router-outlet/>', '<div></div>')
    assert.match(await verify('angular', files, 'src/app/screen.component.ts', 'src/app/app.component.ts') ?? '', /RouterOutlet/)
  })
})