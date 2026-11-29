const state = { data: null, activeTask: null, category: '全部' }
const $ = (selector) => document.querySelector(selector)
const $$ = (selector) => Array.from(document.querySelectorAll(selector))
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch])

const art = {
  'rice-taster': `<svg viewBox="0 0 80 80" fill="none"><path d="M40 66V26" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"/><path d="M40 34c-10-2-15-9-15-17 10 0 15 7 15 17Zm0 0c10-2 15-9 15-17-10 0-15 7-15 17Zm0 12c-10-2-15-9-15-17 10 0 15 7 15 17Zm0 0c10-2 15-9 15-17-10 0-15 7-15 17Z" fill="currentColor" opacity=".8"/><path d="M28 68h24" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"/></svg>`,
  'csa-month': `<svg viewBox="0 0 80 80" fill="none"><rect x="16" y="28" width="48" height="36" rx="6" stroke="currentColor" stroke-width="2.5"/><path d="M27 28c0-8 5-13 13-13s13 5 13 13" stroke="currentColor" stroke-width="2.5"/><path d="M26 47h28M26 55h18" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"/></svg>`,
  'market-bag': `<svg viewBox="0 0 80 80" fill="none"><path d="M22 32h36l4 34H18l4-34Z" stroke="currentColor" stroke-width="2.5" stroke-linejoin="round"/><path d="M30 34c0-8 4-13 10-13s10 5 10 13" stroke="currentColor" stroke-width="2.5"/></svg>`,
  'gift-box': `<svg viewBox="0 0 80 80" fill="none"><rect x="18" y="33" width="44" height="32" rx="4" stroke="currentColor" stroke-width="2.5"/><path d="M18 43h44M40 33v32" stroke="currentColor" stroke-width="2.5"/><path d="M40 33c-9 0-14-4-14-9 0-4 6-6 14 9Zm0 0c9 0 14-4 14-9 0-4-6-6-14 9Z" stroke="currentColor" stroke-width="2.5"/></svg>`,
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    ...options,
  })
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(data.error || `请求失败（${response.status}）`)
  return data
}

function toast(message) {
  const node = $('#toast')
  node.textContent = message
  node.classList.add('show')
  clearTimeout(toast.timer)
  toast.timer = setTimeout(() => node.classList.remove('show'), 2600)
}

function load() {
  return api('/api/bootstrap').then((data) => {
    state.data = data
    renderAll()
  }).catch((error) => toast(error.message))
}

function renderAll() {
  renderHeader()
  renderStats()
  renderFilters()
  renderTasks()
  renderProducts()
  renderMine()
}

function renderHeader() {
  const { config, me } = state.data
  const badge = $('#modeBadge')
  badge.textContent = '注册'
  badge.classList.toggle('badge-live', !config.demoMode)
  $('#authButton').textContent = me.user ? `${me.user.name} · 退出` : '登录'
  $('#balanceLabel').textContent = `我的 ${config.pointLabel} 余额`
  $('#balanceValue').textContent = me.user ? (config.demoMode ? `${me.balance ?? 0}` : '以钱包为准') : '--'
  const faucet = $('#faucetButton')
  faucet.hidden = !(config.faucetUrl || config.faucetConfigured)
  faucet.textContent = config.demoMode ? '领取 10' : '去领取'
}

function renderStats() {
  const { tasks } = state.data
  $('#statTasks').textContent = tasks.length
  $('#statReward').textContent = tasks.reduce((sum, task) => sum + task.reward, 0)
  $('#taskCount').textContent = `${tasks.length} 条公告`
  $('#todayLabel').textContent = new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric', weekday: 'short' }).format(new Date())
}

function renderFilters() {
  const categories = ['全部', ...new Set(state.data.tasks.map((task) => task.category))]
  $('#taskFilters').innerHTML = categories.map((name) =>
    `<button class="filter-chip ${state.category === name ? 'active' : ''}" type="button" data-category="${esc(name)}">${esc(name)}</button>`
  ).join('')
}

