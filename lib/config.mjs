import { randomBytes } from 'node:crypto'
import { resolve } from 'node:path'

const env = process.env
const port = Number(env.PORT || 19600)
const bind = env.BIND || '0.0.0.0'
const publicOrigin = env.PUBLIC_ORIGIN || `http://localhost:${port}`
const hasXjdao = Boolean(env.XJDAO_CLIENT_ID && env.XJDAO_CLIENT_SECRET)
const hasSemi = Boolean(env.SEMI_CLIENT_ID && env.SEMI_CLIENT_SECRET)
const demoMode = !hasXjdao && !hasSemi

function origin(value, fallback) {
  const url = new URL(value || fallback)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error(`Invalid origin: ${value}`)
  }
  if (!demoMode && url.protocol !== 'https:') throw new Error(`Production URLs must use HTTPS: ${value}`)
  return url.origin
}

const siteOrigin = origin(publicOrigin, `http://localhost:${port}`)
const xjdaoFrontend = origin(env.XJDAO_FRONTEND_ORIGIN || 'https://xjdao.net', 'https://xjdao.net')
const xjdaoApi = origin(env.XJDAO_API_ORIGIN || 'https://xjdao.net', 'https://xjdao.net')
const semiFrontend = origin(env.SEMI_FRONTEND_URL || 'https://www.semi.im', 'https://www.semi.im')
const semiIssuer = origin(env.SEMI_ISSUER || 'https://api.semi.im', 'https://api.semi.im')
const riceApi = origin(env.RICE_API_BASE_URL || 'https://xjdao.net', 'https://xjdao.net')
const riceCheckout = origin(env.RICE_CHECKOUT_ORIGIN || 'https://xjdao.net', 'https://xjdao.net')
const faucetApi = origin(env.FAUCET_API_BASE_URL || env.RICE_API_BASE_URL || 'https://xjdao.net', 'https://xjdao.net')

const scope = env.XJDAO_SCOPE || 'identity profile posts:write'
const divisor = Math.max(1, Number(env.RICE_PRICE_DIVISOR || 100) || 100)

export const config = {
  port,
  bind,
  publicOrigin: siteOrigin,
  dataDir: resolve(env.DATA_DIR || './data'),
  sessionSecret: env.SESSION_SECRET || randomBytes(32).toString('hex'),
  demoMode,
  xjdao: {
    enabled: hasXjdao,
    frontend: xjdaoFrontend,
    api: xjdaoApi,
    clientId: env.XJDAO_CLIENT_ID || '',
    clientSecret: env.XJDAO_CLIENT_SECRET || '',
    redirectUri: env.XJDAO_REDIRECT_URI || `${siteOrigin}/auth/xjdao/callback`,
    scope,
  },
  semi: {
    enabled: hasSemi,
    frontend: semiFrontend,
    issuer: semiIssuer,
    clientId: env.SEMI_CLIENT_ID || '',
    clientSecret: env.SEMI_CLIENT_SECRET || '',
    redirectUri: env.SEMI_REDIRECT_URI || `${siteOrigin}/auth/semi/callback`,
    scope: env.SEMI_SCOPE || 'openid profile',
  },
  rice: {
    api: riceApi,
    checkout: riceCheckout,
    key: env.RICE_PAYMENT_KEY || '',
    pointId: env.RICE_POINT_ID || (demoMode ? '3mzxroabg7i5s' : ''),
    payeeId: env.RICE_PAYEE_ACCOUNT_ID || '',
    label: env.RICE_POINT_LABEL || '稻米',
    divisor,
    returnUrl: env.MERCHANT_RETURN_URL || `${siteOrigin}/rice/return`,
  },
  faucet: {
    api: faucetApi,
    appId: env.FAUCET_APP_ID || '',
    appKey: env.FAUCET_APP_KEY || '',
    claimUrl: env.FAUCET_CLAIM_URL ?? (demoMode ? 'https://point-demo.xjdao.net/faucet' : ''),
    enabled: Boolean(env.FAUCET_APP_ID && env.FAUCET_APP_KEY),
  },
  sessionTtl: 1000 * 60 * 60 * 6,
  appName: '稻米任务公告栏',
}

export const cookiePrefix = config.publicOrigin.startsWith('https:') ? '__Host-' : ''
export const allowedOrigins = new Set([config.publicOrigin, `http://localhost:${port}`, `http://127.0.0.1:${port}`])
