// Builds the phone's host page for plugin interfaces (src/app-host-mobile) into one file,
// dist/app-host-mobile.html, which the server serves at /app-host/mobile.html (docs/06 §12.2, M2t-4).
import { appBuild } from '@cloudcraft/ui-kit/app-build';

export default appBuild('src/app-host-mobile/app-host-mobile.html');
