// 官方主题插件（06 §12.2 themes）：只覆写 tokens/theme.css 里的颜色 token，不碰尺寸和布局。
// 文字和边线加深、玻璃更实、背景去掉彩色光斑，适合强光下或看不清浅灰字的人。
import t from '../i18n/zh-CN.json' with { type: 'json' };

const light = {
  '--wall': 'linear-gradient(180deg, #F4F6FA 0%, #E9EDF3 100%)',
  '--glass': 'rgba(255,255,255,.9)',
  '--glass-2': 'rgba(255,255,255,.96)',
  '--text': '#000000',
  '--text-2': 'rgba(0,0,0,.86)',
  '--text-3': 'rgba(0,0,0,.74)',
  '--hair': 'rgba(0,0,0,.2)',
  '--border': 'rgba(0,0,0,.2)',
  '--border-ctl': 'rgba(0,0,0,.36)',
  '--stroke': 'rgba(0,0,0,.14)',
  '--blue': '#0040DD',
  '--ink-blue': '#0036B8',
  '--btn-pri-bg': '#0040DD',
  '--focus-ring': '#0036B8',
};
const dark = {
  '--wall': 'linear-gradient(180deg, #05060A 0%, #0D0F16 100%)',
  '--glass': 'rgba(18,19,26,.92)',
  '--glass-2': 'rgba(30,32,42,.96)',
  '--text': '#FFFFFF',
  '--text-2': 'rgba(255,255,255,.9)',
  '--text-3': 'rgba(255,255,255,.8)',
  '--hair': 'rgba(255,255,255,.24)',
  '--border': 'rgba(255,255,255,.24)',
  '--border-ctl': 'rgba(255,255,255,.4)',
  '--stroke': 'rgba(255,255,255,.22)',
  '--blue': '#4DA3FF',
  '--ink-blue': '#8CC4FF',
  '--btn-pri-bg': '#0060DF',
  '--focus-ring': '#8CC4FF',
};

export default {
  manifest: {
    id: 'theme-high-contrast',
    name: t.manifest.name,
    version: '1.0.0',
    contributes: {
      themes: [
        {
          id: 'high-contrast',
          name: t.manifest.name,
          swatch: ['#E2E8F0', '#334155'],
          tokens: { light, dark },
        },
      ],
    },
  },
};
