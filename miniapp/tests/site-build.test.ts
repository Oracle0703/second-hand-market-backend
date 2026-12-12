import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { createRequire } from 'node:module'
import { afterEach, expect, test, vi } from 'vitest'
import site from '../src/constants/site.json'

const { build, resolveTarget, verifyOutput } = createRequire(import.meta.url)('../config/build.cjs')
const binding = {
  site: site.id,
  apiBaseURL: site.apiBaseURL,
  merchantNo: 'merchant-test',
  weapp: 'wx0000000000000000',
  tt: 'tt000000000000000000'
}
const otherSite = site.id === 'aircon' ? 'furniture' : 'aircon'
const otherAPI = site.id === 'aircon' ? 'https://market.meaningful.ink/api/v1' : 'https://aircon.meaningful.ink/api/v1'

afterEach(() => vi.unstubAllEnvs())

test('普通构建也拒绝另一站点的正式地址', async () => {
  vi.resetModules()
  vi.stubEnv('NODE_ENV', 'production')
  vi.stubEnv('TARO_APP_MERCHANT_NO', 'ci-fixture')
  vi.stubEnv('TARO_APP_API_BASE_URL', otherAPI)
  await expect(import('../config/index')).rejects.toThrow(/其他站点/)
}, 30_000)

test.each(['weapp', 'tt'] as const)('%s 发布配置与站点、接口和商户必须一致', (platform) => {
  expect(resolveTarget(platform, binding, {})).toEqual({
    appid: binding[platform], apiBaseURL: site.apiBaseURL, merchantNo: binding.merchantNo
  })
  expect(() => resolveTarget(platform, { ...binding, site: otherSite }, {})).toThrow(/站点/)
  expect(() => resolveTarget(platform, { ...binding, [platform]: '' }, {})).toThrow(/AppID/)
  expect(() => resolveTarget(platform, { ...binding, merchantNo: 'ci-fixture' }, {})).toThrow(/商户/)
  expect(() => resolveTarget(platform, binding, { TARO_APP_MERCHANT_NO: 'other' })).toThrow(/商户/)
  expect(() => resolveTarget(platform, binding, { TARO_APP_API_BASE_URL: otherAPI })).toThrow(/API/)
})

test('产物必须包含实际注入的整组配置，兜底域名和散落的商户号不能代替', () => {
  const target = resolveTarget('weapp', binding, {})
  const project = { appid: binding.weapp }
  const payload = encodeURIComponent(JSON.stringify({
    site: site.id, apiBaseURL: site.apiBaseURL, merchantNo: binding.merchantNo
  }))
  expect(() => verifyOutput(project, payload, target)).not.toThrow()
  expect(() => verifyOutput(project, site.apiBaseURL + JSON.stringify(binding.merchantNo), target)).toThrow(/产物/)
  expect(() => verifyOutput({ appid: 'wrong' }, payload, target)).toThrow(/产物/)
})

const analyticsEnv = {
  TARO_APP_ANALYTICS_ENDPOINT: 'https://example.invalid/api/events',
  TARO_APP_ANALYTICS_PROJECT_KEY: 'local-test-key'
}
const analytics = {
  endpoint: analyticsEnv.TARO_APP_ANALYTICS_ENDPOINT,
  projectKeySha256: createHash('sha256').update(analyticsEnv.TARO_APP_ANALYTICS_PROJECT_KEY).digest('hex')
}

test('发布时统计端点和写入标识必须属于同一份绑定，未启用时仍可构建', () => {
  const selected = { ...binding, analytics }
  expect(resolveTarget('weapp', binding, {}).analytics).toBeUndefined()
  expect(() => resolveTarget('weapp', binding, analyticsEnv)).toThrow(/统计/)
  expect(() => resolveTarget('weapp', selected, {
    ...analyticsEnv, TARO_APP_ANALYTICS_ENDPOINT: 'https://other.invalid/api/events'
  })).toThrow(/统计/)
  expect(() => resolveTarget('weapp', selected, {
    ...analyticsEnv, TARO_APP_ANALYTICS_PROJECT_KEY: 'wrong-site'
  })).toThrow(/统计/)
  const target = resolveTarget('weapp', selected, analyticsEnv)
  const payload = { site: site.id, apiBaseURL: site.apiBaseURL, merchantNo: binding.merchantNo }
  const project = { appid: binding.weapp }
  expect(() => verifyOutput(project, encodeURIComponent(JSON.stringify(payload)), target)).toThrow(/统计/)
  expect(() => verifyOutput(project, encodeURIComponent(JSON.stringify({
    ...payload, analytics: target.analytics
  })), target)).not.toThrow()
})

