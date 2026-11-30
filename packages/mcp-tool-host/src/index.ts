// 宿主侧工具与事实覆写（docs/06 §5.4、§11.4）。E2：工具端与 submit_delivery。
export {
  ACK_SUPPLEMENT,
  ASK_USER,
  FINISHING_TOOLS,
  HOST_TOOLS,
  READ_SKILL,
  STOP_FOR_PEOPLE,
  SUBMIT_DELIVERY,
  SUBMIT_DIAGNOSIS,
  SubmitDeliveryParams,
  workFile,
  type AckSupplement,
  type AskUser,
  type HostTool,
  type StopForPeople,
  type SubmitDelivery,
  type SubmitDiagnosis,
  type ToolResult,
  type ToolRound,
} from './tools.ts';
export { createToolHost, type ToolCallRecord, type ToolHost } from './tool-host.ts';
