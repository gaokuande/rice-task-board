import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const port = 19701
const base = `http://localhost:${port}`
const dataDir = mkdtempSync(join(tmpdir(), 'rice-task-board-'))
const child = spawn(process.execPath, ['server.mjs'], {
  cwd: root,
  env: {
    ...process.env,
    PORT: String(port),
    BIND: '127.0.0.1',
    PUBLIC_ORIGIN: base,
    DATA_DIR: dataDir,
    SESSION_SECRET: 'e2e-secret',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
})
let logs = ''
child.stdout.on('data', (chunk) => { logs += chunk })
child.stderr.on('data', (chunk) => { logs += chunk })

async function waitReady() {
  for (let i = 0; i < 50; i += 1) {
    try {
      const response = await fetch(`${base}/healthz`)
      if (response.ok) return
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error(`Server did not start:\n${logs}`)
}

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

async function main() {
  await waitReady()
  let cookie = ''

  async function request(path, options = {}) {
    const response = await fetch(`${base}${path}`, {
      redirect: 'manual',
      ...options,
      headers: {
        origin: base,
        'content-type': 'application/json',
        ...(cookie ? { cookie } : {}),
        ...(options.headers || {}),
      },
    })
    const setCookie = response.headers.get('set-cookie')
    if (setCookie && setCookie.includes('sid=')) cookie = setCookie.split(';')[0]
    return response
  }

  const bootstrap = await (await request('/api/bootstrap')).json()
  assert(bootstrap.config.demoMode === true, 'Expected demo mode')
  assert(bootstrap.config.authProviders.xjdao === false, 'Unexpected xjdao provider')
  assert(bootstrap.config.authProviders.semi === false, 'Unexpected semi provider')
  assert(bootstrap.tasks.length === 6, 'Expected 6 tasks')
  assert(bootstrap.products.length === 4, 'Expected 4 products')

  const authStart = await request('/auth/start')
  assert(authStart.status === 303 && authStart.headers.get('location') === '/mock/login', 'Auth chooser failed')

  const login = await request('/mock/login', { method: 'POST', body: 'user=demo-user-a' })
  assert(login.status === 303 && cookie.startsWith('sid='), 'Mock login failed')

  const claimed = await request('/api/tasks/field-log/claim', { method: 'POST', body: '{}' })
  assert(claimed.status === 200, 'Task claim failed')

  const completed = await request('/api/tasks/field-log/complete', {
    method: 'POST',
    body: JSON.stringify({
      note: '记录了第一周的水位变化。',
      share: true,
      articleUrl: 'https://example.com/field-note',
      articleTitle: '稻田第一周观察',
    }),
  })
  assert(completed.status === 200, 'Task completion failed')

  const faucet = await (await request('/api/demo/faucet/claim', { method: 'POST', body: '{}' })).json()
  assert(faucet.balance === 10, 'Demo faucet failed')

  const orderResponse = await request('/api/orders', { method: 'POST', body: JSON.stringify({ sku: 'rice-taster' }) })
  const order = await orderResponse.json()
  assert(orderResponse.status === 201 && order.checkoutUrl, 'Order creation failed')

  const riceId = new URL(order.checkoutUrl).pathname.split('/').pop()
  const checkout = await request(`/mock/checkout/${riceId}`)
  const checkoutHtml = await checkout.text()
  assert(checkout.status === 200 && checkoutHtml.includes('确认付款'), 'Mock checkout page failed')

  const paid = await request(`/mock/checkout/${riceId}/confirm`, { method: 'POST', body: '' })
  assert(paid.status === 303, 'Mock payment failed')

  const returnUrl = new URL(paid.headers.get('location'), base)
  const returnPage = await request(returnUrl.pathname + returnUrl.search)
  const returnHtml = await returnPage.text()
  assert(returnPage.status === 200 && returnHtml.includes('付款成功'), 'Payment return failed')

  const again = await request(`/rice/return?rice_order_id=${riceId}`)
  assert(again.status === 200 && (await again.text()).includes('付款成功'), 'Idempotent return failed')

  const after = await (await request('/api/bootstrap')).json()
  assert(after.me.balance === 9, 'Balance was not deducted exactly once')
  assert(after.me.orders[0]?.status === 'succeeded', 'Order was not fulfilled')
  assert(after.me.posts.length === 1, 'Community square share was not recorded')
  assert(after.me.posts[0]?.article?.url === 'https://example.com/field-note', 'Article card was not recorded')

  console.log('PASS: bootstrap, login, claim, article share, faucet, order, payment return, idempotency')
}

main()
  .catch((error) => { console.error(error); process.exitCode = 1 })
  .finally(() => {
    child.kill('SIGTERM')
    setTimeout(() => rmSync(dataDir, { recursive: true, force: true }), 100)
  })