function renderTasks() {
  const { tasks, me } = state.data
  const pointLabel = state.data.config.pointLabel
  const visible = state.category === '全部' ? tasks : tasks.filter((task) => task.category === state.category)
  $('#taskGrid').innerHTML = visible.map((task) => {
    const claim = me.claims[task.id]
    const warm = ['乡村文旅', '低碳生活'].includes(task.category)
    let action = '<button class="btn btn-primary" type="button" data-action="claim" data-id="' + esc(task.id) + '">领取任务</button>'
    if (!me.user) action = '<button class="btn btn-outline" type="button" data-action="login">登录后领取</button>'
    else if (claim?.status === 'claimed') action = '<button class="btn btn-primary" type="button" data-action="complete" data-id="' + esc(task.id) + '">完成任务</button>'
    else if (claim?.status === 'completed') action = '<span class="status-done">已完成</span>'
    const progress = claim?.status === 'claimed'
      ? '<div class="task-progress"><span>进行中</span><span class="track"><i style="width:45%"></i></span><span>待提交小结</span></div>'
      : ''
    return `<article class="card">
      <div class="card-top"><span class="tag ${warm ? 'warm' : ''}">${esc(task.category)}</span><span class="reward">+${task.reward} ${esc(pointLabel)}</span></div>
      <h3>${esc(task.title)}</h3>
      <div class="meta"><span>${esc(task.village)}</span><span>截止 ${esc(task.deadline)}</span></div>
      <p class="desc">${esc(task.description)}</p>
      <ol class="steps">${task.steps.map((step) => `<li>${esc(step)}</li>`).join('')}</ol>
      ${progress}
      <div class="card-foot"><span class="issuer"><span class="issuer-avatar">${esc(task.issuer.slice(0, 1))}</span><small>发布：${esc(task.issuer)}</small></span>${action}</div>
    </article>`
  }).join('') || '<div class="mine-empty">这个分类暂时没有任务。</div>'
}

function renderProducts() {
  const { products, config } = state.data
  $('#productGrid').innerHTML = products.map((product) => `<article class="card">
    <div class="product-art ${['market-bag', 'gift-box'].includes(product.sku) ? 'amber' : ''}">${art[product.sku] || art['rice-taster']}</div>
    <div class="card-top"><span class="tag">${esc(product.tag)}</span><span class="reward">现货</span></div>
    <h3 class="product-name">${esc(product.name)}</h3>
    <p class="product-sub">${esc(product.subtitle)}</p>
    <p class="product-detail">${esc(product.detail)}</p>
    <div class="price">${product.displayPrice}<small>${esc(config.pointLabel)}</small></div>
    <div class="buy-row"><small style="color:var(--muted)">示例价 ${product.price} 稻米</small><button class="btn btn-primary" type="button" data-action="buy" data-id="${esc(product.sku)}">立即购买</button></div>
  </article>`).join('')
}

const statusLabel = { pending: '待付款', succeeded: '已付款', expired: '已过期', canceled: '已取消' }

function renderMine() {
  const { me } = state.data
  const mineTasks = $('#myTasks')
  const mineOrders = $('#myOrders')
  const minePosts = $('#myPosts')

  if (!me.user) {
    const empty = '<div class="mine-empty">登录后查看你的任务、订单与分享记录。</div>'
    mineTasks.innerHTML = empty
    mineOrders.innerHTML = empty
    minePosts.innerHTML = empty
    return
  }

  const taskEntries = Object.entries(me.claims)
  mineTasks.innerHTML = taskEntries.length
    ? taskEntries.map(([id, claim]) => {
        const task = state.data.tasks.find((item) => item.id === id)
        return `<div class="mine-item top"><div><strong>${esc(task?.title || id)}</strong><p>${esc(claim.note || '已领取，等待完成')}</p></div><span class="mini-status ${claim.status === 'completed' ? '' : 'warn'}">${claim.status === 'completed' ? '已完成' : '进行中'}</span></div>`
      }).join('')
    : '<div class="mine-empty">还没有领取任务，去公告栏看看吧。</div>'

  mineOrders.innerHTML = me.orders.length
    ? me.orders.map((order) => `<div class="mine-item top"><div><strong>${esc(order.name)}</strong><p>${order.amount} ${esc(state.data.config.pointLabel)} · ${order.transactionTail ? `交易尾号 ${esc(order.transactionTail)}` : '暂无交易号'}</p></div><span class="mini-status ${order.status === 'succeeded' ? '' : 'warn'}">${statusLabel[order.status] || esc(order.status)}</span></div>`).join('')
    : '<div class="mine-empty">还没有购买记录。</div>'

  minePosts.innerHTML = me.posts.length
    ? me.posts.map((post) => `<div class="mine-item"><strong>${esc(post.text.split('\n')[0])}</strong><p>${esc(post.text)}</p>${post.article?.url ? `<p class="post-article">文章：${esc(post.article.title || post.article.url)}</p>` : ''}<a href="${esc(post.postUrl)}" target="_blank" rel="noreferrer">查看帖子 →</a></div>`).join('')
    : '<div class="mine-empty">完成任务时勾选分享，内容会出现在这里。</div>'
}

