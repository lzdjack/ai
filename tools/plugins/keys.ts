// pnpm plugins:keys —— 预置市场的签名密钥（docs/06 §12.7 第 5、8 条）：核心调预置市场（CC_PLUGIN_MARKET）里
// 每个插件时都带一张自己签的短时凭据，插件服务用这把密钥按「插件编号:kid」派生出各插件的密钥来验。打印出来交给
// 跑预置市场的服务（官方集成服务的 CI_SIGNING_KEY）；换了本机主密钥，这把也跟着变，要重新交一次。
// 只读本机主密钥，不连数据库。
import { presetKey, sourceSettings } from '@cloudcraft/server';
import { loadConfigOrExit } from '../dev/lib.ts';

const c = loadConfigOrExit();
console.log(presetKey(sourceSettings(c).masterKey));
