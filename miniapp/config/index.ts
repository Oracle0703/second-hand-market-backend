import { defineConfig } from '@tarojs/cli'
import devConfig from './dev'
import prodConfig from './prod'
import { resolveAPIBaseURL } from './api-base-url'
import site from '../src/constants/site.json'

const TaroEnv = (process.env.TARO_ENV || 'weapp').trim().toLowerCase()
const NodeEnv = (process.env.NODE_ENV || 'development').trim().toLowerCase()
const IsDev = NodeEnv !== 'production'
const releaseRun = process.env.MINIAPP_RELEASE_RUN || ''
if (releaseRun && !/^\d{13}-[a-f0-9]{12}$/.test(releaseRun)) throw new Error('发布构建目录标识无效')
const analyticsURL = (process.env.TARO_APP_ANALYTICS_ENDPOINT || '').trim()
const analyticsProjectKey = (process.env.TARO_APP_ANALYTICS_PROJECT_KEY || '').trim()
if (Boolean(analyticsURL) !== Boolean(analyticsProjectKey) || /\s/.test(analyticsProjectKey)) {
  throw new Error('Set TARO_APP_ANALYTICS_ENDPOINT and TARO_APP_ANALYTICS_PROJECT_KEY together, using a project write key without spaces')
}
const analyticsEndpoint = analyticsURL
  ? resolveAPIBaseURL({ taroEnv: TaroEnv, nodeEnv: NodeEnv, envBaseURL: analyticsURL })
  : ''

const APIBaseURL = resolveAPIBaseURL({
  taroEnv: TaroEnv,
  nodeEnv: NodeEnv,
  envBaseURL: process.env.TARO_APP_API_BASE_URL
})

const merchantNo = (process.env.TARO_APP_MERCHANT_NO || '').trim()
const otherHost = site.id === 'aircon' ? 'market.meaningful.ink' : 'aircon.meaningful.ink'
if (new URL(APIBaseURL).hostname.replace(/\.$/, '') === otherHost) {
  throw new Error('TARO_APP_API_BASE_URL 指向了其他站点')
}

export default defineConfig((merge) =>
  merge({}, {
    projectName: site.id + '-buyer',
    date: '2026-03-11',
    designWidth: 750,
    deviceRatio: {
      640: 2.34 / 2,
      750: 1,
      828: 1.81 / 2
    },
    sourceRoot: 'src',
    outputRoot: releaseRun ? 'dist/.building-' + releaseRun : 'dist/' + TaroEnv,
    framework: 'react',
    compiler: {
      type: 'webpack5',
      prebundle: {
        enable: false
      }
    },
    mini: {
      postcss: {
        pxtransform: {
          enable: true,
          config: {}
        },
        url: {
          enable: true,
          config: {
            limit: 1024
          }
        },
        cssModules: {
          enable: false,
          config: {
            namingPattern: 'module',
            generateScopedName: '[name]__[local]___[hash:base64:5]'
          }
        }
      }
    },
    plugins: [],
    defineConstants: {
      // 运行时与产物校验使用同一份站点、接口和商户信息。
      __BUYER_TARGET__: JSON.stringify(encodeURIComponent(JSON.stringify({
        site: site.id,
        apiBaseURL: APIBaseURL,
        merchantNo,
        analytics: analyticsEndpoint ? { endpoint: analyticsEndpoint, projectKey: analyticsProjectKey } : undefined
      }))),
      __DEV_MODE__: JSON.stringify(IsDev)
    },
    alias: {
      '@': require('path').resolve(__dirname, '..', 'src')
    }
  }, IsDev ? devConfig : prodConfig)
)
