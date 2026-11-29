import { randomBytes } from 'node:crypto'
import { resolve } from 'node:path'

const env = process.env
const port = Number(env.PORT || 19600)
const bind = env.BIND || '0.0.0.0'
const publicOrigin = env.PUBLIC_ORIGIN || `http://localhost:${port}`
const demoMode = !(env.XJDAO_CLIENT_ID && env.XJDAO_CLIENT_SECRET)

function origin(value, fallback) {
  const url = new URL(value || fallback)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error(`Invalid origin: ${value}`)
  }
  if (!demoMode && url.protocol !== 'https:') throw new Error(`Production URLs must use HTTPS: ${value}`)
  return url.origin
}

const xjdaoFrontend = origin(env.XJDAO_FRONTEND_ORIGIN || 'https://xjdao.net', 'https://xjdao.net')
const xjdaoApi = origin(env.XJDAO_API_ORIGIN || 'https://xjdao.net', 'https://xjdao.net')
const riceApi = origin(env.RICE_API_BASE_URL || 'https://xjdao.net', 'https://xjdao.net')
const riceCheckout = origin(env.RICE_CHECKOUT_ORIGIN || 'https://xjdao.net', 'https://xjdao.net')

const scope = env.XJDAO_SCOPE || 'identity profile posts:write'
const divisor = Math.max(1, Number(env.RICE_PRICE_DIVISOR || 100) || 100)

export const config = {
  port,
  bind,
  publicOrigin: origin(publicOrigin, `http://localhost:${port}`),
  dataDir: resolve(env.DATA_DIR || './data'),
  sessionSecret: env.SESSION_SECRET || randomBytes(32).toString('hex'),
  demoMode,
  xjdao: {
    frontend: xjdaoFrontend,
    api: xjdaoApi,
    clientId: env.XJDAO_CLIENT_ID || '',
    clientSecret: env.XJDAO_CLIENT_SECRET || '',
    redirectUri: env.XJDAO_REDIRECT_URI || `${origin(publicOrigin, `http://localhost:${port}`)}/auth/xjdao/callback`,
    scope,
  },
  rice: {
    api: riceApi,
    checkout: riceCheckout,
    key: env.RICE_PAYMENT_KEY || '',
    pointId: env.RICE_POINT_ID || (demoMode ? '3mzxroabg7i5s' : ''),
    payeeId: env.RICE_PAYEE_ACCOUNT_ID || '',
    label: env.RICE_POINT_LABEL || (demoMode ? 'DEMO' : '稻米'),
    divisor,
    returnUrl: env.MERCHANT_RETURN_URL || `${origin(publicOrigin, `http://localhost:${port}`)}/rice/return`,
  },
  faucetUrl: env.FAUCET_CLAIM_URL ?? (demoMode ? 'https://point-demo.xjdao.net/faucet' : ''),
  sessionTtl: 1000 * 60 * 60 * 6,
  appName: '稻米任务公告栏',
}

export const cookiePrefix = config.publicOrigin.startsWith('https:') ? '__Host-' : ''
export const allowedOrigins = new Set([config.publicOrigin, `http://localhost:${port}`, `http://127.0.0.1:${port}`])