function setTab(name) {
  $$('.tab').forEach((tab) => {
    const active = tab.dataset.tab === name
    tab.classList.toggle('active', active)
    tab.setAttribute('aria-selected', String(active))
  })
  $$('.panel').forEach((panel) => panel.classList.toggle('active', panel.id === `panel-${name}`))
}

function login() {
  window.location.href = '/auth/start'
}

async function logout() {
  try {
    await api('/api/logout', { method: 'POST' })
    window.location.href = '/'
  } catch (error) { toast(error.message) }
}

async function claimFaucet() {
  const { config } = state.data
  if (!config.faucetUrl && !config.faucetConfigured) return
  if (!state.data.me.user) return login()
  if (!config.demoMode && !config.faucetConfigured) {
    window.open(config.faucetUrl, '_blank', 'noopener')
    return
  }
  try {
    const result = await api('/api/faucet/claim', { method: 'POST' })
    if (config.demoMode) {
      toast(`已领取 10 ${config.pointLabel}，当前余额 ${result.balance}`)
    } else {
      toast(`已领取 ${result.amount ?? ''} ${config.pointLabel}，交易尾号 ${String(result.transactionId || '').slice(-8)}`)
    }
    await load()
  } catch (error) { toast(error.message) }
}

async function claimTask(id) {
  if (!state.data.me.user) return login()
  try {
    await api(`/api/tasks/${id}/claim`, { method: 'POST' })
    toast('任务已领取，完成后记得提交小结')
    await load()
  } catch (error) { toast(error.message) }
}

function openModal(id) {
  const task = state.data.tasks.find((item) => item.id === id)
  if (!task) return
  state.activeTask = id
  $('#modalTask').textContent = task.title
  $('#noteInput').value = ''
  $('#articleUrl').value = ''
  $('#articleTitle').value = ''
  $('#articleDescription').value = ''
  $('#shareInput').checked = true
  $('#modal').hidden = false
  $('#noteInput').focus()
}

function closeModal() {
  $('#modal').hidden = true
  state.activeTask = null
}

async function completeTask(event) {
  event.preventDefault()
  const note = $('#noteInput').value.trim()
  const share = $('#shareInput').checked
  const articleUrl = $('#articleUrl').value.trim()
  const articleTitle = $('#articleTitle').value.trim()
  const articleDescription = $('#articleDescription').value.trim()
  try {
    await api(`/api/tasks/${state.activeTask}/complete`, {
      method: 'POST',
      body: JSON.stringify({ note, share, articleUrl, articleTitle, articleDescription }),
    })
    closeModal()
    toast(share ? '任务已完成，并分享到社区广场' : '任务已完成')
    await load()
  } catch (error) { toast(error.message) }
}

async function buy(sku) {
  if (!state.data.me.user) return login()
  try {
    const result = await api('/api/orders', { method: 'POST', body: JSON.stringify({ sku }) })
    if (result.paid) {
      toast('订单已付款，已记入我的记录')
      await load()
      return setTab('mine')
    }
    window.location.href = result.checkoutUrl
  } catch (error) { toast(error.message) }
}

document.addEventListener('click', (event) => {
  const chip = event.target.closest('[data-category]')
  if (chip) {
    state.category = chip.dataset.category
    renderFilters()
    renderTasks()
    return
  }
  const tab = event.target.closest('[data-tab]')
  if (tab) return setTab(tab.dataset.tab)
  if (event.target.closest('#authButton')) return state.data?.me?.user ? logout() : login()
  if (event.target.closest('#faucetButton')) return claimFaucet()
  if (event.target.closest('[data-close]')) return closeModal()
  const action = event.target.closest('[data-action]')
  if (!action) return
  if (action.dataset.action === 'claim') return claimTask(action.dataset.id)
  if (action.dataset.action === 'complete') return openModal(action.dataset.id)
  if (action.dataset.action === 'buy') return buy(action.dataset.id)
  if (action.dataset.action === 'login') return login()
})

$('#completeForm').addEventListener('submit', completeTask)
load()
