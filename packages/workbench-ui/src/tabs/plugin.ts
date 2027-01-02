// 插件的标签：名片由插件的清单来。它自己的页面在网页小窗口里，那个小窗口的代码也是点开才加载。
import type { PluginViewItem } from '@cloudcraft/core-protocol';
import { placeId } from '../plugin-slots.tsx';
import type { TabCard } from './card.ts';
import { later, laterView } from './later.tsx';

const frame = later(() => import('../plugin-app-frame.tsx'));
export const PluginAppFrame = laterView(frame, (m) => m.PluginAppFrame);

export const pluginTab = (v: PluginViewItem): TabCard => ({
  id: placeId(v),
  name: { text: v.title },
  from: 'plugin',
  by: v.module_name,
  group: 'common',
  ...(v.ui ? { prepare: frame.prepare } : {}),
});
