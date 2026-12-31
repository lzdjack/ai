// 自己空间做的插件：检查、保存、接服务、删掉、改谁看得到，各过一遍共用的检查。
import {
  checkFile,
  connectService,
  deleteOwn,
  saveFile,
  visibility,
} from '../../src/actions/plugins/own.ts';
import { checkActions, useBench } from './action-checks.ts';

useBench();
checkActions([checkFile, saveFile, connectService, deleteOwn, visibility]);
