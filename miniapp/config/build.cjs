// 仅构建和校验本地产物。平台上传由站点负责人另行执行。
const { execFileSync, spawnSync } = require('node:child_process')
const { createHash, randomBytes } = require('node:crypto')
const fs = require('node:fs')
const { join, resolve } = require('node:path')
const site = require('../src/constants/site.json')

function resolveAnalytics(binding, env) {
  const endpoint = env.TARO_APP_ANALYTICS_ENDPOINT?.trim() || ''
  const projectKey = env.TARO_APP_ANALYTICS_PROJECT_KEY?.trim() || ''
  if (!endpoint && !projectKey) return undefined
  if (!endpoint || !projectKey || /\s/.test(projectKey)) {
    throw new Error('独立统计需要同时配置采集地址和无空格的项目写入标识')
  }
  const fingerprint = createHash('sha256').update(projectKey).digest('hex')
  if (binding && (binding.analytics?.endpoint !== endpoint || binding.analytics?.projectKeySha256 !== fingerprint)) {
    throw new Error('独立统计端点或项目标识与本站发布绑定不一致')
  }
  return { endpoint, projectKey }
}

function resolveTarget(platform, binding, env) {
  if (!['weapp', 'tt'].includes(platform)) throw new Error('请指定 weapp 或 tt')
  const apiBaseURL = env.TARO_APP_API_BASE_URL?.trim() || site.apiBaseURL
  const merchantNo = env.TARO_APP_MERCHANT_NO?.trim() || ''
  const project = require(platform === 'weapp' ? '../project.config.json' : '../project.tt.json')
  if (project.projectname !== site.id + '-buyer') throw new Error('项目名称与站点不匹配')
  const analytics = resolveAnalytics(binding, env)
  if (!binding) return { apiBaseURL, merchantNo, appid: project.appid, analytics }
  if (binding.site !== site.id || apiBaseURL !== site.apiBaseURL || binding.apiBaseURL !== site.apiBaseURL) {
    throw new Error('发布站点或 API 地址不匹配')
  }
  const appid = binding[platform]
  const pattern = platform === 'weapp' ? /^wx[a-f0-9]{16}$/ : /^tt[a-z0-9]{16,32}$/
  if (typeof appid !== 'string' || !pattern.test(appid)) throw new Error('该平台未配置有效的发布 AppID')
  if (typeof binding.merchantNo !== 'string' || !/^\S+$/.test(binding.merchantNo) ||
      binding.merchantNo === 'ci-fixture' || (merchantNo && merchantNo !== binding.merchantNo)) {
    throw new Error('发布商户编号缺失或与 TARO_APP_MERCHANT_NO 不匹配')
  }
  return { apiBaseURL, merchantNo: binding.merchantNo, appid, analytics }
}

function verifyOutput(project, scripts, target) {
  const { apiBaseURL, merchantNo, analytics } = target
  const payload = encodeURIComponent(JSON.stringify({ site: site.id, apiBaseURL, merchantNo, analytics }))
  if (project.appid !== target.appid || !scripts.includes(payload)) {
    throw new Error('产物的 AppID、API、商户或统计配置与构建目标不匹配')
  }
}

function sourceVersion() {
  const git = (...args) => spawnSync('git', args, { encoding: 'utf8', windowsHide: true })
  const head = git('rev-parse', 'HEAD')
  if (head.status !== 0) return null
  const status = git('status', '--porcelain', '--', '.')
  return { head: head.stdout.trim(), dirty: status.status === 0 ? !!status.stdout.trim() : null }
}

function compile(platform, env) {
  execFileSync(process.execPath, [require.resolve('@tarojs/cli/bin/taro'), 'build', '--type', platform], {
    env, stdio: 'inherit'
  })
}

