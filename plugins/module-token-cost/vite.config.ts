// Builds the plugin's own interface (src/ui) into dist/cost.html, served by onResource as the MCP App
// resource ui://module-token-cost/cost (docs/06 §12.2 「两种渲染」).
import { appBuild } from '@cloudcraft/ui-kit/app-build';

export default appBuild('src/ui/cost.html');
