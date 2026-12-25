// 主动检查的阈值。单独一个文件、不引用别的：用它的几个文件互相引用，放在其中一个里启动时会还没准备好

/** 部署配置（`CC_AI_ATTENTION_*`）：名下任务几小时没动静算卡住；来源连续几次采集失败算异常 */
export interface AttentionSettings {
  idleHours: number;
  failedCollects: number;
}

export const DEFAULT_ATTENTION_SETTINGS: AttentionSettings = { idleHours: 2, failedCollects: 3 };