function checkPackage(dir, target, release) {
  const configPath = join(dir, 'project.config.json')
  const project = JSON.parse(fs.readFileSync(configPath, 'utf8'))
  if (project.projectname !== site.id + '-buyer' || project.miniprogramRoot !== './') {
    throw new Error('产物的项目名或小程序根目录与站点不匹配')
  }
  if (release) {
    project.appid = target.appid
    project.projectname += '-release'
    if (project.projectName) project.projectName = project.projectname
    fs.writeFileSync(configPath, JSON.stringify(project, null, 2) + '\n')
  }
  const actual = JSON.parse(fs.readFileSync(configPath, 'utf8'))
  const scripts = fs.readdirSync(dir, { recursive: true })
    .filter(file => file.endsWith('.js'))
    .map(file => fs.readFileSync(join(dir, file), 'utf8')).join('\n')
  verifyOutput(actual, scripts, target)
}

function readBinding(file) {
  try {
    const binding = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (binding && typeof binding === 'object') return binding
  } catch {
    // 不在日志中回显本地配置内容。
  }
  throw new Error('请先检查本站的 .release.local.json 发布绑定')
}

// 生成到本次独占的临时目录。只有完整校验通过后才公布可导入的路径。
function build(platform, release, run = compile, root = process.cwd()) {
  if (!['weapp', 'tt'].includes(platform)) throw new Error('请指定 weapp 或 tt')
  const folder = release ? 'release-' + site.id + '-' + platform : platform
  const receipt = join(root, 'dist', folder + '.build.json')
  const runID = Date.now() + '-' + randomBytes(6).toString('hex')
  const output = join('dist', release ? folder + '-' + runID : folder)
  const dest = join(root, output)
  const staging = release ? join(root, 'dist', '.building-' + runID) : dest
  const tempReceipt = receipt + '.' + runID
  let previous
  if (release && fs.existsSync(receipt)) {
    try { previous = JSON.parse(fs.readFileSync(receipt, 'utf8')).output } catch {}
  }
  let awaitingReceipt = false
  try {
    fs.rmSync(receipt, { force: true })
    const binding = release ? readBinding(join(root, '.release.local.json')) : null
    const target = resolveTarget(platform, binding, process.env)
    const { apiBaseURL, merchantNo, appid, analytics } = target
    run(platform, {
      ...process.env,
      NODE_ENV: 'production',
      MINIAPP_RELEASE_RUN: release ? runID : '',
      TARO_APP_API_BASE_URL: apiBaseURL,
      TARO_APP_MERCHANT_NO: merchantNo,
      TARO_APP_ANALYTICS_ENDPOINT: analytics?.endpoint || '',
      TARO_APP_ANALYTICS_PROJECT_KEY: analytics?.projectKey || ''
    }, staging)
    checkPackage(staging, target, release)
    const summary = { site: site.id, platform, release, apiBaseURL, merchantNo, appid,
      analyticsEnabled: !!analytics, output, source: sourceVersion() }
    fs.writeFileSync(tempReceipt, JSON.stringify(summary, null, 2) + '\n', { flag: 'wx' })
    if (release) {
      fs.renameSync(staging, dest)
      awaitingReceipt = true
    }
    fs.renameSync(tempReceipt, receipt)
    awaitingReceipt = false
    console.log('已校验', site.id, platform, release ? '发布候选' : '普通构建', dest)
    return summary
  } catch (error) {
    if (release) {
      const oldOutput = previous || (fs.existsSync(join(root, 'dist', folder)) && join('dist', folder))
      console.error('本次没有可发布的新候选包。', oldOutput ? '上次目录仅供留存：' + oldOutput : '')
    }
    throw error
  } finally {
    fs.rmSync(tempReceipt, { force: true })
    // 若候选目录已改名但摘要落盘失败，只回收本次随机目录。
    if (release) fs.rmSync(awaitingReceipt ? dest : staging, { recursive: true, force: true })
  }
}

if (require.main === module) {
  const [platform, flag, ...extra] = process.argv.slice(2)
  if (extra.length || (flag !== undefined && flag !== '--release')) {
    throw new Error('用法：node config/build.cjs weapp|tt [--release]')
  }
  build(platform, flag === '--release')
}
module.exports = { build, resolveTarget, verifyOutput }