test.each(['weapp', 'tt'] as const)('%s 只公布通过校验的独立候选包，失败不会覆盖旧包或沿用摘要', (platform) => {
  const root = mkdtempSync(join(tmpdir(), 'buyer-release-'))
  const file = join(root, '.release.local.json')
  const receipt = join(root, 'dist', 'release-' + site.id + '-' + platform + '.build.json')
  vi.stubEnv('TARO_APP_MERCHANT_NO', binding.merchantNo)
  vi.stubEnv('TARO_APP_API_BASE_URL', binding.apiBaseURL)
  for (const [key, value] of Object.entries(analyticsEnv)) vi.stubEnv(key, value)
  const fixture = (_target: string, env: NodeJS.ProcessEnv, dir: string) => {
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'project.config.json'), JSON.stringify({
      projectname: site.id + '-buyer', miniprogramRoot: './'
    }))
    writeFileSync(join(dir, 'app.js'), encodeURIComponent(JSON.stringify({
      site: site.id, apiBaseURL: env.TARO_APP_API_BASE_URL, merchantNo: env.TARO_APP_MERCHANT_NO,
      analytics: { endpoint: env.TARO_APP_ANALYTICS_ENDPOINT, projectKey: env.TARO_APP_ANALYTICS_PROJECT_KEY }
    })))
  }
  const warning = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    writeFileSync(file, JSON.stringify({ ...binding, analytics }))
    const first = build(platform, true, fixture, root)
    const second = build(platform, true, fixture, root)
    expect(first.output).not.toBe(second.output)
    const raw = readFileSync(receipt, 'utf8')
    expect(raw).not.toContain(analyticsEnv.TARO_APP_ANALYTICS_PROJECT_KEY)
    expect(JSON.parse(raw).output).toBe(second.output)
    expect(() => build(platform, true, (_: string, env: NodeJS.ProcessEnv, dir: string) => {
      fixture(platform, { ...env, TARO_APP_ANALYTICS_PROJECT_KEY: 'wrong-site' }, dir)
    }, root)).toThrow(/产物/)
    expect(warning).toHaveBeenCalledWith(expect.any(String), expect.stringContaining(second.output))
    expect(existsSync(receipt)).toBe(false)
    expect(readdirSync(join(root, 'dist')).sort()).toEqual([basename(first.output), basename(second.output)].sort())
    // 模拟产物改名成功、最后发布摘要时遇到路径占用。
    expect(() => build(platform, true, (_: string, env: NodeJS.ProcessEnv, dir: string) => {
      fixture(platform, env, dir)
      mkdirSync(receipt)
    }, root)).toThrow()
    rmSync(receipt, { recursive: true })
    expect(readdirSync(join(root, 'dist')).sort()).toEqual([basename(first.output), basename(second.output)].sort())
    const config = JSON.parse(readFileSync(join(root, second.output, 'project.config.json'), 'utf8'))
    expect(config.appid).toBe(binding[platform])
    rmSync(file)
    expect(() => build(platform, true, fixture, root)).toThrow(/release.local.json/)
    expect(existsSync(receipt)).toBe(false)
  } finally {
    warning.mockRestore()
    rmSync(root, { recursive: true, force: true })
  }
})

test('不识别的发布参数不得降级为普通构建', () => {
  const cli = join(__dirname, '../config/build.cjs')
  const result = spawnSync(process.execPath, [cli, 'weapp', '--release=true'], { encoding: 'utf8' })
  expect(result.status).not.toBe(0)
  expect(result.stderr).toContain('用法')
})
