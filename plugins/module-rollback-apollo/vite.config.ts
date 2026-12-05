// Builds the plugin's own interface (src/ui) into dist/rollback.html, served by onResource as the MCP
// App resource ui://module-rollback-apollo/rollback (docs/06 §12.2 「两种渲染」).
import { appBuild } from '@cloudcraft/ui-kit/app-build';

export default appBuild('src/ui/rollback.html');
