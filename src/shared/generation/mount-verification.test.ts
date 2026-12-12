import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { verifyFrameworkMount } from './mount-verification.ts'

describe('framework-native mount evidence', () => {
  it('accepts Vue script setup and kebab-case aliases but not unused imports or comments', () => {
    const mount = { screenId: 'home', component: 'Home', file: 'src/Home.vue', shell: 'src/App.vue', route: '/' }
    const files = new Map([
      [mount.file, '<script setup lang="ts">const title = "Home"</script><template><main>{{ title }}</main></template>'],
      [mount.shell, '<script setup>import LandingScreen from "./Home.vue"</script><template><landing-screen /></template>']
    ])
    assert.equal(verifyFrameworkMount('vue', mount, files), null)
    files.set(mount.shell, '<script>import LandingScreen from "./Home.vue"; export default {}</script><template><LandingScreen /></template>')
    assert.match(verifyFrameworkMount('vue', mount, files)!, /does not mount/)
    files.set(mount.shell, '<script>import LandingScreen from "./Home.vue"; export default { components: { LandingScreen } }</script><template><LandingScreen /></template>')
    assert.equal(verifyFrameworkMount('vue', mount, files), null)
    files.set(mount.shell, '<script>import LandingScreen from "./Home.vue"; export default { components: { Welcome: LandingScreen } }</script><template><LandingScreen /></template>')
    assert.notEqual(verifyFrameworkMount('vue', mount, files), null)
    files.set(mount.shell, '<script>import LandingScreen from "./Home.vue"; export default { components: { Welcome: LandingScreen } }</script><template><Welcome /></template>')
    assert.equal(verifyFrameworkMount('vue', mount, files), null)
    files.set(mount.shell, '<script setup>import LandingScreen from "./Home.vue"</script><template><!-- <landing-screen /> --><main /></template>')
    assert.match(verifyFrameworkMount('vue', mount, files)!, /does not mount/)
  })

  it('requires React import/render evidence from the declared file, not test exports', () => {
    const mount = { screenId: 'home', component: 'Home', file: 'src/Home.tsx', shell: 'src/App.tsx', route: '/' }
    const files = new Map([[mount.file, 'export default function Home() { return <main /> }'], [mount.shell, 'import Home from "./Home"; export default function App() { return <Home /> }']])
    assert.equal(verifyFrameworkMount('react', mount, files), null)
    files.set(mount.shell, 'import Home from "./Home"; export default function App() { return <main /> } // Home')
    assert.match(verifyFrameworkMount('react', mount, files)!, /does not mount/)
    files.set(mount.file, 'const Home = () => null')
    files.set('src/Home.test.tsx', 'export function Home() {}')
    assert.match(verifyFrameworkMount('react', mount, files)!, /declared screen source/)
  })

  it('accepts Next App Router groups/dynamic routes and requires default page exports and layout children', () => {
    const mount = { screenId: 'user', component: 'UserPage', file: 'app/(account)/users/[id]/page.tsx', shell: 'app/layout.tsx', route: '/users/:id' }
    const files = new Map([[mount.file, 'export default function UserPage() { return <main /> }'], [mount.shell, 'export default function Layout({ children }) { return <html><body>{children}</body></html> }']])
    assert.equal(verifyFrameworkMount('next', mount, files), null)
    assert.notEqual(verifyFrameworkMount('next', { ...mount, route: '/wrong' }, files), null)
    files.set(mount.shell, 'import UserPage from "./(account)/users/[id]/page"; export default function Layout({ children }) { return <><UserPage />{children}</> }')
    assert.notEqual(verifyFrameworkMount('next', { ...mount, route: '/wrong' }, files), null)
    files.set(mount.shell, 'export default function Layout() { return <html><body /></html> }')
    assert.notEqual(verifyFrameworkMount('next', mount, files), null)
  })

  it('accepts Angular standalone selector composition with external templates', () => {
    const mount = { screenId: 'home', component: 'Home', file: 'src/app/home.ts', shell: 'src/app/app.ts', route: '/' }
    const files = new Map([
      [mount.file, 'import { Component } from "@angular/core"; @Component({ selector: "app-home", template: "<main />" }) export class Home {}'],
      [mount.shell, 'import { Component } from "@angular/core"; import { Home } from "./home"; @Component({ imports: [Home], templateUrl: "./app.html" }) export class App {}'],
      ['src/app/app.html', '<app-home />']
    ])
    assert.equal(verifyFrameworkMount('angular', mount, files), null)
    files.set('src/app/app.html', '<!-- <app-home /> --><main />')
    assert.notEqual(verifyFrameworkMount('angular', mount, files), null)
  })

  it('accepts Angular configured routes but rejects unregistered and wrong routes', () => {
    const mount = { screenId: 'home', component: 'Home', file: 'src/app/home.ts', shell: 'src/app/app.ts', route: '/home' }
    const files = new Map([
      [mount.file, 'import { Component } from "@angular/core"; @Component({ selector: "app-home", template: "<main />" }) export class Home {}'],
      [mount.shell, 'import { Component } from "@angular/core"; import { RouterOutlet } from "@angular/router"; @Component({ imports: [RouterOutlet], template: "<router-outlet />" }) export class App {}'],
      ['src/app/app.routes.ts', 'import { Home } from "./home"; export const routes = [{path: "home", component: Home}]'],
      ['src/app/app.config.ts', 'import { provideRouter } from "@angular/router"; import { routes } from "./app.routes"; export const appConfig = { providers: [provideRouter(routes)] }'],
      ['src/main.ts', 'import { bootstrapApplication } from "@angular/platform-browser"; import { App } from "./app/app"; import { appConfig } from "./app/app.config"; bootstrapApplication(App, appConfig)']
    ])
    assert.equal(verifyFrameworkMount('angular', mount, files), null)
    assert.notEqual(verifyFrameworkMount('angular', { ...mount, route: '/other' }, files), null)
    files.set('src/app/app.routes.ts', 'export const routes = [{path: "home", loadComponent: () => import("./home").then(module => module.Home)}]')
    assert.equal(verifyFrameworkMount('angular', mount, files), null)
    files.set('src/app/app.routes.ts', 'export const routes = [{path: "home", loadComponent: () => import("./home").then(module => module.Other)}]')
    assert.notEqual(verifyFrameworkMount('angular', mount, files), null)
    files.set('src/app/app.routes.ts', 'export const routes = [{path: "home", loadComponent: () => import("./home").then(module => module.Home)}]')
    files.set('src/main.ts', 'import { bootstrapApplication } from "@angular/platform-browser"; import { App } from "./app/app"; bootstrapApplication(App)')
    assert.notEqual(verifyFrameworkMount('angular', mount, files), null)
    files.delete('src/app/app.config.ts')
    assert.notEqual(verifyFrameworkMount('angular', mount, files), null)
  })
})