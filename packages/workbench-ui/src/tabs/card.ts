// 标签的「名片」（docs/10 §8.2）：自带的和插件的用同一种办法登记，「打开」里照事项的页面配置一个个找名片再显示。
import type { WorkflowNodeKind } from '@cloudcraft/core-protocol';
import type { TicketDetailVM } from '../types.ts';

export interface TabCard {
  /** 页面配置里写的编号 */
  id: string;
  /** 默认名字：自带的是词条，插件的是它自己起的 */
  name: { key: string } | { text: string };
  /** 哪个插件的 */
  by?: string;
  /** 内容从哪来 */
  from: 'own' | 'plugin' | 'team';
  /** code：只有要改代码的事项能用 */
  group: 'common' | 'code';
  /** 流程的哪一步要用它 */
  step?: WorkflowNodeKind;
  /** 名字后面的数 */
  count?: (k: TicketDetailVM) => number;
  /** 这张事项现在没有它的内容 */
  hidden?: (k: TicketDetailVM) => boolean;
  /** 人要在这里接着做：团队去掉了也显示 */
  due?: (k: TicketDetailVM) => boolean;
  /** 先把它的代码准备好；没写的本来就在 */
  prepare?: () => void;
}
