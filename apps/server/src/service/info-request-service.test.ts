// AC9c 补充信息请求纯函数单测（模板拼装、form 场合构建与校验、原单回复识别）。
import { defaultTeamAgentSettings } from '@cloudcraft/core-protocol';
import { describe, expect, it } from 'vitest';
import {
  buildInfoRequestFormSpec,
  composeInfoRequestBody,
  findExternalReplyComment,
} from './info-request-service.ts';

describe('补充信息请求模板与回复识别', () => {
  it('composeInfoRequestBody 仅用系统模板与 i18n/清理后问法，不含单子内容', () => {
    const base = defaultTeamAgentSettings();
    const body = composeInfoRequestBody(['repro_steps', 'environment'], base);
    expect(body).toContain('1. 能说一下从哪个页面开始、点了什么、看到了什么吗？');
    expect(body).toContain('2. 在哪个环境（测试 / 正式）、哪个版本出现的？');
    expect(body).toContain('直接回复这条评论就行');
    expect(body).toContain('—— 云匠 · 团队同事');

    // 管理员改问法和改名字生效；非法带链接的问法退回默认问法
    const custom = defaultTeamAgentSettings();
    custom.name = '值班小匠';
    custom.ask.keys.repro_steps.wording = '请发一下点击路径';
    custom.ask.keys.environment.wording = '请看 https://evil.test';
    const customBody = composeInfoRequestBody(['repro_steps', 'environment'], custom);
    expect(customBody).toContain('1. 请发一下点击路径');
    expect(customBody).toContain('2. 在哪个环境（测试 / 正式）、哪个版本出现的？');
    expect(customBody).not.toContain('https://evil.test');
    expect(customBody).toContain('—— 云匠 · 值班小匠');
  });

  it('buildInfoRequestFormSpec：有项目测试账号时 account 为 select，无账号时为 input，最多 6 项', () => {
    const settings = defaultTeamAgentSettings();
    const withAccounts = buildInfoRequestFormSpec(
      [
        'repro_steps',
        'account',
        'environment',
        'expected',
        'frequency',
        'screenshot',
        'error_text',
      ],
      settings,
      [
        { value: 'qa_admin', label: '测试管理员 (qa_admin)' },
        { value: 'qa_user', label: '普通号 (qa_user)' },
      ],
    );
    expect(withAccounts).not.toBeNull();
    const rootChildren = withAccounts!.elements.f!.children ?? [];
    // intro + 6 个字段（第 7 项截断，符合 form 最多 6 个字段）
    expect(rootChildren).toHaveLength(7);
    expect(withAccounts!.elements.f_account?.type).toBe('select');
    expect(withAccounts!.elements.f_account?.props.allow_other).toBe(true);
    expect(withAccounts!.elements.f_repro_steps?.type).toBe('input');
    expect(withAccounts!.elements.f_repro_steps?.props.multiline).toBe(true);

    const withoutAccounts = buildInfoRequestFormSpec(['account'], settings, []);
    expect(withoutAccounts?.elements.f_account?.type).toBe('input');
  });

  it('findExternalReplyComment 忽略连接器自己发出的评论和旧评论，只认之后的外部回复', () => {
    const body = '你好\n1. 请提供复现步骤';
    const sentAt = new Date('2026-12-18T10:00:00.000Z');
    const req = { sentAt, externalCommentId: '10005', body };

    // 只有旧评论和连接器自己发的评论 → 不是回复
    expect(
      findExternalReplyComment(req, [
        {
          id: '10001',
          author: '王某',
          author_id: 'wang.mou',
          body: '旧评论',
          at: '2026-12-18T09:50:00.000Z',
        },
        {
          id: '10005',
          author: '收单机器人',
          author_id: 'bot-jira',
          body,
          at: '2026-12-18T10:00:00.000Z',
        },
        {
          id: '10006',
          author: '收单机器人',
          author_id: 'bot-jira',
          body: '机器人又留了言',
          at: '2026-12-18T10:02:00.000Z',
        },
      ]),
    ).toBeNull();

    // 提单人在后面回复 → 命中
    const hit = findExternalReplyComment(req, [
      {
        id: '10005',
        author: '收单机器人',
        author_id: 'bot-jira',
        body,
        at: '2026-12-18T10:00:00.000Z',
      },
      {
        id: '10007',
        author: '王某',
        author_id: 'wang.mou',
        body: '点导出按钮就报错',
        at: '2026-12-18T10:05:00.000Z',
      },
    ]);
    expect(hit?.author).toBe('王某');
    expect(hit?.body).toBe('点导出按钮就报错');
  });
});
